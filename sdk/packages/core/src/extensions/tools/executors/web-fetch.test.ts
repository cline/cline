import type { AgentToolContext } from "@cline/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createWebFetchExecutor } from "./web-fetch";

const context: AgentToolContext = {
	agentId: "agent-1",
	conversationId: "conv-1",
	iteration: 1,
};

afterEach(() => vi.unstubAllGlobals());

describe("createWebFetchExecutor redirect security", () => {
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

});
