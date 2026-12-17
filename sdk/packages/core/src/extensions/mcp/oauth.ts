import { randomUUID } from "node:crypto";
import type {
	OAuthClientProvider,
	OAuthDiscoveryState,
} from "@modelcontextprotocol/sdk/client/auth.js";
import {
	auth,
	discoverAuthorizationServerMetadata,
	discoverOAuthProtectedResourceMetadata,
	UnauthorizedError,
} from "@modelcontextprotocol/sdk/client/auth.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
	SSEClientTransport,
	SseError,
} from "@modelcontextprotocol/sdk/client/sse.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type {
	AuthorizationServerMetadata,
	OAuthClientInformationMixed,
	OAuthClientMetadata,
	OAuthProtectedResourceMetadata,
	OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js";
import {
	type OAuthServerCloseInfo,
	type OAuthServerListeningInfo,
	startLocalOAuthServer,
} from "../../auth/server";
import {
	getMcpServerOAuthState,
	McpOAuthClientChangedError,
	normalizeMcpServerOAuthState,
	resolveDefaultMcpSettingsPath,
	updateMcpServerOAuthStateAsync,
} from "./config-loader";
import { augmentMcpTimeoutError, resolveMcpRequestTimeoutMs } from "./timeout";
import type {
	McpServerOAuthClientConfig,
	McpServerOAuthState,
	McpServerRegistration,
} from "./types";

const DEFAULT_MCP_OAUTH_CALLBACK_PATH = "/mcp/oauth/callback";
const DEFAULT_MCP_OAUTH_CALLBACK_PORTS = [1456, 1457, 1458];
const DEFAULT_MCP_OAUTH_TIMEOUT_MS = 5 * 60 * 1000;

export type McpSdkAuthCapableTransport =
	| SSEClientTransport
	| StreamableHTTPClientTransport;

const MCP_REDIRECT_STATUS_CODES = new Set([301, 302, 303, 307, 308]);
const MAX_MCP_REDIRECTS = 20;
const CROSS_ORIGIN_SENSITIVE_HEADERS = new Set([
	"authorization",
	"cookie",
	"proxy-authorization",
]);
const CLIENT_MANAGED_MCP_HEADERS = new Set([
	"mcp-protocol-version",
	"mcp-session-id",
]);

function resolveConfiguredMcpHeaders(input: {
	headers?: Record<string, string>;
	oauthProvider?: OAuthClientProvider;
	restrictConfiguredHeadersToOrigin?: boolean;
}): Record<string, string> | undefined {
	if (!input.headers || !input.restrictConfiguredHeadersToOrigin) {
		return input.headers;
	}

	const entries = Object.entries(input.headers).filter(([name]) => {
		const normalized = name.toLowerCase();
		if (CLIENT_MANAGED_MCP_HEADERS.has(normalized)) {
			return false;
		}
		return normalized !== "authorization" || !input.oauthProvider;
	});
	return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

export function createOriginBoundMcpHeadersFetch(input: {
	endpointUrl: string;
	configuredHeaders: Record<string, string>;
	baseFetch?: FetchLike;
}): FetchLike {
	const configuredOrigin = new URL(input.endpointUrl).origin;
	const configuredHeaderNames = new Set(
		Object.keys(input.configuredHeaders).map((name) => name.toLowerCase()),
	);
	const baseFetch = input.baseFetch ?? globalThis.fetch;
	const stripCrossOriginHeaders = (headers: Headers): void => {
		const headerNamesToDelete: string[] = [];
		headers.forEach((_value, headerName) => {
			const normalized = headerName.toLowerCase();
			if (
				configuredHeaderNames.has(normalized) ||
				CROSS_ORIGIN_SENSITIVE_HEADERS.has(normalized)
			) {
				headerNamesToDelete.push(headerName);
			}
		});
		for (const headerName of headerNamesToDelete) {
			headers.delete(headerName);
		}
	};

	return async (requestInput, requestInit) => {
		const initialRequest =
			requestInput instanceof Request
				? new Request(requestInput, requestInit as RequestInit)
				: new Request(String(requestInput), requestInit as RequestInit);
		let currentUrl = new URL(initialRequest.url);
		let method = initialRequest.method;
		let body =
			method === "GET" || method === "HEAD"
				? undefined
				: await initialRequest.clone().arrayBuffer();
		const headers = new Headers(initialRequest.headers);
		if (currentUrl.origin !== configuredOrigin) {
			stripCrossOriginHeaders(headers);
		}

		for (let redirectCount = 0; ; redirectCount += 1) {
			const response = await baseFetch(currentUrl, {
				method,
				headers,
				body,
				redirect: "manual",
				signal: initialRequest.signal,
			});
			if (!MCP_REDIRECT_STATUS_CODES.has(response.status)) {
				return response;
			}
			if (redirectCount >= MAX_MCP_REDIRECTS) {
				await response.body?.cancel().catch(() => undefined);
				throw new Error(
					`MCP endpoint exceeded ${MAX_MCP_REDIRECTS} redirects.`,
				);
			}
			const location = response.headers.get("location");
			if (!location) {
				return response;
			}
			const nextUrl = new URL(location, currentUrl);
			await response.body?.cancel().catch(() => undefined);
			if (nextUrl.origin !== configuredOrigin) {
				stripCrossOriginHeaders(headers);
			}
			if (
				(response.status === 303 && method !== "GET" && method !== "HEAD") ||
				((response.status === 301 || response.status === 302) &&
					method === "POST")
			) {
				method = "GET";
				body = undefined;
				headers.delete("content-length");
				headers.delete("content-type");
			}
			currentUrl = nextUrl;
		}
	};
}

export interface CreateMcpOAuthProviderContextOptions {
	signal?: AbortSignal;
	expectedTransport?: McpServerRegistration["transport"];
	settingsPath?: string;
	serverName: string;
	redirectUrl: string;
	onAuthorizationUrl?: (url: string) => void | Promise<void>;
	clientInformation?: OAuthClientInformationMixed;
}

export interface McpOAuthProviderContext {
	provider: OAuthClientProvider;
	getLastAuthorizationUrl(): string | undefined;
	getLastOAuthState(): string | undefined;
	resetInteractiveState(): Promise<void>;
	markError(errorMessage: string): Promise<void>;
	markConnectionError(errorMessage: string): Promise<void>;
	markAuthorizationRequired(errorMessage: string): Promise<void>;
	/** True while a 401 left authorization pending for this server. */
	isAuthorizationRequired(): boolean;
	clearError(): Promise<void>;
}

export interface AuthorizeMcpServerOAuthOptions {
	serverName: string;
	filePath?: string;
	clientName?: string;
	clientVersion?: string;
	fetch?: FetchLike;
	openUrl?: (url: string) => void | Promise<void>;
	callbackHost?: string;
	callbackPorts?: number[];
	callbackPath?: string;
	timeoutMs?: number;
	successHtml?: string;
	onServerListening?: (info: OAuthServerListeningInfo) => void | Promise<void>;
	onServerClose?: (info: OAuthServerCloseInfo) => void | Promise<void>;
	signal?: AbortSignal;
}

export interface AuthorizeMcpServerOAuthResult {
	serverName: string;
	authorized: true;
	message: string;
}

function toErrorMessage(error: unknown): string {
	if (error instanceof Error) {
		const message = error.message.trim();
		if (message.length > 0) {
			return message;
		}
	}
	return String(error);
}

function createOAuthClientMetadata(redirectUrl: string): OAuthClientMetadata {
	return {
		client_name: "Cline",
		redirect_uris: [redirectUrl],
		grant_types: ["authorization_code", "refresh_token"],
		response_types: ["code"],
		token_endpoint_auth_method: "none",
	};
}

export function createMcpOAuthClientInformation(
	config: McpServerOAuthClientConfig | undefined,
): OAuthClientInformationMixed | undefined {
	return config
		? {
				client_id: config.clientId,
				...(config.clientSecret ? { client_secret: config.clientSecret } : {}),
			}
		: undefined;
}

function isSameOAuthClient(
	left: OAuthClientInformationMixed | undefined,
	right: OAuthClientInformationMixed | undefined,
): boolean {
	return (
		left?.client_id === right?.client_id &&
		left?.client_secret === right?.client_secret
	);
}

function assertOAuthClientUnchanged(
	serverName: string,
	current: McpServerOAuthState,
	expected: OAuthClientInformationMixed | undefined,
): void {
	if (
		!isSameOAuthClient(
			current.clientInformation as OAuthClientInformationMixed | undefined,
			expected,
		)
	) {
		throw new McpOAuthClientChangedError(serverName);
	}
}

export function createMcpOAuthProviderContext(
	options: CreateMcpOAuthProviderContextOptions,
): McpOAuthProviderContext {
	let state: McpServerOAuthState = {};
	try {
		state =
			getMcpServerOAuthState(options.serverName, {
				filePath: options.settingsPath,
			}) ?? {};
	} catch {
		state = {};
	}
	let lastAuthorizationUrl: string | undefined;
	let lastOAuthState: string | undefined;
	const currentClientInformation = () =>
		options.clientInformation ??
		(state.clientInformation as OAuthClientInformationMixed | undefined);
	const expectedOAuthClient = options.clientInformation
		? {
				clientId: options.clientInformation.client_id,
				...(options.clientInformation.client_secret
					? { clientSecret: options.clientInformation.client_secret }
					: {}),
			}
		: null;

	const patch = async (
		updater: (current: McpServerOAuthState) => McpServerOAuthState,
	): Promise<void> => {
		try {
			state = await updateMcpServerOAuthStateAsync(
				options.serverName,
				updater,
				{
					filePath: options.settingsPath,
					expectedOAuthClient,
					signal: options.signal,
					expectedTransport: options.expectedTransport,
				},
			);
		} catch (error) {
			if (
				options.signal?.aborted ||
				options.expectedTransport ||
				options.settingsPath ||
				error instanceof McpOAuthClientChangedError
			) {
				throw error;
			}
			// Programmatically supplied registrations may not have a settings file.
			// They still need a functional in-memory provider context.
			state = normalizeMcpServerOAuthState(updater(state)) ?? {};
		}
	};

	const provider: OAuthClientProvider = {
		get redirectUrl() {
			return state.redirectUrl ?? options.redirectUrl;
		},
		get clientMetadata() {
			return createOAuthClientMetadata(
				state.redirectUrl ?? options.redirectUrl,
			);
		},
		state: () => {
			lastOAuthState = randomUUID();
			return lastOAuthState;
		},
		clientInformation: currentClientInformation,
		saveClientInformation: async (clientInformation) => {
			const previousClientInformation = state.clientInformation as
				| OAuthClientInformationMixed
				| undefined;
			await patch((current) => {
				assertOAuthClientUnchanged(
					options.serverName,
					current,
					previousClientInformation,
				);
				const clientChanged = !isSameOAuthClient(
					current.clientInformation as OAuthClientInformationMixed | undefined,
					clientInformation,
				);
				return {
					...current,
					clientInformation: clientInformation as Record<string, unknown>,
					...(clientChanged
						? { tokens: undefined, lastAuthenticatedAt: undefined }
						: {}),
					redirectUrl: options.redirectUrl,
					lastError: undefined,
				};
			});
		},
		tokens: () =>
			currentClientInformation()?.client_id &&
			isSameOAuthClient(
				state.clientInformation as OAuthClientInformationMixed | undefined,
				currentClientInformation(),
			)
				? (state.tokens as OAuthTokens | undefined)
				: undefined,
		saveTokens: async (tokens) => {
			const lastAuthenticatedAt = Date.now();
			const clientInformation = currentClientInformation();
			if (!clientInformation?.client_id) {
				throw new Error("Cannot save MCP OAuth tokens without a client ID.");
			}
			await patch((current) => {
				// A pre-registered client is already bound by the guarded oauthClient
				// setting, so its first token write may establish clientInformation.
				// Dynamically registered clients must already be persisted and match.
				if (current.clientInformation || !options.clientInformation) {
					assertOAuthClientUnchanged(
						options.serverName,
						current,
						clientInformation,
					);
				}
				return {
					...current,
					tokens: tokens as Record<string, unknown>,
					clientInformation: clientInformation as Record<string, unknown>,
					redirectUrl: options.redirectUrl,
					lastError: undefined,
					// Freshly minted credentials satisfy a pending authorization, even
					// when the previous 401 came from a protected `tools/call`.
					authorizationRequired: undefined,
					lastAuthenticatedAt,
				};
			});
		},
		redirectToAuthorization: async (authorizationUrl) => {
			lastAuthorizationUrl = authorizationUrl.toString();
			await options.onAuthorizationUrl?.(lastAuthorizationUrl);
		},
		saveCodeVerifier: async (codeVerifier) => {
			const clientInformation = currentClientInformation();
			await patch((current) => {
				assertOAuthClientUnchanged(
					options.serverName,
					current,
					clientInformation,
				);
				return {
					...current,
					codeVerifier,
					redirectUrl: options.redirectUrl,
				};
			});
		},
		codeVerifier: () => {
			if (!state.codeVerifier) {
				throw new Error(
					`Missing OAuth code verifier for MCP server "${options.serverName}".`,
				);
			}
			return state.codeVerifier;
		},
		invalidateCredentials: async (scope) => {
			const clientInformation = state.clientInformation as
				| OAuthClientInformationMixed
				| undefined;
			await patch((current) => {
				assertOAuthClientUnchanged(
					options.serverName,
					current,
					clientInformation,
				);
				if (scope === "all") {
					return {
						lastError: current.lastError,
						redirectUrl: current.redirectUrl,
					};
				}
				return {
					...current,
					...(scope === "client" ? { clientInformation: undefined } : {}),
					...(scope === "tokens"
						? {
								tokens: undefined,
								lastAuthenticatedAt: undefined,
							}
						: {}),
					...(scope === "verifier" ? { codeVerifier: undefined } : {}),
					...(scope === "discovery" ? { discoveryState: undefined } : {}),
				};
			});
		},
		saveDiscoveryState: async (discoveryState) => {
			const clientInformation = state.clientInformation as
				| OAuthClientInformationMixed
				| undefined;
			await patch((current) => {
				assertOAuthClientUnchanged(
					options.serverName,
					current,
					clientInformation,
				);
				return {
					...current,
					discoveryState: discoveryState as unknown as Record<string, unknown>,
				};
			});
		},
		discoveryState: () =>
			state.discoveryState as OAuthDiscoveryState | undefined,
	};

	return {
		provider,
		getLastAuthorizationUrl: () => lastAuthorizationUrl,
		getLastOAuthState: () => lastOAuthState,
		resetInteractiveState: async () => {
			await patch((current) => {
				const configuredClientInformation = options.clientInformation;
				const configuredClientChanged =
					configuredClientInformation !== undefined &&
					!isSameOAuthClient(
						current.clientInformation as
							| OAuthClientInformationMixed
							| undefined,
						configuredClientInformation,
					);
				return {
					...current,
					...(configuredClientInformation
						? {
								clientInformation: configuredClientInformation as Record<
									string,
									unknown
								>,
							}
						: {}),
					...(configuredClientChanged
						? { tokens: undefined, lastAuthenticatedAt: undefined }
						: {}),
					codeVerifier: undefined,
					discoveryState: undefined,
					lastError: undefined,
					redirectUrl: options.redirectUrl,
				};
			});
		},
		markError: async (errorMessage) => {
			await patch((current) => ({
				...current,
				lastError: errorMessage,
			}));
		},
		markConnectionError: async (errorMessage) => {
			await patch((current) => ({
				...current,
				lastError: errorMessage,
				authorizationRequired: undefined,
			}));
		},
		markAuthorizationRequired: async (errorMessage) => {
			await patch((current) => ({
				...current,
				lastError: errorMessage,
				authorizationRequired: true,
			}));
		},
		isAuthorizationRequired: () => state.authorizationRequired === true,
		clearError: async () => {
			await patch((current) => ({
				...current,
				lastError: undefined,
				authorizationRequired: undefined,
			}));
		},
	};
}

export function createMcpSdkTransport(input: {
	registration: McpServerRegistration;
	oauthProvider?: OAuthClientProvider;
	fetch?: FetchLike;
	restrictConfiguredHeadersToOrigin?: boolean;
}): McpSdkAuthCapableTransport {
	const transport = input.registration.transport;
	if (transport.type === "stdio") {
		throw new Error(
			`MCP server "${input.registration.name}" uses stdio transport and does not support OAuth browser flow.`,
		);
	}

	const configuredHeaders = resolveConfiguredMcpHeaders({
		headers: transport.headers,
		oauthProvider: input.oauthProvider,
		restrictConfiguredHeadersToOrigin: input.restrictConfiguredHeadersToOrigin,
	});
	const requestInit = configuredHeaders
		? {
				headers: configuredHeaders,
			}
		: undefined;
	const effectiveFetch =
		input.restrictConfiguredHeadersToOrigin && configuredHeaders
			? createOriginBoundMcpHeadersFetch({
					endpointUrl: transport.url,
					configuredHeaders,
					baseFetch: input.fetch,
				})
			: input.fetch;
	// The upstream transports only surface a typed UnauthorizedError for a 401
	// when an OAuth provider is present. For passive connections without stored
	// tokens, translate the response at the fetch boundary so callers can show
	// an explicit sign-in action without starting discovery/registration/PKCE.
	const transportFetch: FetchLike | undefined = input.oauthProvider
		? effectiveFetch
		: async (url, init) => {
				const response = await (effectiveFetch ?? globalThis.fetch)(url, init);
				if (response.status === 401) {
					await response.body?.cancel().catch(() => undefined);
					throw new UnauthorizedError("MCP server requires authorization");
				}
				return response;
			};
	if (transport.type === "sse") {
		return new SSEClientTransport(new URL(transport.url), {
			authProvider: input.oauthProvider,
			requestInit,
			// The stream request must see the raw response: EventSource flattens
			// a thrown fetch error into a status-less error event, while a
			// passed-through 401 fails the connection with an SseError carrying
			// the HTTP code that isMcpUnauthorizedError recognizes.
			eventSourceInit: {
				fetch: (url, init) => (effectiveFetch ?? globalThis.fetch)(url, init),
			},
			fetch: transportFetch,
		});
	}

	return new StreamableHTTPClientTransport(new URL(transport.url), {
		authProvider: input.oauthProvider,
		requestInit,
		fetch: transportFetch,
	});
}

/**
 * Recognizes a 401 from a remote MCP server across transports. The streamable
 * HTTP transport (and SSE message POSTs) reject with the typed
 * UnauthorizedError raised at the fetch boundary, but the SSE stream request
 * runs inside EventSource, which consumes the response and reports the HTTP
 * status only through SseError's code.
 */
export function isMcpUnauthorizedError(error: unknown): boolean {
	return (
		error instanceof UnauthorizedError ||
		(error instanceof SseError && error.code === 401)
	);
}

function buildClient(input: {
	clientName?: string;
	clientVersion?: string;
}): Client {
	return new Client({
		name: input.clientName?.trim() || "@cline/core",
		version: input.clientVersion?.trim() || "0.0.0",
	});
}

export interface McpOAuthDiscoveryResult {
	authorizationServerUrl: string;
	authorizationServerMetadata: AuthorizationServerMetadata;
	resourceMetadata?: OAuthProtectedResourceMetadata;
}

/**
 * Probes the RFC 9728 protected-resource metadata and RFC 8414 authorization
 * server metadata a remote MCP server publishes.
 *
 * A public `initialize`/`tools/list` response does not prove that the server is
 * unauthenticated: the MCP spec lets a server leave discovery methods open and
 * protect only stateful calls such as `tools/call`. Published OAuth metadata is
 * the non-destructive signal that distinguishes such a server from a truly
 * public one, so no tool is ever invoked to find out.
 *
 * Returns `undefined` when no authorization server metadata is published, which
 * is the case for servers that do not implement OAuth at all.
 */
export async function discoverMcpOAuthMetadata(input: {
	serverUrl: string;
	fetch?: FetchLike;
}): Promise<McpOAuthDiscoveryResult | undefined> {
	let resourceMetadata: OAuthProtectedResourceMetadata | undefined;
	let authorizationServerUrl: string | undefined;
	try {
		resourceMetadata = await discoverOAuthProtectedResourceMetadata(
			input.serverUrl,
			{},
			input.fetch,
		);
		const [issuer] = resourceMetadata.authorization_servers ?? [];
		if (issuer) {
			authorizationServerUrl = issuer;
		}
	} catch {
		// RFC 9728 metadata is optional; fall back to the MCP origin below, which
		// is the legacy MCP behavior for servers that host their own auth server.
	}
	authorizationServerUrl ??= new URL("/", input.serverUrl).toString();
	const authorizationServerMetadata = await discoverAuthorizationServerMetadata(
		authorizationServerUrl,
		{ fetchFn: input.fetch },
	).catch(() => undefined);
	if (!authorizationServerMetadata) {
		return undefined;
	}
	return {
		authorizationServerUrl,
		authorizationServerMetadata,
		resourceMetadata,
	};
}

export async function authorizeMcpServerOAuth(
	options: AuthorizeMcpServerOAuthOptions,
): Promise<AuthorizeMcpServerOAuthResult> {
	const serverName = options.serverName.trim();
	if (!serverName) {
		throw new Error("MCP server name cannot be empty.");
	}
	if (options.signal?.aborted) {
		throw new Error(
			`MCP server "${serverName}" OAuth authorization was cancelled.`,
		);
	}

	const { resolveMcpServerRegistration } = await import("./config-loader");
	const settingsPath = options.filePath ?? resolveDefaultMcpSettingsPath();
	const registration = resolveMcpServerRegistration(serverName, {
		filePath: settingsPath,
	});
	if (!registration) {
		throw new Error(`MCP server "${serverName}" is not configured.`);
	}
	if (registration.transport.type === "stdio") {
		throw new Error(
			`MCP server "${serverName}" uses stdio transport and does not support OAuth browser flow.`,
		);
	}
	if (
		Object.keys(registration.transport.headers ?? {}).some(
			(name) => name.toLowerCase() === "authorization",
		)
	) {
		throw new Error(
			`MCP server "${serverName}" has a static Authorization header. Remove it before starting OAuth.`,
		);
	}
	const endpointUrl = registration.transport.url;
	const requestTimeoutMs = resolveMcpRequestTimeoutMs(
		registration.timeoutSeconds,
	);
	// Captured before the probe resets interactive state: a pending 401 from a
	// protected call must survive the reset and force a fresh authorization.
	const hadAuthorizationRequired =
		registration.oauth?.authorizationRequired === true;

	const flowSignal = options.signal;
	const flowFetch: FetchLike | undefined = flowSignal
		? (input, init) => {
				options.signal?.throwIfAborted();
				const requestSignal =
					init?.signal ?? (input instanceof Request ? input.signal : undefined);
				return (options.fetch ?? globalThis.fetch)(input, {
					...init,
					signal: AbortSignal.any([
						flowSignal,
						...(requestSignal ? [requestSignal] : []),
					]),
				});
			}
		: options.fetch;
	const callbackServer = await startLocalOAuthServer({
		host: options.callbackHost,
		ports: options.callbackPorts?.length
			? options.callbackPorts
			: DEFAULT_MCP_OAUTH_CALLBACK_PORTS,
		callbackPath: options.callbackPath ?? DEFAULT_MCP_OAUTH_CALLBACK_PATH,
		timeoutMs: options.timeoutMs ?? DEFAULT_MCP_OAUTH_TIMEOUT_MS,
		successHtml: options.successHtml,
		onListening: options.onServerListening,
		onClose: options.onServerClose,
	});
	if (!callbackServer.callbackUrl) {
		throw new Error("Unable to bind local MCP OAuth callback server.");
	}
	const cancelCallbackWait = () => callbackServer.cancelWait();
	options.signal?.addEventListener("abort", cancelCallbackWait, { once: true });
	if (options.signal?.aborted) {
		cancelCallbackWait();
	}

	const oauthContext = createMcpOAuthProviderContext({
		settingsPath,
		serverName,
		signal: options.signal,
		expectedTransport: registration.transport,
		redirectUrl: callbackServer.callbackUrl,
		clientInformation: createMcpOAuthClientInformation(
			registration.oauthClient,
		),
		onAuthorizationUrl: async (url) => {
			await options.openUrl?.(url);
		},
	});

	const client = buildClient(options);
	let retryClient: Client | undefined;
	try {
		await oauthContext.resetInteractiveState();
		const transport = createMcpSdkTransport({
			registration,
			oauthProvider: oauthContext.provider,
			fetch: flowFetch,
		});

		// Verifies the newly minted credentials with a fresh client so the probe
		// client's session (and its pre-authorization connection) is not reused.
		const verifyAuthorizedConnection = async (): Promise<void> => {
			retryClient = buildClient(options);
			const retryTransport = createMcpSdkTransport({
				registration,
				oauthProvider: oauthContext.provider,
				fetch: flowFetch,
			});
			await retryClient.connect(retryTransport, {
				timeout: requestTimeoutMs,
				signal: options.signal,
			});
			await retryClient.listTools(undefined, {
				timeout: requestTimeoutMs,
				signal: options.signal,
			});
			await oauthContext.clearError();
		};

		// Exchanges the code without a transport: the probe transport was closed so
		// the authorized client is the only live session on the server.
		const finishInteractiveAuthorization = async (
			authorizationCode: string,
		): Promise<void> => {
			const result = await auth(oauthContext.provider, {
				serverUrl: endpointUrl,
				authorizationCode,
				fetchFn: flowFetch,
			});
			if (result !== "AUTHORIZED") {
				throw new UnauthorizedError("Failed to authorize");
			}
		};

		// Waits for the local callback server and returns the validated code.
		const waitForAuthorizationCode = async (): Promise<string> => {
			if (!oauthContext.getLastAuthorizationUrl()) {
				throw new Error(
					`MCP server "${serverName}" did not provide an authorization URL.`,
				);
			}
			const callback = await callbackServer.waitForCallback();
			if (!callback) {
				if (options.signal?.aborted) {
					throw new Error(
						`MCP server "${serverName}" OAuth authorization was cancelled.`,
					);
				}
				throw new Error(
					"Timed out waiting for MCP OAuth authorization callback.",
				);
			}
			if (callback.error) {
				throw new Error(`OAuth authorization failed: ${callback.error}`);
			}
			if (!callback.code) {
				throw new Error(
					"OAuth callback did not include an authorization code.",
				);
			}
			const expectedState = oauthContext.getLastOAuthState();
			if (!expectedState) {
				throw new Error(
					`MCP server "${serverName}" did not start an OAuth stateful authorization flow.`,
				);
			}
			if (callback.state !== expectedState) {
				throw new Error("OAuth authorization failed: state mismatch.");
			}
			return callback.code;
		};

		try {
			await client.connect(transport, {
				timeout: requestTimeoutMs,
				signal: options.signal,
			});
			await client.listTools(undefined, {
				timeout: requestTimeoutMs,
				signal: options.signal,
			});
		} catch (error) {
			if (!isMcpUnauthorizedError(error)) {
				throw error;
			}
			await oauthContext.markAuthorizationRequired(
				`MCP server "${serverName}" requires OAuth authorization.`,
			);
			const authorizationCode = await waitForAuthorizationCode();
			await transport.finishAuth(authorizationCode);
			await verifyAuthorizedConnection();
			return {
				serverName,
				authorized: true,
				message: `MCP server "${serverName}" OAuth authorization completed.`,
			};
		}

		// A public initialize + tools/list is not proof of authorization: the MCP
		// spec allows a server to keep discovery methods open and protect only
		// stateful calls such as tools/call. Published OAuth metadata, plus the
		// absence of usable credentials, is what actually decides this.
		const existingAccessToken = (
			await oauthContext.provider.tokens()
		)?.access_token?.trim();
		if (existingAccessToken && !hadAuthorizationRequired) {
			await oauthContext.clearError();
			return {
				serverName,
				authorized: true,
				message: `MCP server "${serverName}" is already authorized.`,
			};
		}

		const discovery = await discoverMcpOAuthMetadata({
			serverUrl: endpointUrl,
			fetch: flowFetch,
		});
		options.signal?.throwIfAborted();
		if (!discovery) {
			if (hadAuthorizationRequired) {
				throw new Error(
					`MCP server "${serverName}" rejected an authenticated request but does not publish OAuth authorization server metadata, so a re-authorization flow cannot start.`,
				);
			}
			await oauthContext.clearError();
			return {
				serverName,
				authorized: true,
				message: `MCP server "${serverName}" is already authorized.`,
			};
		}

		await oauthContext.markAuthorizationRequired(
			`MCP server "${serverName}" requires OAuth authorization.`,
		);
		if (hadAuthorizationRequired) {
			// The stored credentials were rejected by a protected call. Drop them so
			// auth() starts a fresh interactive flow instead of refreshing stale
			// tokens or reporting AUTHORIZED without a user round trip.
			await oauthContext.provider.invalidateCredentials?.("tokens");
		}
		// The probe client holds a session the server may cap; release it before
		// the authorized client connects.
		await client.close().catch(() => undefined);
		const authResult = await auth(oauthContext.provider, {
			serverUrl: endpointUrl,
			fetchFn: flowFetch,
		});
		if (authResult === "AUTHORIZED") {
			// A stored refresh token completed the flow without a browser round trip.
			await verifyAuthorizedConnection();
		} else {
			const authorizationCode = await waitForAuthorizationCode();
			await finishInteractiveAuthorization(authorizationCode);
			await verifyAuthorizedConnection();
		}
		return {
			serverName,
			authorized: true,
			message: `MCP server "${serverName}" OAuth authorization completed.`,
		};
	} catch (error) {
		const cancelled = options.signal?.aborted === true;
		const message = cancelled
			? `MCP server "${serverName}" OAuth authorization was cancelled.`
			: toErrorMessage(
					augmentMcpTimeoutError(error, serverName, requestTimeoutMs),
				);
		if (!cancelled) {
			await oauthContext.markError(message);
		}
		throw new Error(message);
	} finally {
		options.signal?.removeEventListener("abort", cancelCallbackWait);
		await client.close().catch(() => undefined);
		await retryClient?.close().catch(() => undefined);
		callbackServer.close();
	}
}
