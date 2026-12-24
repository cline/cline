import { lookup } from "node:dns/promises";
import type { AgentToolContext } from "@cline/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createWebFetchExecutor } from "./web-fetch";

vi.mock("node:dns/promises", () => ({
	lookup: vi.fn(async () => [{ address: "93.184.216.34", family: 4 }]),
}));

const context: AgentToolContext = {
	agentId: "agent-1",
	conversationId: "conv-1",
	iteration: 1,
};

afterEach(() => vi.unstubAllGlobals());

describe("createWebFetchExecutor redirect security", () => {
	it("rejects DNS answers containing a private IPv4 address before fetching", async () => {
		vi.mocked(lookup).mockResolvedValueOnce([
			{ address: "93.184.216.34", family: 4 },
			{ address: "10.0.0.8", family: 4 },
		] as never);
		const fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);
		await expect(
			createWebFetchExecutor()("https://mixed.example", "read", context),
		).rejects.toThrow(/non-public|private/i);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("pins the request to the validated address using the active runtime transport", async () => {
		const fetchMock = vi.fn().mockResolvedValue(
			new Response("ok", { headers: { "Content-Type": "text/plain" } }),
		);
		vi.stubGlobal("fetch", fetchMock);
		await createWebFetchExecutor()("https://public.example/path", "read", context);
		expect(fetchMock).toHaveBeenCalledOnce();
		const [requestUrl, init] = fetchMock.mock.calls[0];
		expect(init.headers).toMatchObject({ Host: "public.example" });
		if ("Bun" in globalThis) {
			expect(new URL(requestUrl).hostname).toBe("93.184.216.34");
			expect(init).toMatchObject({
				proxy: false,
				tls: { serverName: "public.example" },
			});
		} else {
			// Node preserves the URL hostname and pins the socket through the
			// Undici Agent's custom DNS lookup callback.
			expect(new URL(requestUrl).hostname).toBe("public.example");
			expect(init.dispatcher).toBeDefined();
		}
	});

	it("allows globally routable addresses outside special-purpose 192.0.0.0/24", async () => {
		const fetchMock = vi.fn().mockResolvedValue(
			new Response("ok", { headers: { "Content-Type": "text/plain" } }),
		);
		vi.stubGlobal("fetch", fetchMock);
		await expect(
			createWebFetchExecutor()("https://192.0.1.1/path", "read", context),
		).resolves.toContain("URL: https://192.0.1.1/path");
		expect(fetchMock).toHaveBeenCalledOnce();
	});

	it("blocks the special-purpose 192.88.99.0/24 range for IP literals", async () => {
		const fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);
		await expect(
			createWebFetchExecutor()("https://192.88.99.1/path", "read", context),
		).rejects.toThrow(/non-public IPv4/i);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("blocks a redirect to localhost before making the second request", async () => {
		const fetchMock = vi.fn().mockResolvedValue(
			new Response(null, {
				status: 302,
				headers: { Location: "http://127.0.0.1/admin" },
			}),
		);
		vi.stubGlobal("fetch", fetchMock);
		await expect(
			createWebFetchExecutor()("https://public.example", "read", context),
		).rejects.toThrow(/local|non-public IPv4/i);
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it("blocks a redirect to a private network address", async () => {
		const fetchMock = vi.fn().mockResolvedValue(
			new Response(null, {
				status: 302,
				headers: { Location: "http://192.168.1.10/" },
			}),
		);
		vi.stubGlobal("fetch", fetchMock);
		await expect(
			createWebFetchExecutor()("https://public.example", "read", context),
		).rejects.toThrow(/non-public IPv4/i);
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it("follows public redirects manually and reports the final URL", async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(
				new Response(null, {
					status: 302,
					headers: { Location: "https://docs.example/final" },
				}),
			)
			.mockResolvedValueOnce(
				new Response("ok", { headers: { "Content-Type": "text/plain" } }),
			);
		vi.stubGlobal("fetch", fetchMock);
		const result = await createWebFetchExecutor()(
			"https://public.example/start",
			"read",
			context,
		);
		expect(fetchMock).toHaveBeenCalledTimes(2);
		expect(fetchMock.mock.calls[0][1]).toMatchObject({ redirect: "manual" });
		expect(result).toContain("URL: https://docs.example/final");
	});

	it("enforces the configured redirect limit", async () => {
		const fetchMock = vi.fn().mockResolvedValue(
			new Response(null, {
				status: 302,
				headers: { Location: "https://public.example/next" },
			}),
		);
		vi.stubGlobal("fetch", fetchMock);
		await expect(
			createWebFetchExecutor({ maxRedirects: 1 })(
				"https://public.example/start",
				"read",
				context,
			),
		).rejects.toThrow(/Too many redirects/);
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});
	it("does not forward authentication or custom secret headers across origins", async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(
				new Response(null, {
					status: 302,
					headers: { Location: "https://other.example/final" },
				}),
			)
			.mockResolvedValueOnce(
				new Response("ok", { headers: { "Content-Type": "text/plain" } }),
			);
		vi.stubGlobal("fetch", fetchMock);
		await createWebFetchExecutor({
			headers: {
				Authorization: "Bearer secret-token",
				"X-Api-Key": "private-api-key",
				Cookie: "session=private",
			},
		})("https://public.example/start", "read", context);
		expect(fetchMock).toHaveBeenCalledTimes(2);
		expect(fetchMock.mock.calls[0][1]?.headers).toMatchObject({
			Authorization: "Bearer secret-token",
			"X-Api-Key": "private-api-key",
			Cookie: "session=private",
		});
		expect(fetchMock.mock.calls[1][1]?.headers).not.toHaveProperty("Authorization");
		expect(fetchMock.mock.calls[1][1]?.headers).not.toHaveProperty("X-Api-Key");
		expect(fetchMock.mock.calls[1][1]?.headers).not.toHaveProperty("Cookie");
		expect(fetchMock.mock.calls[1][1]?.headers).toHaveProperty("Accept");
	});

	it("preserves caller headers for same-origin redirects", async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(
				new Response(null, {
					status: 302,
					headers: { Location: "/final" },
				}),
			)
			.mockResolvedValueOnce(
				new Response("ok", { headers: { "Content-Type": "text/plain" } }),
			);
		vi.stubGlobal("fetch", fetchMock);
		await createWebFetchExecutor({
			headers: { Authorization: "Bearer same-origin-token" },
		})("https://public.example/start", "read", context);
		expect(fetchMock.mock.calls[1][1]?.headers).toMatchObject({
			Authorization: "Bearer same-origin-token",
		});
	});

	it("does not fetch when the context signal was already aborted", async () => {
		const fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);
		const controller = new AbortController();
		controller.abort();
		await expect(
			createWebFetchExecutor()("https://public.example", "read", {
				...context,
				signal: controller.signal,
			}),
		).rejects.toThrow("Request was aborted");
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("cancels a redirect response body when redirect following is disabled", async () => {
		const cancel = vi.fn().mockResolvedValue(undefined);
		const fetchMock = vi.fn().mockResolvedValue({
			status: 302,
			headers: new Headers({ Location: "https://other.example/final" }),
			body: { cancel },
		});
		vi.stubGlobal("fetch", fetchMock);
		await expect(
			createWebFetchExecutor({ followRedirects: false })(
				"https://public.example/start",
				"read",
				context,
			),
		).resolves.toBe("Redirect to: https://other.example/final");
		expect(cancel).toHaveBeenCalledOnce();
	});
});
