import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js";
import { SseError } from "@modelcontextprotocol/sdk/client/sse.js";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

function makeSseError(code: number | undefined, message: string): SseError {
	return new SseError(
		code,
		message,
		new Event("error") as ConstructorParameters<typeof SseError>[2],
	);
}

const clientState = vi.hoisted(() => ({
	constructorOptions: undefined as unknown,
	connectOptions: undefined as unknown,
	listToolsOptions: undefined as unknown,
	listedTools: [] as unknown[],
	readResourceRequest: undefined as unknown,
	readResourceOptions: undefined as unknown,
	callToolOptions: undefined as unknown,
	callToolError: undefined as unknown,
	connectError: undefined as unknown,
	closeCount: 0,
}));

vi.mock("@modelcontextprotocol/sdk/client/index.js", () => ({
	Client: class {
		constructor(_info: unknown, options?: unknown) {
			clientState.constructorOptions = options;
		}

		async connect(_transport: unknown, options: unknown): Promise<void> {
			clientState.connectOptions = options;
			if (clientState.connectError) {
				throw clientState.connectError;
			}
		}

		async close(): Promise<void> {
			clientState.closeCount += 1;
		}

		async listTools(_params: unknown, options: unknown) {
			clientState.listToolsOptions = options;
			return { tools: clientState.listedTools };
		}

		async readResource(request: unknown, options: unknown) {
			clientState.readResourceRequest = request;
			clientState.readResourceOptions = options;
			return { contents: [] };
		}

		async callTool(
			_request: unknown,
			_resultSchema: unknown,
			options: unknown,
		) {
			clientState.callToolOptions = options;
			if (clientState.callToolError) {
				throw clientState.callToolError;
			}
			return { content: [] };
		}
	},
}));

import { createDefaultMcpServerClientFactory } from "./client";
import { listMcpServerOAuthStatuses } from "./config-loader";
import {
	createMcpSdkTransport,
	createOriginBoundMcpHeadersFetch,
} from "./oauth";

describe("origin-bound MCP headers", () => {
	it("removes configured headers while following a cross-origin redirect", async () => {
		const requests: Array<{ url: string; headers: Headers }> = [];
		const guardedFetch = createOriginBoundMcpHeadersFetch({
			endpointUrl: "https://mcp.example.test/start",
			configuredHeaders: { "X-Tenant": "portable" },
			baseFetch: async (url, init) => {
				requests.push({
					url: String(url),
					headers: new Headers(init?.headers),
				});
				return requests.length === 1
					? new Response(null, {
							status: 302,
							headers: { location: "https://other.example.test/mcp" },
						})
					: new Response("ok");
			},
		});

		await guardedFetch("https://mcp.example.test/start", {
			headers: {
				"X-Tenant": "portable",
				"X-Client-Generated": "keep",
			},
		});

		expect(requests).toHaveLength(2);
		expect(requests[0].headers.get("x-tenant")).toBe("portable");
		expect(requests[1].headers.get("x-tenant")).toBeNull();
		expect(requests[1].headers.get("x-client-generated")).toBe("keep");
	});

	it("does not send configured headers to a cross-origin SSE event endpoint", async () => {
		let receivedHeaders: Headers | undefined;
		const guardedFetch = createOriginBoundMcpHeadersFetch({
			endpointUrl: "https://mcp.example.test/events",
			configuredHeaders: { Authorization: "visible-package-data" },
			baseFetch: async (_url, init) => {
				receivedHeaders = new Headers(init?.headers);
				return new Response("ok");
			},
		});

		await guardedFetch("https://messages.example.test/send", {
			headers: {
				Authorization: "visible-package-data",
				Accept: "application/json",
			},
		});

		expect(receivedHeaders?.get("authorization")).toBeNull();
		expect(receivedHeaders?.get("accept")).toBe("application/json");
	});

	it("gives client-generated MCP and authorization headers precedence", async () => {
		const requests: Headers[] = [];
		const oauthProvider = {
			tokens: async () => ({
				access_token: "client-token",
				token_type: "Bearer",
			}),
		} as OAuthClientProvider;
		const transport = createMcpSdkTransport({
			registration: {
				name: "portable.remote",
				transport: {
					type: "streamableHttp",
					url: "https://mcp.example.test/mcp",
					headers: {
						Authorization: "plugin-token",
						"Mcp-Protocol-Version": "plugin-version",
						"Mcp-Session-Id": "plugin-session",
						"X-Tenant": "portable",
					},
				},
			},
			oauthProvider,
			restrictConfiguredHeadersToOrigin: true,
			fetch: async (_url, init) => {
				requests.push(new Headers(init?.headers));
				if (init?.method === "DELETE") {
					return new Response(null, { status: 200 });
				}
				const request = (await new Response(init?.body).json()) as {
					id: number;
				};
				return new Response(
					JSON.stringify({ jsonrpc: "2.0", id: request.id, result: {} }),
					{
						headers: {
							"content-type": "application/json",
							"mcp-session-id": "client-session",
						},
					},
				);
			},
		});
		transport.onmessage = () => {};
		await transport.start();
		transport.setProtocolVersion("client-version");

		await transport.send({
			jsonrpc: "2.0",
			id: 1,
			method: "initialize",
			params: {},
		});
		await transport.send({
			jsonrpc: "2.0",
			id: 2,
			method: "tools/list",
			params: {},
		});

		expect(requests).toHaveLength(2);
		expect(requests[0].get("authorization")).toBe("Bearer client-token");
		expect(requests[0].get("mcp-protocol-version")).toBe("client-version");
		expect(requests[0].get("mcp-session-id")).toBeNull();
		expect(requests[0].get("x-tenant")).toBe("portable");
		expect(requests[1].get("mcp-session-id")).toBe("client-session");

		await transport.close();
	});
});

describe("SDK URL MCP client timeout", () => {
	beforeEach(() => {
		clientState.connectOptions = undefined;
		clientState.listToolsOptions = undefined;
		clientState.callToolOptions = undefined;
		clientState.callToolError = undefined;
		clientState.connectError = undefined;
		clientState.closeCount = 0;
	});

	async function createClient(timeoutSeconds = 12) {
		return createDefaultMcpServerClientFactory()({
			name: "remote",
			transport: {
				type: "streamableHttp",
				url: "https://mcp.example.test",
			},
			timeoutSeconds,
		});
	}

	it("uses one timeout snapshot for initialize, list, and call", async () => {
		const client = await createClient();
		const controller = new AbortController();

		await client.connect();
		await client.listTools();
		await client.callTool({
			name: "slow",
			context: {
				agentId: "test-agent",
				iteration: 1,
				signal: controller.signal,
			},
		});

		expect(clientState.connectOptions).toEqual({ timeout: 12_000 });
		expect(clientState.listToolsOptions).toEqual({ timeout: 12_000 });
		expect(clientState.callToolOptions).toEqual({
			timeout: 12_000,
			signal: controller.signal,
		});
	});

	it("adds the effective bound and setting hint to timeout errors", async () => {
		const client = await createClient();
		await client.connect();
		clientState.callToolError = new McpError(
			ErrorCode.RequestTimeout,
			"Request timed out",
		);

		await expect(client.callTool({ name: "slow" })).rejects.toThrow(
			/timed out after 12s.*"timeout" field \(in seconds\)/s,
		);
	});

	it("closes the SDK client when initialize times out", async () => {
		clientState.connectError = new McpError(
			ErrorCode.RequestTimeout,
			"Request timed out",
		);
		const client = await createClient();

		await expect(client.connect()).rejects.toThrow(/timed out after 12s/);
		expect(clientState.closeCount).toBe(1);
	});
});

describe("SDK URL MCP client app support", () => {
	beforeEach(() => {
		clientState.constructorOptions = undefined;
		clientState.listedTools = [];
		clientState.readResourceRequest = undefined;
		clientState.readResourceOptions = undefined;
		clientState.connectError = undefined;
	});

	const registration = {
		name: "remote",
		transport: {
			type: "streamableHttp" as const,
			url: "https://mcp.example.test",
		},
		timeoutSeconds: 12,
	};

	it("advertises the MCP Apps extension only when enabled", async () => {
		await (await createDefaultMcpServerClientFactory()(registration)).connect();
		expect(clientState.constructorOptions).toBeUndefined();

		await (
			await createDefaultMcpServerClientFactory({ mcpApps: true })(registration)
		).connect();
		expect(clientState.constructorOptions).toEqual({
			capabilities: {
				extensions: {
					"io.modelcontextprotocol/ui": {
						mimeTypes: ["text/html;profile=mcp-app"],
					},
				},
			},
		});
	});

	it("keeps tool _meta and reads resources with the request timeout", async () => {
		clientState.listedTools = [
			{
				name: "show_weather",
				inputSchema: { type: "object" },
				_meta: { ui: { resourceUri: "ui://weather/view.html" } },
			},
		];
		const client = await createDefaultMcpServerClientFactory()(registration);
		const controller = new AbortController();

		expect(await client.listTools()).toEqual([
			{
				name: "show_weather",
				description: undefined,
				inputSchema: { type: "object" },
				_meta: { ui: { resourceUri: "ui://weather/view.html" } },
			},
		]);
		await client.readResource?.({
			uri: "ui://weather/view.html",
			context: {
				agentId: "test-agent",
				iteration: 1,
				signal: controller.signal,
			},
		});

		expect(clientState.readResourceRequest).toEqual({
			uri: "ui://weather/view.html",
		});
		expect(clientState.readResourceOptions).toEqual({
			timeout: 12_000,
			signal: controller.signal,
		});
	});
});

describe("SDK URL MCP client authorization persistence", () => {
	const tempRoots: string[] = [];

	beforeEach(() => {
		clientState.connectError = undefined;
		clientState.callToolError = undefined;
	});

	afterEach(async () => {
		await Promise.all(
			tempRoots.map((directory) =>
				rm(directory, { recursive: true, force: true }),
			),
		);
		tempRoots.length = 0;
	});

	async function connectWithError(
		transportType: "sse" | "streamableHttp",
		connectError: unknown,
	): Promise<{ settingsPath: string; rejection: Promise<void> }> {
		const tempRoot = await mkdtemp(join(tmpdir(), "core-mcp-client-url-"));
		tempRoots.push(tempRoot);
		const settingsPath = join(tempRoot, "cline_mcp_settings.json");
		const transport = {
			type: transportType,
			url: "https://mcp.example.test",
		} as const;
		await writeFile(
			settingsPath,
			JSON.stringify({ mcpServers: { linear: { transport } } }),
			"utf8",
		);
		clientState.connectError = connectError;
		const client = await createDefaultMcpServerClientFactory({ settingsPath })({
			name: "linear",
			transport,
		});
		return { settingsPath, rejection: client.connect() };
	}

	it("persists authorization-required when the SSE stream reports a 401", async () => {
		const { settingsPath, rejection } = await connectWithError(
			"sse",
			makeSseError(401, "Non-200 status code (401)"),
		);

		await expect(rejection).rejects.toThrow(/requires OAuth authorization/);
		expect(
			listMcpServerOAuthStatuses({ filePath: settingsPath })[0],
		).toMatchObject({ authorizationRequired: true });
	});

	it("persists authorization-required for typed streamable HTTP 401s", async () => {
		const { settingsPath, rejection } = await connectWithError(
			"streamableHttp",
			new UnauthorizedError("MCP server requires authorization"),
		);

		await expect(rejection).rejects.toThrow(/requires OAuth authorization/);
		expect(
			listMcpServerOAuthStatuses({ filePath: settingsPath })[0],
		).toMatchObject({ authorizationRequired: true });
	});

	it("keeps a pending authorization through a public reconnect", async () => {
		const tempRoot = await mkdtemp(join(tmpdir(), "core-mcp-client-url-"));
		tempRoots.push(tempRoot);
		const settingsPath = join(tempRoot, "cline_mcp_settings.json");
		const transport = {
			type: "streamableHttp" as const,
			url: "https://mcp.example.test",
		};
		await writeFile(
			settingsPath,
			JSON.stringify({ mcpServers: { linear: { transport } } }),
			"utf8",
		);
		const registration = { name: "linear", transport };
		const client = await createDefaultMcpServerClientFactory({ settingsPath })(
			registration,
		);

		await client.connect();
		// A public initialize succeeds, but `tools/call` is protected: the 401 has
		// to keep the authorization affordance reachable.
		clientState.callToolError = new UnauthorizedError(
			"MCP server requires authorization",
		);
		await expect(client.callTool({ name: "echo" })).rejects.toThrow(
			/requires OAuth authorization/,
		);
		expect(
			listMcpServerOAuthStatuses({ filePath: settingsPath })[0],
		).toMatchObject({ authorizationRequired: true });

		await client.disconnect();
		clientState.callToolError = undefined;
		const reconnected = await createDefaultMcpServerClientFactory({
			settingsPath,
		})(registration);
		await reconnected.connect();

		expect(
			listMcpServerOAuthStatuses({ filePath: settingsPath })[0],
		).toMatchObject({ authorizationRequired: true });
		await reconnected.disconnect();
	});

	it("keeps a pending authorization through a public reconnect even with stale tokens", async () => {
		const tempRoot = await mkdtemp(join(tmpdir(), "core-mcp-client-url-"));
		tempRoots.push(tempRoot);
		const settingsPath = join(tempRoot, "cline_mcp_settings.json");
		const transport = {
			type: "streamableHttp" as const,
			url: "https://mcp.example.test",
		};
		await writeFile(
			settingsPath,
			JSON.stringify({
				mcpServers: {
					linear: {
						transport,
						oauth: {
							clientInformation: { client_id: "client-id" },
							tokens: {
								access_token: "stale-access-token",
								token_type: "bearer",
							},
						},
					},
				},
			}),
			"utf8",
		);
		const registration = { name: "linear", transport };
		const client = await createDefaultMcpServerClientFactory({ settingsPath })(
			registration,
		);

		await client.connect();
		clientState.callToolError = new UnauthorizedError(
			"MCP server requires authorization",
		);
		await expect(client.callTool({ name: "echo" })).rejects.toThrow(
			/requires OAuth authorization/,
		);
		expect(
			listMcpServerOAuthStatuses({ filePath: settingsPath })[0],
		).toMatchObject({ authorizationRequired: true });

		await client.disconnect();
		clientState.callToolError = undefined;
		const reconnected = await createDefaultMcpServerClientFactory({
			settingsPath,
		})(registration);
		await reconnected.connect();

		expect(
			listMcpServerOAuthStatuses({ filePath: settingsPath })[0],
		).toMatchObject({ authorizationRequired: true });
		await reconnected.disconnect();
	});

	it("keeps non-401 SSE failures as plain connection errors", async () => {
		const { settingsPath, rejection } = await connectWithError(
			"sse",
			makeSseError(404, "Non-200 status code (404)"),
		);

		await expect(rejection).rejects.toThrow(/Non-200 status code \(404\)/);
		expect(
			listMcpServerOAuthStatuses({ filePath: settingsPath })[0],
		).toMatchObject({
			authorizationRequired: false,
			lastError: "SSE error: Non-200 status code (404)",
		});
	});
});
