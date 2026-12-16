import { ProviderSettingsManager } from "@cline/core";

/** Redirects we are willing to follow before giving up on discovery. */
const MAX_REDIRECT_HOPS = 3;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * Fetch the `/models` response while confining redirects to the configured
 * provider origin.
 *
 * The request carries the provider's stored headers, which may include custom
 * authentication headers. Following a redirect with those headers by default
 * would leak them to whatever origin the endpoint points at. Instead we follow
 * redirects manually and only continue while `Location` stays on the origin of
 * the configured baseUrl; a cross-origin redirect aborts discovery (returns
 * null) so callers fall back to the catalog or manual model-id entry.
 */
async function fetchWithinProviderOrigin(
	initialUrl: string,
	headers: Record<string, string>,
	signal: AbortSignal,
): Promise<Response | null> {
	const allowedOrigin = new URL(initialUrl).origin;
	let url = initialUrl;

	for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
		const response = await fetch(url, { headers, redirect: "manual", signal });
		if (!REDIRECT_STATUSES.has(response.status)) return response;

		const location = response.headers.get("location");
		if (!location) return response;

		// Every redirect below is discarded without reading its body. Cancel it
		// so the underlying connection is released instead of parked behind an
		// unconsumed stream (Node/Undici keeps it alive otherwise).
		await response.body?.cancel();

		const next = new URL(location, url);
		if (next.origin !== allowedOrigin) return null;
		url = next.toString();
	}

	return null;
}

/**
 * Fetch model IDs from an OpenAI-compatible endpoint's /models path.
 * Uses the provider's stored baseUrl, apiKey, and headers.
 * Returns [] on any failure so callers fall back to catalog or manual input.
 */
export async function fetchOpenAiCompatibleModelIds(
	providerId: string,
): Promise<string[]> {
	try {
		const manager = new ProviderSettingsManager();
		const config = manager.getProviderConfig(providerId, {
			includeKnownModels: false,
		});
		const baseUrl = config?.baseUrl?.trim().replace(/\/+$/, "");
		if (!baseUrl || !URL.canParse(baseUrl)) return [];

		const headers: Record<string, string> = { ...(config?.headers ?? {}) };
		const apiKey = config?.apiKey?.trim();
		if (
			apiKey &&
			!Object.keys(headers).some((h) => h.toLowerCase() === "authorization")
		) {
			headers.Authorization = `Bearer ${apiKey}`;
		}

		const response = await fetchWithinProviderOrigin(
			`${baseUrl}/models`,
			headers,
			AbortSignal.timeout(5_000),
		);
		if (!response?.ok) {
			// The error body is never read either; release it the same way.
			await response?.body?.cancel();
			return [];
		}
		const payload = (await response.json()) as { data?: unknown };
		const list = Array.isArray(payload?.data) ? payload.data : [];
		const ids = list
			.map((model) => {
				const id = (model as { id?: unknown } | null)?.id;
				return typeof id === "string" ? id.trim() : "";
			})
			.filter(Boolean);
		return [...new Set(ids)];
	} catch {
		return [];
	}
}
