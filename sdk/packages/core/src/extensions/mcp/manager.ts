import {
	isMcpTimeoutConfigured,
	resolveMcpTimeoutSeconds,
} from "@cline/shared";
import type {
	McpConnectionStatus,
	McpManager,
	McpManagerOptions,
	McpResourceReadRequest,
	McpResourceReadResult,
	McpServerClient,
	McpServerRegistration,
	McpServerSnapshot,
	McpToolCallRequest,
	McpToolCallResult,
	McpToolDescriptor,
} from "./types";

const DEFAULT_TOOLS_CACHE_TTL_MS = 5000;

type ManagedServerState = {
	registration: McpServerRegistration;
	client?: McpServerClient;
	status: McpConnectionStatus;
	lastError?: string;
	updatedAt: number;
	toolCache?: readonly McpToolDescriptor[];
	toolCacheUpdatedAt?: number;
};

function nowMs(): number {
	return Date.now();
}

function cloneTools(
	tools: readonly McpToolDescriptor[],
): readonly McpToolDescriptor[] {
	return tools.map((tool) => ({
		name: tool.name,
		description: tool.description,
		inputSchema: tool.inputSchema,
		...(tool.annotations ? { annotations: tool.annotations } : {}),
		...(tool._meta ? { _meta: tool._meta } : {}),
	}));
}

export class InMemoryMcpManager implements McpManager {
	private readonly toolsCacheTtlMs: number;
	private readonly clientFactory: McpManagerOptions["clientFactory"];
	private readonly servers = new Map<string, ManagedServerState>();
	private readonly operationLocks = new Map<string, Promise<void>>();

	constructor(options: McpManagerOptions) {
		this.clientFactory = options.clientFactory;
		this.toolsCacheTtlMs =
			options.toolsCacheTtlMs ?? DEFAULT_TOOLS_CACHE_TTL_MS;
	}

	async registerServer(registration: McpServerRegistration): Promise<void> {
		await this.runExclusive(registration.name, async () => {
			const existing = this.servers.get(registration.name);
			if (!existing) {
				this.servers.set(registration.name, {
					registration: { ...registration },
					status: "disconnected",
					updatedAt: nowMs(),
				});
				return;
			}

			const didTransportChange =
				JSON.stringify(existing.registration.transport) !==
				JSON.stringify(registration.transport);
			// A client snapshots the timeout at construction. Preserve an
			// unconfigured or malformed value as distinct from an explicit default
			// because stdio initialize uses its default connect budget only when
			// the timeout is not explicitly configured.
			const didTimeoutChange =
				isMcpTimeoutConfigured(existing.registration.timeoutSeconds) !==
					isMcpTimeoutConfigured(registration.timeoutSeconds) ||
				resolveMcpTimeoutSeconds(existing.registration.timeoutSeconds) !==
					resolveMcpTimeoutSeconds(registration.timeoutSeconds);
			existing.registration = { ...registration };
			existing.updatedAt = nowMs();

			if (didTransportChange || didTimeoutChange) {
				await this.disconnectState(existing);
				existing.client = undefined;
				existing.toolCache = undefined;
				existing.toolCacheUpdatedAt = undefined;
			}
		});
	}

	async unregisterServer(serverName: string): Promise<void> {
		await this.runExclusive(serverName, async () => {
			const state = this.requireServer(serverName);
			await this.disconnectState(state);
			this.servers.delete(serverName);
		});
	}

	async connectServer(serverName: string): Promise<void> {
		await this.runExclusive(serverName, async () => {
			const state = this.requireServer(serverName);
			await this.connectState(state);
		});
	}

	async disconnectServer(serverName: string): Promise<void> {
		await this.runExclusive(serverName, async () => {
			const state = this.requireServer(serverName);
			await this.disconnectState(state);
		});
	}

	async setServerDisabled(
		serverName: string,
		disabled: boolean,
	): Promise<void> {
		await this.runExclusive(serverName, async () => {
			const state = this.requireServer(serverName);
			state.registration = {
				...state.registration,
				disabled,
			};
			state.updatedAt = nowMs();
			if (disabled) {
				await this.disconnectState(state);
			}
		});
	}

	listServers(): readonly McpServerSnapshot[] {
		return [...this.servers.values()]
			.map((state) => ({
				name: state.registration.name,
				status: state.status,
				disabled: state.registration.disabled === true,
				lastError: state.lastError,
				toolCount: state.toolCache?.length ?? 0,
				updatedAt: state.updatedAt,
				metadata: state.registration.metadata,
			}))
			.sort((a, b) => a.name.localeCompare(b.name));
	}

	async listTools(serverName: string): Promise<readonly McpToolDescriptor[]> {
		const state = this.requireServer(serverName);
		const fetchedAt = state.toolCacheUpdatedAt ?? 0;
		if (state.toolCache && nowMs() - fetchedAt <= this.toolsCacheTtlMs) {
			return state.toolCache;
		}
		return this.refreshTools(serverName);
	}

	async refreshTools(
		serverName: string,
	): Promise<readonly McpToolDescriptor[]> {
		return this.runExclusive(serverName, async () => {
			const state = this.requireServer(serverName);
			const client = await this.ensureConnectedClient(state);
			const tools = await client.listTools();
			const cloned = cloneTools(tools);
			state.toolCache = cloned;
			state.toolCacheUpdatedAt = nowMs();
			state.updatedAt = nowMs();
			return cloned;
		});
	}

	async callTool(request: McpToolCallRequest): Promise<McpToolCallResult> {
		return this.runExclusive(request.serverName, async () => {
			const state = this.requireServer(request.serverName);
			const client = await this.ensureConnectedClient(state);
			state.updatedAt = nowMs();
			return client.callTool({
				name: request.toolName,
				arguments: request.arguments,
				context: request.context,
			});
		});
	}

	async readResource(
		request: McpResourceReadRequest,
	): Promise<McpResourceReadResult> {
		const current = this.requireServer(request.serverName);
		const client =
			current.status === "connected" &&
			current.client &&
			!current.registration.disabled
				? current.client
				: await this.runExclusive(request.serverName, async () =>
						this.ensureConnectedClient(this.requireServer(request.serverName)),
					);
		this.requireServer(request.serverName).updatedAt = nowMs();
		if (!client.readResource) {
			throw new Error(
				`MCP server "${request.serverName}" client does not support reading resources.`,
			);
		}
		return client.readResource({
			uri: request.uri,
			context: request.context,
		});
	}

	async dispose(): Promise<void> {
		const names = [...this.servers.keys()];
		// One wedged server (e.g. a stdio child that never exits) must not stop
		// the remaining servers from being disconnected.
		const errors: unknown[] = [];
		for (const name of names) {
			try {
				await this.unregisterServer(name);
			} catch (error) {
				errors.push(error);
			}
		}
		if (errors.length > 0) {
			throw new AggregateError(errors, "MCP manager dispose failed");
		}
	}

	private async ensureConnectedClient(
		state: ManagedServerState,
	): Promise<McpServerClient> {
		await this.connectState(state);
		if (!state.client) {
			throw new Error(
				`MCP server "${state.registration.name}" does not have an initialized client.`,
			);
		}
		return state.client;
	}

	private async connectState(state: ManagedServerState): Promise<void> {
		if (state.registration.disabled) {
			throw new Error(
				`MCP server "${state.registration.name}" is disabled and cannot be connected.`,
			);
		}
		// A client whose connection is gone (a stdio server that exited) reports it, so the next
		// call reconnects instead of failing until the session restarts.
		if (
			state.status === "connected" &&
			state.client &&
			state.client.isConnected?.() !== false
		) {
			return;
		}
		// Finish cleanup of a client whose connection is gone before spawning a replacement.
		// handleProtocolFailure clears the connection flag but the child process may still be
		// alive (ignoring SIGTERM), and spawnProcess would overwrite processClose without
		// waiting for the earlier process.
		// If the old child does not close, disconnect() throws and no second child is spawned.
		if (state.client?.isConnected?.() === false) {
			await state.client.disconnect();
		}
		state.status = "connecting";
		state.updatedAt = nowMs();
		// Create a fresh client when reconnecting after a lost connection; reusing the stale
		// client would call connect() on an already-disconnected instance.
		let client: McpServerClient | undefined =
			state.client?.isConnected?.() === false ? undefined : state.client;
		try {
			client ??= await this.clientFactory(state.registration);
			// Ownership transfers before connect: a failed initialize must still
			// be reachable for cleanup, retry, and manager disposal.
			state.client = client;
			await client.connect();
			state.status = "connected";
			state.lastError = undefined;
			state.updatedAt = nowMs();
		} catch (error) {
			await client?.disconnect().catch(() => {});
			state.status = "disconnected";
			state.lastError = error instanceof Error ? error.message : String(error);
			state.updatedAt = nowMs();
			throw error;
		}
	}

	private async disconnectState(state: ManagedServerState): Promise<void> {
		if (!state.client) {
			state.status = "disconnected";
			state.updatedAt = nowMs();
			return;
		}

		try {
			await state.client.disconnect();
		} finally {
			state.status = "disconnected";
			state.updatedAt = nowMs();
		}
	}

	private requireServer(serverName: string): ManagedServerState {
		const state = this.servers.get(serverName);
		if (!state) {
			throw new Error(`Unknown MCP server: ${serverName}`);
		}
		return state;
	}

	private async runExclusive<T>(
		serverName: string,
		operation: () => Promise<T>,
	): Promise<T> {
		const previous = this.operationLocks.get(serverName) ?? Promise.resolve();
		let releaseCurrent: (() => void) | undefined;
		const current = new Promise<void>((resolve) => {
			releaseCurrent = resolve;
		});
		const queued = previous.catch(() => undefined).then(() => current);
		this.operationLocks.set(serverName, queued);

		await previous.catch(() => undefined);
		try {
			return await operation();
		} finally {
			releaseCurrent?.();
			const lock = this.operationLocks.get(serverName);
			if (lock === queued) {
				this.operationLocks.delete(serverName);
			}
		}
	}
}
