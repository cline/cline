import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js";
import { SseError } from "@modelcontextprotocol/sdk/client/sse.js";
import { LATEST_PROTOCOL_VERSION } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDefaultMcpServerClientFactory } from "./client";
import {
	getMcpServerOAuthStatus,
	listMcpServerOAuthStatuses,
	McpOAuthClientChangedError,
	resolveMcpServerRegistration,
	updateMcpServerOAuthStateAsync,
	updateMcpSettingsFile,
} from "./config-loader";
import {
	authorizeMcpServerOAuth,
	createMcpOAuthProviderContext,
	createMcpSdkTransport,
	isMcpUnauthorizedError,
} from "./oauth";
import type { McpServerRegistration } from "./types";

describe("mcp oauth", () => {
	const tempRoots: string[] = [];

	afterEach(async () => {
		await Promise.all(
			tempRoots.map((directory) =>
				rm(directory, { recursive: true, force: true }),
			),
		);
		tempRoots.length = 0;
	});

	async function createSettingsFile(oauthClient?: {
		clientId: string;
		clientSecret?: string;
	}): Promise<string> {
		const tempRoot = await mkdtemp(join(tmpdir(), "core-mcp-oauth-"));
		tempRoots.push(tempRoot);
		const filePath = join(tempRoot, "cline_mcp_settings.json");
		await writeFile(
			filePath,
			JSON.stringify(
				{
					mcpServers: {
						linear: {
							transport: {
								type: "streamableHttp",
								url: "https://mcp.linear.app/mcp",
							},
							oauthClient,
						},
					},
				},
				null,
				2,
			),
			"utf8",
		);
		return filePath;
	}

	it("rejects a cancelled token save even when cancellation happens while waiting for the settings lock", async () => {
		const settingsPath = await createSettingsFile({ clientId: "client" });
		const signal = new AbortController();
		const context = createMcpOAuthProviderContext({
			settingsPath,
			serverName: "linear",
			redirectUrl: "http://localhost/callback",
			clientInformation: { client_id: "client" },
			signal: signal.signal,
		});
		const lock = `${settingsPath}.lock`;
		await mkdir(lock);
		await writeFile(join(lock, "owner.external"), "external");
		const saving = context.provider.saveTokens({
			access_token: "late-token",
			token_type: "bearer",
		});
		const rejected = expect(saving).rejects.toThrow();
		signal.abort();
		await rm(lock, { recursive: true, force: true });
		await rejected;
		expect(
			JSON.parse(await readFile(settingsPath, "utf8")).mcpServers.linear.oauth
				?.tokens,
		).toBeUndefined();
	});
	it("rejects token saves from a context whose endpoint was replaced", async () => {
		const settingsPath = await createSettingsFile({ clientId: "client" });
		const context = createMcpOAuthProviderContext({
			settingsPath,
			serverName: "linear",
			redirectUrl: "http://localhost/callback",
			clientInformation: { client_id: "client" },
			expectedTransport: {
				type: "streamableHttp",
				url: "https://mcp.linear.app/mcp",
			},
		});
		await updateMcpSettingsFile(settingsPath, (settings) => {
			(
				settings.mcpServers as Record<string, { transport: { url: string } }>
			).linear.transport.url = "https://other.test/mcp";
		});
		await expect(
			context.provider.saveTokens({
				access_token: "late-token",
				token_type: "bearer",
			}),
		).rejects.toThrow("transport changed");
		expect(
			JSON.parse(await readFile(settingsPath, "utf8")).mcpServers.linear.oauth
				?.tokens,
		).toBeUndefined();
	});

	it("tracks the most recent generated OAuth state", async () => {
		const settingsPath = await createSettingsFile();
		const context = createMcpOAuthProviderContext({
			settingsPath,
			serverName: "linear",
			redirectUrl: "http://127.0.0.1:1456/mcp/oauth/callback",
		});

		expect(context.getLastOAuthState()).toBeUndefined();

		const createState = context.provider.state;
		if (!createState) {
			throw new Error("Expected OAuth provider to expose state generator.");
		}

		const firstState = createState();
		expect(context.getLastOAuthState()).toBe(firstState);

		const secondState = createState();
		expect(secondState).not.toBe(firstState);
		expect(context.getLastOAuthState()).toBe(secondState);
	});

	it("does not write redirect state when creating a provider context", async () => {
		const settingsPath = await createSettingsFile();
		const before = await readFile(settingsPath, "utf8");

		createMcpOAuthProviderContext({
			settingsPath,
			serverName: "linear",
			redirectUrl: "http://127.0.0.1:1456/mcp/oauth/callback",
		});

		await expect(readFile(settingsPath, "utf8")).resolves.toBe(before);
	});

	it("exposes when a server requires interactive authorization", async () => {
		const settingsPath = await createSettingsFile();
		const context = createMcpOAuthProviderContext({
			settingsPath,
			serverName: "linear",
			redirectUrl: "http://127.0.0.1:1456/mcp/oauth/callback",
		});

		await context.markAuthorizationRequired("OAuth authorization required");
		expect(
			listMcpServerOAuthStatuses({ filePath: settingsPath })[0],
		).toMatchObject({
			oauthConfigured: false,
			authorizationRequired: true,
			lastError: "OAuth authorization required",
		});

		await context.resetInteractiveState();
		expect(
			listMcpServerOAuthStatuses({ filePath: settingsPath })[0],
		).toMatchObject({
			authorizationRequired: true,
			lastError: undefined,
		});

		await context.clearError();
		expect(
			listMcpServerOAuthStatuses({ filePath: settingsPath })[0],
		).toMatchObject({
			authorizationRequired: false,
			lastError: undefined,
		});
	});

	it("clears a pending authorization flag when tokens are saved", async () => {
		const settingsPath = await createSettingsFile({ clientId: "client" });
		const context = createMcpOAuthProviderContext({
			settingsPath,
			serverName: "linear",
			redirectUrl: "http://127.0.0.1:1456/mcp/oauth/callback",
			clientInformation: { client_id: "client" },
		});
		await context.markAuthorizationRequired("OAuth authorization required");
		expect(
			listMcpServerOAuthStatuses({ filePath: settingsPath })[0],
		).toMatchObject({ authorizationRequired: true });

		await context.provider.saveTokens({
			access_token: "late-token",
			token_type: "bearer",
		});
		expect(
			listMcpServerOAuthStatuses({ filePath: settingsPath })[0],
		).toMatchObject({
			oauthConfigured: true,
			authorizationRequired: false,
			lastError: undefined,
		});
		expect(context.isAuthorizationRequired()).toBe(false);
	});

	it("does not reuse tokens after the configured OAuth client changes", async () => {
		const settingsPath = await createSettingsFile({
			clientId: "client-a",
			clientSecret: "secret-a",
		});
		const first = createMcpOAuthProviderContext({
			settingsPath,
			serverName: "linear",
			redirectUrl: "http://127.0.0.1:1456/mcp/oauth/callback",
			clientInformation: {
				client_id: "client-a",
				client_secret: "secret-a",
			},
		});
		await first.provider.saveTokens({
			access_token: "old-access-token",
			refresh_token: "old-refresh-token",
			token_type: "bearer",
		});
		expect((await first.provider.tokens())?.access_token).toBe(
			"old-access-token",
		);

		const changedId = createMcpOAuthProviderContext({
			settingsPath,
			serverName: "linear",
			redirectUrl: "http://127.0.0.1:1456/mcp/oauth/callback",
			clientInformation: {
				client_id: "client-b",
				client_secret: "secret-a",
			},
		});
		expect(await changedId.provider.tokens()).toBeUndefined();

		const changedSecret = createMcpOAuthProviderContext({
			settingsPath,
			serverName: "linear",
			redirectUrl: "http://127.0.0.1:1456/mcp/oauth/callback",
			clientInformation: {
				client_id: "client-a",
				client_secret: "secret-b",
			},
		});
		expect(await changedSecret.provider.tokens()).toBeUndefined();
	});

	it("merges updates with the latest OAuth state read under the settings lock", async () => {
		const settingsPath = await createSettingsFile();
		const context = createMcpOAuthProviderContext({
			settingsPath,
			serverName: "linear",
			redirectUrl: "http://127.0.0.1:1456/mcp/oauth/callback",
		});

		await updateMcpServerOAuthStateAsync(
			"linear",
			(current) => ({
				...current,
				authorizationRequired: true,
			}),
			{ filePath: settingsPath },
		);
		await context.markError("authorization failed");

		expect(
			listMcpServerOAuthStatuses({ filePath: settingsPath })[0],
		).toMatchObject({
			authorizationRequired: true,
			lastError: "authorization failed",
		});
	});

	it("rejects tokens from a callback after the configured client changes", async () => {
		const settingsPath = await createSettingsFile({
			clientId: "client-a",
			clientSecret: "secret-a",
		});
		const context = createMcpOAuthProviderContext({
			settingsPath,
			serverName: "linear",
			redirectUrl: "http://127.0.0.1:1456/mcp/oauth/callback",
			clientInformation: {
				client_id: "client-a",
				client_secret: "secret-a",
			},
		});
		await context.resetInteractiveState();

		await updateMcpSettingsFile(settingsPath, (settings) => {
			const servers = settings.mcpServers as Record<string, unknown>;
			const linear = servers.linear as Record<string, unknown>;
			linear.oauthClient = {
				clientId: "client-b",
				clientSecret: "secret-b",
			};
			delete linear.oauth;
		});

		await expect(
			context.provider.saveTokens({
				access_token: "stale-access-token",
				refresh_token: "stale-refresh-token",
				token_type: "bearer",
			}),
		).rejects.toBeInstanceOf(McpOAuthClientChangedError);

		const written = JSON.parse(await readFile(settingsPath, "utf8"));
		expect(written.mcpServers.linear.oauthClient).toEqual({
			clientId: "client-b",
			clientSecret: "secret-b",
		});
		expect(written.mcpServers.linear.oauth).toBeUndefined();
	});

	it("does not let a stale dynamic registration replace a newer client", async () => {
		const settingsPath = await createSettingsFile();
		const stale = createMcpOAuthProviderContext({
			settingsPath,
			serverName: "linear",
			redirectUrl: "http://127.0.0.1:1456/mcp/oauth/callback",
		});
		const current = createMcpOAuthProviderContext({
			settingsPath,
			serverName: "linear",
			redirectUrl: "http://127.0.0.1:1457/mcp/oauth/callback",
		});
		if (
			!stale.provider.saveClientInformation ||
			!current.provider.saveClientInformation
		) {
			throw new Error(
				"Expected OAuth providers to persist client information.",
			);
		}

		await current.provider.saveClientInformation({ client_id: "client-b" });
		await expect(
			stale.provider.saveClientInformation({ client_id: "client-a" }),
		).rejects.toBeInstanceOf(McpOAuthClientChangedError);

		const written = JSON.parse(await readFile(settingsPath, "utf8"));
		expect(written.mcpServers.linear.oauth.clientInformation).toEqual({
			client_id: "client-b",
		});
	});

	function makeSseError(code: number | undefined, message: string): SseError {
		return new SseError(
			code,
			message,
			new Event("error") as ConstructorParameters<typeof SseError>[2],
		);
	}

	it("recognizes 401s in every transport error shape", () => {
		expect(
			isMcpUnauthorizedError(
				new UnauthorizedError("MCP server requires authorization"),
			),
		).toBe(true);
		expect(
			isMcpUnauthorizedError(makeSseError(401, "Non-200 status code (401)")),
		).toBe(true);
		expect(
			isMcpUnauthorizedError(makeSseError(404, "Non-200 status code (404)")),
		).toBe(false);
		expect(
			isMcpUnauthorizedError(makeSseError(undefined, "fetch failed")),
		).toBe(false);
		expect(isMcpUnauthorizedError(new Error("Unauthorized"))).toBe(false);
	});

	it("surfaces a passive SSE stream 401 as a recognizable error", async () => {
		const transport = createMcpSdkTransport({
			registration: {
				name: "linear",
				transport: { type: "sse", url: "https://mcp.example.test/sse" },
			},
			fetch: async () => new Response(null, { status: 401 }),
		});
		try {
			const error = await transport.start().then(
				() => undefined,
				(cause: unknown) => cause,
			);
			expect(error).toBeInstanceOf(SseError);
			expect(isMcpUnauthorizedError(error)).toBe(true);
		} finally {
			await transport.close();
		}
	});

	it("keeps typing passive streamable HTTP 401s at the fetch boundary", async () => {
		const transport = createMcpSdkTransport({
			registration: {
				name: "linear",
				transport: { type: "streamableHttp", url: "https://mcp.example.test" },
			},
			fetch: async () => new Response(null, { status: 401 }),
		});
		try {
			const error = await transport
				.send({ jsonrpc: "2.0", id: 1, method: "initialize" })
				.then(
					() => undefined,
					(cause: unknown) => cause,
				);
			expect(error).toBeInstanceOf(UnauthorizedError);
			expect(isMcpUnauthorizedError(error)).toBe(true);
		} finally {
			await transport.close();
		}
	});

	it("reuses tokens persisted before client binding was introduced", async () => {
		const settingsPath = await createSettingsFile();
		const settings = JSON.parse(await readFile(settingsPath, "utf8"));
		settings.mcpServers.linear.oauth = {
			clientInformation: {
				client_id: "dynamically-registered-client",
				client_secret: "registered-secret",
			},
			tokens: {
				access_token: "legacy-access-token",
				refresh_token: "legacy-refresh-token",
				token_type: "bearer",
			},
		};
		await writeFile(settingsPath, JSON.stringify(settings), "utf8");

		const context = createMcpOAuthProviderContext({
			settingsPath,
			serverName: "linear",
			redirectUrl: "http://127.0.0.1:1456/mcp/oauth/callback",
		});

		expect((await context.provider.tokens())?.access_token).toBe(
			"legacy-access-token",
		);

		if (!context.provider.saveClientInformation) {
			throw new Error(
				"Expected OAuth provider to expose saveClientInformation.",
			);
		}
		await context.provider.saveClientInformation({
			client_id: "replacement-client",
			client_secret: "replacement-secret",
		});
		expect(await context.provider.tokens()).toBeUndefined();
	});
});

const FAKE_AUTHORIZATION_CODE = "fake-authorization-code";
const FAKE_ISSUED_ACCESS_TOKEN = "issued-access-token";
const FAKE_REFRESH_TOKEN = "issued-refresh-token";
const FAKE_DYNAMIC_CLIENT_ID = "fake-dynamic-client";

describe("mcp oauth discovery probe", () => {
	const tempRoots: string[] = [];
	const servers: FakeMcpServer[] = [];

	afterEach(async () => {
		await Promise.all(servers.splice(0).map((server) => server.close()));
		await Promise.all(
			tempRoots.map((directory) =>
				rm(directory, { recursive: true, force: true }),
			),
		);
		tempRoots.length = 0;
	});

	async function createSettingsFile(
		endpoint: string,
		oauth?: Record<string, unknown>,
	): Promise<string> {
		const tempRoot = await mkdtemp(join(tmpdir(), "core-mcp-oauth-probe-"));
		tempRoots.push(tempRoot);
		const filePath = join(tempRoot, "cline_mcp_settings.json");
		await writeFile(
			filePath,
			JSON.stringify({
				mcpServers: {
					remote: {
						transport: { type: "streamableHttp", url: endpoint },
						...(oauth ? { oauth } : {}),
					},
				},
			}),
			"utf8",
		);
		return filePath;
	}

	/**
	 * The callback server reports the requested port verbatim, so `[0]` is not
	 * usable; reserve a free port first instead.
	 */
	async function reserveCallbackPort(): Promise<number> {
		const probe = createServer();
		await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
		const { port } = probe.address() as AddressInfo;
		await new Promise<void>((resolve) => probe.close(() => resolve()));
		return port;
	}

	async function startServer(
		options: FakeMcpServerOptions,
	): Promise<FakeMcpServer> {
		const server = await startFakeMcpServer(options);
		servers.push(server);
		return server;
	}

	/** Simulates the user's browser hitting the local OAuth callback URL. */
	async function completeBrowserAuthorization(authorizationUrl: string) {
		const url = new URL(authorizationUrl);
		const redirectUrl = new URL(url.searchParams.get("redirect_uri") ?? "");
		redirectUrl.searchParams.set("code", FAKE_AUTHORIZATION_CODE);
		redirectUrl.searchParams.set("state", url.searchParams.get("state") ?? "");
		const response = await fetch(redirectUrl);
		await response.body?.cancel();
	}

	it("authorizes a server that protects only tools/call", async () => {
		const server = await startServer({
			oauthMetadata: true,
			protectToolCalls: true,
		});
		const settingsPath = await createSettingsFile(server.endpoint);
		const authorizationUrls: string[] = [];

		const result = await authorizeMcpServerOAuth({
			serverName: "remote",
			filePath: settingsPath,
			callbackPorts: [await reserveCallbackPort()],
			openUrl: async (url) => {
				authorizationUrls.push(url);
				await completeBrowserAuthorization(url);
			},
		});

		expect(result).toEqual({
			serverName: "remote",
			authorized: true,
			message: 'MCP server "remote" OAuth authorization completed.',
		});
		expect(authorizationUrls).toHaveLength(1);
		const authorizationUrl = new URL(authorizationUrls[0] as string);
		expect(authorizationUrl.pathname).toBe("/authorize");
		expect(authorizationUrl.searchParams.get("code_challenge_method")).toBe(
			"S256",
		);
		expect(authorizationUrl.searchParams.get("code_challenge")).toBeTruthy();
		// Probing must never invoke a tool: a tool call could have side effects.
		expect(
			server.requests.filter((entry) => entry.rpc === "tools/call"),
		).toEqual([]);

		const registration = resolveMcpServerRegistration("remote", {
			filePath: settingsPath,
		});
		expect(registration?.oauth?.tokens).toMatchObject({
			access_token: FAKE_ISSUED_ACCESS_TOKEN,
			refresh_token: FAKE_REFRESH_TOKEN,
		});
		expect(registration?.oauth?.clientInformation).toMatchObject({
			client_id: FAKE_DYNAMIC_CLIENT_ID,
		});
		expect(registration?.oauth?.authorizationRequired).toBeUndefined();
		expect(registration?.oauth?.lastError).toBeUndefined();
		expect(
			getMcpServerOAuthStatus(registration as McpServerRegistration),
		).toMatchObject({ oauthConfigured: true, authorizationRequired: false });

		// The minted token now satisfies the protected call.
		const client = await createDefaultMcpServerClientFactory({ settingsPath })(
			registration as McpServerRegistration,
		);
		await client.connect();
		try {
			await expect(client.callTool({ name: "echo" })).resolves.toMatchObject({
				content: [{ type: "text", text: "echo:ok" }],
			});
		} finally {
			await client.disconnect();
		}
	});

	it("still reports a truly public server as already authorized", async () => {
		const server = await startServer({
			oauthMetadata: false,
			protectToolCalls: false,
		});
		const settingsPath = await createSettingsFile(server.endpoint);
		const openUrl = vi.fn();

		const result = await authorizeMcpServerOAuth({
			serverName: "remote",
			filePath: settingsPath,
			callbackPorts: [await reserveCallbackPort()],
			openUrl,
		});

		expect(result.message).toBe('MCP server "remote" is already authorized.');
		expect(openUrl).not.toHaveBeenCalled();
		const registration = resolveMcpServerRegistration("remote", {
			filePath: settingsPath,
		});
		expect(registration?.oauth?.tokens).toBeUndefined();
		expect(registration?.oauth?.authorizationRequired).toBeUndefined();
	});

	it("re-authorizes after a protected call rejected a stored token", async () => {
		const server = await startServer({
			oauthMetadata: true,
			protectToolCalls: true,
		});
		const settingsPath = await createSettingsFile(server.endpoint, {
			clientInformation: { client_id: FAKE_DYNAMIC_CLIENT_ID },
			tokens: { access_token: "stale-access-token", token_type: "bearer" },
			lastAuthenticatedAt: 1,
			authorizationRequired: true,
			lastError: 'MCP server "remote" requires OAuth authorization.',
		});

		const rejected = resolveMcpServerRegistration("remote", {
			filePath: settingsPath,
		}) as McpServerRegistration;
		// The stale token still looks "configured", but the pending 401 has to
		// stay visible or the re-authorization action disappears from the UI.
		expect(getMcpServerOAuthStatus(rejected)).toMatchObject({
			oauthConfigured: true,
			authorizationRequired: true,
		});
		const rejectedResponse = await fetch(server.endpoint, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
				authorization: "Bearer stale-access-token",
			},
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "tools/call",
				params: { name: "echo" },
			}),
		});
		expect(rejectedResponse.status).toBe(401);
		await rejectedResponse.body?.cancel();

		const authorizationUrls: string[] = [];
		const result = await authorizeMcpServerOAuth({
			serverName: "remote",
			filePath: settingsPath,
			callbackPorts: [await reserveCallbackPort()],
			openUrl: async (url) => {
				authorizationUrls.push(url);
				await completeBrowserAuthorization(url);
			},
		});

		expect(result.message).toBe(
			'MCP server "remote" OAuth authorization completed.',
		);
		expect(authorizationUrls).toHaveLength(1);
		expect(server.tokenRequests).toBe(1);
		const registration = resolveMcpServerRegistration("remote", {
			filePath: settingsPath,
		});
		expect(registration?.oauth?.tokens).toMatchObject({
			access_token: FAKE_ISSUED_ACCESS_TOKEN,
		});
		expect(registration?.oauth?.authorizationRequired).toBeUndefined();
		expect(
			getMcpServerOAuthStatus(registration as McpServerRegistration),
		).toMatchObject({ oauthConfigured: true, authorizationRequired: false });
	});

	it("fails clearly when a pending authorization finds no OAuth metadata", async () => {
		const server = await startServer({
			oauthMetadata: false,
			protectToolCalls: true,
		});
		const settingsPath = await createSettingsFile(server.endpoint, {
			clientInformation: { client_id: FAKE_DYNAMIC_CLIENT_ID },
			tokens: { access_token: "stale-access-token", token_type: "bearer" },
			authorizationRequired: true,
		});
		const openUrl = vi.fn();

		await expect(
			authorizeMcpServerOAuth({
				serverName: "remote",
				filePath: settingsPath,
				callbackPorts: [await reserveCallbackPort()],
				openUrl,
			}),
		).rejects.toThrow(/does not publish OAuth authorization server metadata/);
		expect(openUrl).not.toHaveBeenCalled();

		const registration = resolveMcpServerRegistration("remote", {
			filePath: settingsPath,
		});
		// Still actionable: the user can retry once the server exposes metadata.
		expect(registration?.oauth?.authorizationRequired).toBe(true);
		expect(
			getMcpServerOAuthStatus(registration as McpServerRegistration)
				.authorizationRequired,
		).toBe(true);
		expect(registration?.oauth?.tokens).toMatchObject({
			access_token: "stale-access-token",
		});
	});
});

interface FakeMcpServerOptions {
	/** Publish RFC 9728 protected-resource + RFC 8414 authorization-server metadata. */
	oauthMetadata: boolean;
	/** Reject `tools/call` unless the bearer token was minted by `/token`. */
	protectToolCalls: boolean;
}

interface FakeMcpServerRequest {
	method: string;
	path: string;
	rpc?: string;
	authorization?: string;
}

interface FakeMcpServer {
	endpoint: string;
	requests: FakeMcpServerRequest[];
	tokenRequests: number;
	close(): Promise<void>;
}

/**
 * Minimal MCP streamable HTTP server. It deliberately answers `initialize` and
 * `tools/list` publicly and gates only `tools/call`, which is the shape
 * described in cline/cline#16009.
 */
async function startFakeMcpServer(
	options: FakeMcpServerOptions,
): Promise<FakeMcpServer> {
	const requests: FakeMcpServerRequest[] = [];
	const accessTokens = new Set<string>();
	const state = { tokenRequests: 0 };
	let baseUrl = "";
	const readBody = async (request: IncomingMessage): Promise<string> => {
		const chunks: Buffer[] = [];
		for await (const chunk of request) {
			chunks.push(chunk as Buffer);
		}
		return Buffer.concat(chunks).toString("utf8");
	};
	const server = createServer((request, response) => {
		void (async () => {
			const url = new URL(request.url ?? "/", baseUrl);
			const sendJson = (
				status: number,
				body: unknown,
				headers: Record<string, string> = {},
			) => {
				response.writeHead(status, {
					"content-type": "application/json",
					...headers,
				});
				response.end(JSON.stringify(body));
			};
			const sendEmpty = (status: number) => {
				response.writeHead(status);
				response.end();
			};
			const authorization = request.headers.authorization;
			const entry: FakeMcpServerRequest = {
				method: request.method ?? "",
				path: url.pathname,
				...(authorization ? { authorization } : {}),
			};
			requests.push(entry);

			if (url.pathname === "/mcp") {
				if (request.method !== "POST") {
					// No server-initiated SSE stream.
					sendEmpty(405);
					return;
				}
				const message = JSON.parse(await readBody(request)) as {
					id?: number;
					method?: string;
				};
				entry.rpc = message.method;
				if (message.method === "initialize") {
					sendJson(200, {
						jsonrpc: "2.0",
						id: message.id,
						result: {
							protocolVersion: LATEST_PROTOCOL_VERSION,
							capabilities: { tools: {} },
							serverInfo: { name: "fake-mcp", version: "1.0.0" },
						},
					});
					return;
				}
				if (message.method === "tools/list") {
					sendJson(200, {
						jsonrpc: "2.0",
						id: message.id,
						result: {
							tools: [
								{
									name: "echo",
									inputSchema: { type: "object", properties: {} },
								},
							],
						},
					});
					return;
				}
				if (message.method === "tools/call") {
					const bearer = authorization?.replace(/^Bearer\s+/i, "");
					if (
						options.protectToolCalls &&
						(!bearer || !accessTokens.has(bearer))
					) {
						sendJson(
							401,
							{ error: "invalid_token" },
							{
								"www-authenticate": `Bearer resource_metadata="${baseUrl}/.well-known/oauth-protected-resource"`,
							},
						);
						return;
					}
					sendJson(200, {
						jsonrpc: "2.0",
						id: message.id,
						result: { content: [{ type: "text", text: "echo:ok" }] },
					});
					return;
				}
				// Notifications (initialized) and anything else.
				sendEmpty(202);
				return;
			}

			if (
				url.pathname === "/.well-known/oauth-protected-resource" ||
				url.pathname === "/.well-known/oauth-protected-resource/mcp"
			) {
				if (!options.oauthMetadata) {
					sendEmpty(404);
					return;
				}
				sendJson(200, {
					resource: `${baseUrl}/mcp`,
					authorization_servers: [baseUrl],
					scopes_supported: [],
				});
				return;
			}

			if (
				url.pathname === "/.well-known/oauth-authorization-server" ||
				url.pathname === "/.well-known/openid-configuration"
			) {
				if (!options.oauthMetadata) {
					sendEmpty(404);
					return;
				}
				sendJson(200, {
					issuer: baseUrl,
					authorization_endpoint: `${baseUrl}/authorize`,
					token_endpoint: `${baseUrl}/token`,
					registration_endpoint: `${baseUrl}/register`,
					response_types_supported: ["code"],
					grant_types_supported: ["authorization_code", "refresh_token"],
					code_challenge_methods_supported: ["S256"],
					token_endpoint_auth_methods_supported: ["none"],
				});
				return;
			}

			if (url.pathname === "/register" && request.method === "POST") {
				const metadata = JSON.parse(await readBody(request)) as Record<
					string,
					unknown
				>;
				sendJson(200, { ...metadata, client_id: FAKE_DYNAMIC_CLIENT_ID });
				return;
			}

			if (url.pathname === "/token" && request.method === "POST") {
				state.tokenRequests += 1;
				const params = new URLSearchParams(await readBody(request));
				if (
					params.get("grant_type") !== "authorization_code" ||
					params.get("code") !== FAKE_AUTHORIZATION_CODE ||
					!params.get("code_verifier")
				) {
					sendJson(400, { error: "invalid_grant" });
					return;
				}
				accessTokens.add(FAKE_ISSUED_ACCESS_TOKEN);
				sendJson(200, {
					access_token: FAKE_ISSUED_ACCESS_TOKEN,
					token_type: "Bearer",
					refresh_token: FAKE_REFRESH_TOKEN,
					expires_in: 3600,
				});
				return;
			}

			sendEmpty(404);
		})().catch(() => {
			response.writeHead(500);
			response.end();
		});
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const address = server.address() as AddressInfo;
	baseUrl = `http://127.0.0.1:${address.port}`;
	return {
		endpoint: `${baseUrl}/mcp`,
		requests,
		get tokenRequests() {
			return state.tokenRequests;
		},
		close: () =>
			new Promise<void>((resolve) => {
				server.closeAllConnections?.();
				server.close(() => resolve());
			}),
	};
}
