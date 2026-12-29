import { createServer } from "node:http";
import { describe, expect, it } from "vitest";
import { createWebFetchExecutor } from "./web-fetch";

describe("createWebFetchExecutor", () => {
	it("keeps the request timeout while the response body is being read", async () => {
		const server = createServer((_request, response) => {
			response.writeHead(200, { "content-type": "text/plain" });
			response.write("partial");
			// Never end the body.
		});
		await new Promise<void>((resolve) =>
			server.listen(0, "127.0.0.1", resolve),
		);
		const { port } = server.address() as { port: number };
		try {
			const executor = createWebFetchExecutor({ timeoutMs: 100 });
			await expect(
				executor(`http://127.0.0.1:${port}/`, "prompt", {
					agentId: "agent",
					iteration: 1,
				}),
			).rejects.toThrow("Request timed out after 100ms");
		} finally {
			server.closeAllConnections();
			await new Promise<void>((resolve) => server.close(() => resolve()));
		}
	});

	it("reports a caller abort instead of a timeout", async () => {
		const caller = new AbortController();
		const server = createServer((_request, response) => {
			response.writeHead(200, { "content-type": "text/plain" });
			response.write("partial");
			// Never end the body; the caller aborts instead.
			caller.abort();
		});
		await new Promise<void>((resolve) =>
			server.listen(0, "127.0.0.1", resolve),
		);
		const { port } = server.address() as { port: number };
		try {
			const executor = createWebFetchExecutor({ timeoutMs: 60_000 });
			const error = await executor(`http://127.0.0.1:${port}/`, "prompt", {
				agentId: "agent",
				iteration: 1,
				signal: caller.signal,
			}).catch((cause: unknown) => cause);
			expect(error).toBeInstanceOf(Error);
			expect((error as Error).name).toBe("AbortError");
		} finally {
			server.closeAllConnections();
			await new Promise<void>((resolve) => server.close(() => resolve()));
		}
	});
});
