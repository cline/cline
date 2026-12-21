/**
 * Web Fetch Executor
 *
 * Built-in implementation for fetching web content using native fetch.
 */

import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import type { LookupFunction } from "node:net";
import { Agent } from "undici";
import type { AgentToolContext } from "@cline/shared";
import type { WebFetchExecutor } from "../types";

/**
 * Reject IPv4 ranges that are not globally routable. This deliberately blocks
 * special-purpose ranges as well as RFC1918, loopback and link-local space.
 */
function isPublicIpv4Address(address: string): boolean {
	if (isIP(address) !== 4) return false;
	const [a, b, c, d] = address.split(".").map(Number);
	return !(
		a === 0 || a === 10 || a === 127 || a >= 224 ||
		(a === 100 && b >= 64 && b <= 127) ||
		(a === 169 && b === 254) ||
		(a === 172 && b >= 16 && b <= 31) ||
		(a === 192 && (b === 0 || b === 2 || b === 168)) ||
		(a === 192 && b === 88 && c === 99) ||
		(a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
		(a === 203 && b === 0 && c === 113) ||
		(a === 255 && b === 255 && c === 255 && d === 255)
	);
}

/**
 * Resolve every IPv4 answer and fail closed if any answer is non-public.
 * The selected address is pinned by the transport to prevent DNS rebinding
 * between validation and connection.
 */
async function resolvePublicIpv4(hostname: string): Promise<string> {
	if (isIP(hostname) === 4) {
		if (!isPublicIpv4Address(hostname)) {
			throw new Error("Blocked request to a non-public IPv4 address");
		}
		return hostname;
	}
	const records = await lookup(hostname, { all: true, family: 4, verbatim: true });
	if (records.length === 0 || records.some((record) => !isPublicIpv4Address(record.address))) {
		throw new Error("Blocked request: hostname resolved to a non-public or unavailable IPv4 address");
	}
	return records[0].address;
}

async function resolvePublicIpv4WithAbort(hostname: string, signal: AbortSignal): Promise<string> {
	if (signal.aborted) throw new DOMException("Request was aborted", "AbortError");
	let onAbort: (() => void) | undefined;
	const aborted = new Promise<never>((_, reject) => {
		onAbort = () => reject(new DOMException("Request was aborted", "AbortError"));
		signal.addEventListener("abort", onAbort, { once: true });
	});
	try {
		return await Promise.race([resolvePublicIpv4(hostname), aborted]);
	} finally {
		if (onAbort) signal.removeEventListener("abort", onAbort);
	}
}

/**
 * Options for the web fetch executor
 */
export interface WebFetchExecutorOptions {
	/**
	 * Timeout for fetch requests in milliseconds
	 * @default 30000 (30 seconds)
	 */
	timeoutMs?: number;

	/**
	 * Maximum response size in bytes
	 * @default 5_000_000 (5MB)
	 */
	maxResponseBytes?: number;

	/**
	 * User agent string
	 * @default "Mozilla/5.0 (compatible; AgentBot/1.0)"
	 */
	userAgent?: string;

	/**
	 * Additional headers
	 */
	headers?: Record<string, string>;

	/**
	 * Whether to follow redirects
	 * @default true
	 */
	followRedirects?: boolean;

	/**
	 * Maximum number of redirects to follow
	 * @default 5
	 */
	maxRedirects?: number;
}

/**
 * Extract text content from HTML
 * Simple implementation - strips tags and normalizes whitespace
 */
function htmlToText(html: string): string {
	return (
		html
			// Remove script and style elements
			.replace(/<script[^>]*>[\s\S]*?<\/script>/gi, "")
			.replace(/<style[^>]*>[\s\S]*?<\/style>/gi, "")
			// Remove HTML comments
			.replace(/<!--[\s\S]*?-->/g, "")
			// Replace block elements with newlines
			.replace(/<(p|div|br|hr|h[1-6]|li|tr)[^>]*>/gi, "\n")
			// Remove all remaining tags
			.replace(/<[^>]+>/g, " ")
			// Decode HTML entities
			.replace(/&nbsp;/g, " ")
			.replace(/&amp;/g, "&")
			.replace(/&lt;/g, "<")
			.replace(/&gt;/g, ">")
			.replace(/&quot;/g, '"')
			.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(parseInt(n, 10)))
			// Normalize whitespace
			.replace(/\s+/g, " ")
			.replace(/\n\s+/g, "\n")
			.replace(/\n{3,}/g, "\n\n")
			.trim()
	);
}

/** Reject local and non-public IP-literal destinations before every request. */
function assertPublicHttpUrl(url: URL): void {
	if (url.protocol !== "http:" && url.protocol !== "https:") {
		throw new Error("Only http and https URLs are supported");
	}
	const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
	if (url.username || url.password) throw new Error("URL credentials are not supported");
	if (
		!host ||
		host === "localhost" ||
		host.endsWith(".localhost") ||
		host.endsWith(".local") ||
		host.endsWith(".internal") ||
		host.endsWith(".test")
	) {
		throw new Error("Blocked request to a local or reserved hostname");
	}
	const version = isIP(host);
	if (version === 6) {
		throw new Error("Blocked request to an IPv6 literal address");
	}
	if (version === 4) {
		const [a, b, c] = host.split(".").map(Number);
		const blocked =
			a === 0 || a === 10 || a === 127 || a >= 224 ||
			(a === 100 && b >= 64 && b <= 127) ||
			(a === 169 && b === 254) ||
			(a === 172 && b >= 16 && b <= 31) ||
			(a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)))) ||
			(a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
			(a === 203 && b === 0 && c === 113);
		if (blocked) {
			throw new Error("Blocked request to a non-public IPv4 address");
		}
	}
}

/**
 * Create a web fetch executor using native fetch
 *
 * @example
 * ```typescript
 * const webFetch = createWebFetchExecutor({
 *   timeoutMs: 15000,
 *   maxResponseBytes: 2_000_000,
 * })
 *
 * const content = await webFetch(
 *   "https://docs.example.com/api",
 *   "Extract the authentication section",
 *   context
 * )
 * ```
 */
export function createWebFetchExecutor(
	options: WebFetchExecutorOptions = {},
): WebFetchExecutor {
	const {
		timeoutMs = 30000,
		maxResponseBytes = 5_000_000,
		userAgent = "Mozilla/5.0 (compatible; AgentBot/1.0)",
		headers = {},
		followRedirects = true,
		maxRedirects = 5
	} = options;

	return async (
		url: string,
		prompt: string,
		context: AgentToolContext,
	): Promise<string> => {
		// Validate URL
		let parsedUrl: URL;
		try {
			parsedUrl = new URL(url);
		} catch {
			throw new Error(`Invalid URL: ${url}`);
		}

		assertPublicHttpUrl(parsedUrl);

		// Create abort controller for timeout
		const controller = new AbortController();
		let timedOut = false;
		const timeout = setTimeout(() => {
			timedOut = true;
			controller.abort();
		}, timeoutMs);
		let contextAbortHandler: (() => void) | undefined;
		let activeAgent: Agent | undefined;

		// Combine with context abort signal, including signals aborted before
		// this executor starts listening.
		if (context.signal) {
			contextAbortHandler = () => controller.abort();
			if (context.signal.aborted) {
				controller.abort();
			} else {
				context.signal.addEventListener("abort", contextAbortHandler, { once: true });
			}
		}

		try {
			// Avoid invoking fetch with an already-aborted signal. Some fetch
			// implementations reject immediately, while test doubles or alternate
			// runtimes may return no Response; fail consistently before transport.
			if (controller.signal.aborted) {
				throw new Error("Request was aborted");
			}

			let currentUrl = parsedUrl;
			let response: Response;
			let redirectCount = 0;
			const baseHeaders: Record<string, string> = {
				"User-Agent": userAgent,
				Accept:
					"text/html,application/xhtml+xml,application/xml;q=0.9,text/plain;q=0.8,*/*;q=0.7",
				"Accept-Language": "en-US,en;q=0.9",
			};
			let requestHeaders: Record<string, string> = { ...baseHeaders, ...headers };
			while (true) {
				assertPublicHttpUrl(currentUrl);
				const hostname = currentUrl.hostname.toLowerCase().replace(/\.$/, "");
				const pinnedAddress = await resolvePublicIpv4WithAbort(hostname, controller.signal);
				if (controller.signal.aborted) throw new DOMException("Request was aborted", "AbortError");

				const pinnedHeaders = Object.fromEntries(
					Object.entries(requestHeaders).filter(([name]) => name.toLowerCase() !== "host"),
				);
				pinnedHeaders.Host = currentUrl.host;

				if ("Bun" in globalThis) {
					const pinnedUrl = new URL(currentUrl);
					pinnedUrl.hostname = pinnedAddress;
					const bunInit = {
						method: "GET",
						headers: pinnedHeaders,
						redirect: "manual",
						signal: controller.signal,
						proxy: false,
						tls: { serverName: hostname },
					} as RequestInit & { proxy: false; tls: { serverName: string } };
					response = await fetch(pinnedUrl, bunInit);
				} else {
					const pinnedLookup: LookupFunction = (requestedHost, lookupOptions, callback) => {
						if (requestedHost.toLowerCase().replace(/\.$/, "") !== hostname) {
							const error = Object.assign(new Error("Unexpected hostname during pinned DNS lookup"), {
								code: "ENOTFOUND",
							});
							callback(error, "", 4);
							return;
						}
						if (typeof lookupOptions === "object" && lookupOptions.all) {
							callback(null, [{ address: pinnedAddress, family: 4 }]);
						} else {
							callback(null, pinnedAddress, 4);
						}
					};
					activeAgent = new Agent({ connect: { lookup: pinnedLookup } });
					const nodeInit = {
						method: "GET",
						headers: pinnedHeaders,
						redirect: "manual",
						signal: controller.signal,
						dispatcher: activeAgent,
					} as RequestInit & { dispatcher: Agent };
					response = await fetch(currentUrl, nodeInit);
				}
				if (response.status < 300 || response.status >= 400) break;
				const location = response.headers.get("location");
				if (!followRedirects) {
					await response.body?.cancel().catch(() => {});
					return `Redirect to: ${location}`;
				}
				if (!location) {
					throw new Error("Redirect response is missing a Location header");
				}
				if (redirectCount >= maxRedirects) {
					throw new Error(`Too many redirects: maximum is ${maxRedirects}`);
				}
				const nextUrl = new URL(location, currentUrl);
				assertPublicHttpUrl(nextUrl);
				await response.body?.cancel().catch(() => {});
				if (activeAgent) {
					await activeAgent.close();
					activeAgent = undefined;
				}
				// Never forward caller-supplied credentials or custom secrets to a
				// different origin. Keep only the non-sensitive baseline headers.
				if (nextUrl.origin !== currentUrl.origin) {
					requestHeaders = { ...baseHeaders };
				}
				currentUrl = nextUrl;
				redirectCount += 1;
			}

			// Check response status
			if (!response.ok) {
				throw new Error(`HTTP ${response.status}: ${response.statusText}`);
			}

			// Get content type
			const contentType = response.headers.get("content-type") || "";

			// Read response body with size limit
			const reader = response.body?.getReader();
			if (!reader) {
				throw new Error("Failed to read response body");
			}

			const chunks: Uint8Array[] = [];
			let totalSize = 0;

			while (true) {
				const { done, value } = await reader.read();
				if (done) break;

				totalSize += value.length;
				if (totalSize > maxResponseBytes) {
					// Bun 1.4 rejects cancel() on an already-errored stream; that
					// rejection must not surface as an unhandled rejection.
					reader.cancel().catch(() => {});
					throw new Error(
						`Response too large: exceeded ${maxResponseBytes} bytes`,
					);
				}

				chunks.push(value);
			}

			// Combine chunks
			const buffer = new Uint8Array(totalSize);
			let offset = 0;
			for (const chunk of chunks) {
				buffer.set(chunk, offset);
				offset += chunk.length;
			}

			// Decode as text
			const text = new TextDecoder("utf-8").decode(buffer);

			// Process content based on type
			let content: string;
			if (
				contentType.includes("text/html") ||
				contentType.includes("application/xhtml")
			) {
				content = htmlToText(text);
			} else if (contentType.includes("application/json")) {
				try {
					const json = JSON.parse(text);
					content = JSON.stringify(json, null, 2);
				} catch {
					content = text;
				}
			} else {
				content = text;
			}

			// Format output with metadata
			const outputLines = [
				`URL: ${currentUrl.href}`,
				`Content-Type: ${contentType}`,
				`Size: ${totalSize} bytes`,
				``,
				`--- Content ---`,
				content.slice(0, 50000), // Limit content size for output
			];

			if (content.length > 50000) {
				outputLines.push(
					`\n[Content truncated: showing first 50000 of ${content.length} characters]`,
				);
			}

			outputLines.push(``, `--- Analysis Request ---`, `Prompt: ${prompt}`);

			return outputLines.join("\n");
		} catch (error) {
			clearTimeout(timeout);

			if (error instanceof Error) {
				if (error.name === "AbortError") {
					throw new Error(
						timedOut ? `Request timed out after ${timeoutMs}ms` : "Request was aborted",
					);
				}
				throw error;
			}
			throw new Error(`Fetch failed: ${String(error)}`);
		} finally {
			clearTimeout(timeout);
			if (activeAgent) await activeAgent.close().catch(() => {});
			if (context.signal && contextAbortHandler) {
				context.signal.removeEventListener("abort", contextAbortHandler);
			}
		}
	};
}
