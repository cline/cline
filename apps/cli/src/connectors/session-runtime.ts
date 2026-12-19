import type { ChatStartSessionRequest, RuntimeLoggerConfig } from "@cline/core";
import {
	CoreSessionService,
	HubSessionClient,
	Llms,
	ProviderSettingsManager,
	SqliteSessionStore,
} from "@cline/core";
import { CLINE_DEFAULT_MODEL_ID } from "@cline/shared";
import type { Thread } from "chat";
import {
	ensureOAuthProviderApiKey,
	getPersistedProviderApiKey,
	isOAuthProvider,
	normalizeProviderId,
} from "../commands/auth";
import type { CliLoggerAdapter } from "../logging/adapter";
import { resolveSystemPrompt } from "../runtime/prompt";
import { assertClineProviderAvailable } from "../utils/cline-provider-stage";
import { resolveCliSessionMetadata } from "../utils/enterprise";
import { resolveWorkspaceRoot } from "../utils/helpers";
import {
	parseLocalRowMetadata,
	parseRowMetadata,
	readSessionMessageCount,
	readSessionReplyText,
} from "./common";
import { dispatchConnectorHook } from "./hooks";
import {
	type ConnectorThreadState,
	loadThreadState,
	persistMergedThreadState,
} from "./thread-bindings";
import type { ConnectIo } from "./types";

async function resolveProviderApiKeyFromEnv(
	provider: string,
): Promise<string | undefined> {
	const envKeys =
		(await Llms.getProviderCollection(provider))?.provider?.env ?? [];
	for (const envKey of envKeys) {
		const value = process.env[envKey]?.trim();
		if (value) {
			return value;
		}
	}
	return undefined;
}

export async function buildConnectorStartRequest(input: {
	options: {
		cwd: string;
		model?: string;
		provider?: string;
		apiKey?: string;
		systemPrompt?: string;
		mode: "act" | "plan";
		enableTools: boolean;
	};
	io: ConnectIo;
	loggerConfig: RuntimeLoggerConfig;
	systemRules: string;
	defaultModel?: string;
}): Promise<ChatStartSessionRequest> {
	const providerSettingsManager = new ProviderSettingsManager();
	const lastUsedProviderSettings =
		providerSettingsManager.getLastUsedProviderSettings({
			isClinePassEnabled: true,
		});
	const provider = normalizeProviderId(
		input.options.provider?.trim() ||
			lastUsedProviderSettings?.provider ||
			"cline",
	);
	assertClineProviderAvailable(provider);
	let selectedProviderSettings =
		providerSettingsManager.getProviderSettings(provider);
	const persistedApiKey = getPersistedProviderApiKey(
		provider,
		selectedProviderSettings,
	);
	let apiKey =
		input.options.apiKey?.trim() ||
		persistedApiKey ||
		(await resolveProviderApiKeyFromEnv(provider)) ||
		"";

	if (!apiKey && isOAuthProvider(provider)) {
		const oauthResult = await ensureOAuthProviderApiKey({
			providerId: provider,
			currentApiKey: apiKey,
			existingSettings: selectedProviderSettings,
			providerSettingsManager,
			io: input.io,
		});
		selectedProviderSettings = oauthResult.selectedProviderSettings;
		apiKey = oauthResult.apiKey ?? "";
	}

	const cwd = input.options.cwd;
	const systemPrompt = await resolveSystemPrompt({
		cwd,
		explicitSystemPrompt: input.options.systemPrompt,
		providerId: provider,
		rules: input.systemRules,
	});
	// Providers without a bundled catalog (e.g. a local Ollama server that has
	// not been queried yet) expose a "default" placeholder instead of a model.
	const providerDefaultModel = (await Llms.getProviderCollection(provider))
		?.provider?.defaultModelId;
	const usableProviderDefault =
		providerDefaultModel && providerDefaultModel !== "default"
			? providerDefaultModel
			: undefined;

	return {
		workspaceRoot: resolveWorkspaceRoot(cwd),
		cwd,
		provider,
		model:
			input.options.model?.trim() ||
			selectedProviderSettings?.model ||
			input.defaultModel ||
			usableProviderDefault ||
			CLINE_DEFAULT_MODEL_ID,
		mode: input.options.mode,
		apiKey,
		systemPrompt,
		logger: input.loggerConfig,
		enableTools: input.options.enableTools,
		autoApproveTools: false,
	};
}

export function buildThreadStartRequest<TState extends ConnectorThreadState>(
	base: ChatStartSessionRequest,
	state: TState,
): ChatStartSessionRequest {
	const enableTools = state.enableTools ?? base.enableTools;
	return {
		...base,
		enableTools,
		enableSpawn: enableTools,
		enableTeams: enableTools,
		autoApproveTools: state.autoApproveTools ?? base.autoApproveTools,
		cwd: state.cwd || base.cwd,
		workspaceRoot: state.workspaceRoot || base.workspaceRoot,
		systemPrompt: state.systemPrompt || base.systemPrompt,
	};
}

/** Terminal hub statuses are not reusable for a new connector turn. */
const TERMINAL_HUB_SESSION_STATUSES = new Set([
	"completed",
	"failed",
	"aborted",
	"cancelled",
]);

export function isReusableConnectorSession(
	session: { sessionId?: string; status?: string } | undefined | null,
): boolean {
	if (!session?.sessionId?.trim()) {
		return false;
	}
	const status = session.status?.trim().toLowerCase();
	if (!status) {
		// Older hubs omit status; treat presence as reusable and let send-time
		// session_not_found recovery handle true zombies.
		return true;
	}
	return !TERMINAL_HUB_SESSION_STATUSES.has(status);
}

export async function getOrCreateSessionId<
	TState extends ConnectorThreadState,
>(input: {
	thread: Thread<TState>;
	client: HubSessionClient;
	startRequest: ChatStartSessionRequest;
	logger: CliLoggerAdapter;
	clientId: string;
	transport: string;
	bindingsPath: string;
	errorLabel: string;
	hookCommand?: string;
	hookBotUserName?: string;
	sessionMetadata: Record<string, unknown>;
	reusedLogMessage: string;
	startedLogMessage?: string;
}): Promise<string> {
	const threadState = await loadThreadState(
		input.thread,
		input.bindingsPath,
		input.startRequest,
	);
	const existing = threadState.sessionId?.trim();
	if (existing) {
		const existingSession = await input.client.getSession(existing);
		if (isReusableConnectorSession(existingSession)) {
			await persistMergedThreadState(
				input.thread,
				input.bindingsPath,
				{
					...threadState,
					sessionId: existing,
				},
				input.errorLabel,
			);
			input.logger.core.log(input.reusedLogMessage, {
				transport: input.transport,
				threadId: input.thread.id,
				sessionId: existing,
			});
			await dispatchConnectorHook(
				input.hookCommand,
				{
					adapter: input.transport,
					botUserName: input.hookBotUserName,
					event: "session.reused",
					payload: {
						threadId: input.thread.id,
						channelId: input.thread.channelId,
						sessionId: existing,
					},
					ts: new Date().toISOString(),
				},
				input.logger,
			);
			return existing;
		}
		await persistMergedThreadState(
			input.thread,
			input.bindingsPath,
			{
				...threadState,
				sessionId: undefined,
			},
			input.errorLabel,
		);
		input.logger.core.log(
			existingSession
				? "Connector thread session is terminal; starting a new session"
				: "Connector thread session missing; starting a new session",
			{
				severity: "warn",
				transport: input.transport,
				threadId: input.thread.id,
				sessionId: existing,
				...(existingSession?.status ? { status: existingSession.status } : {}),
			},
		);
	}

	const started = await input.client.startRuntimeSession(input.startRequest);
	const sessionId = started.sessionId.trim();
	if (!sessionId) {
		throw new Error("runtime start returned an empty session id");
	}
	const remoteConfigMetadata = await resolveCliSessionMetadata(sessionId).catch(
		() => undefined,
	);

	await input.client
		.updateSession({
			sessionId,
			metadata: {
				transport: input.transport,
				...input.sessionMetadata,
				...(remoteConfigMetadata ?? {}),
				...(threadState.participantKey
					? { participantKey: threadState.participantKey }
					: {}),
				...(threadState.participantLabel
					? { participantLabel: threadState.participantLabel }
					: {}),
				isDM: input.thread.isDM,
				rpcClientId: input.clientId,
				connectorPid: process.pid,
			},
		})
		.catch(() => undefined);

	await persistMergedThreadState(
		input.thread,
		input.bindingsPath,
		{
			...threadState,
			sessionId,
		},
		input.errorLabel,
	);

	if (input.startedLogMessage) {
		input.logger.core.log(input.startedLogMessage, {
			transport: input.transport,
			threadId: input.thread.id,
			channelId: input.thread.channelId,
			isDM: input.thread.isDM,
			sessionId,
		});
	}

	await dispatchConnectorHook(
		input.hookCommand,
		{
			adapter: input.transport,
			botUserName: input.hookBotUserName,
			event: "session.started",
			payload: {
				threadId: input.thread.id,
				channelId: input.thread.channelId,
				isDM: input.thread.isDM,
				sessionId,
			},
			ts: new Date().toISOString(),
		},
		input.logger,
	);

	return sessionId;
}

/**
 * Drops a thread's session mapping without touching the runtime session, but
 * only when it still points at the session the caller observed as stale.
 *
 * Used when the hub reports the mapped session no longer exists: the thread
 * binding may have been recovered concurrently, so a newer session id must
 * never be cleared by an older failure.
 */
export async function forgetThreadSession<
	TState extends ConnectorThreadState,
>(input: {
	thread: Thread<TState>;
	bindingsPath: string;
	baseStartRequest: ChatStartSessionRequest;
	errorLabel: string;
	expectedSessionId: string;
}): Promise<boolean> {
	const threadState = await loadThreadState(
		input.thread,
		input.bindingsPath,
		input.baseStartRequest,
	);
	if (threadState.sessionId?.trim() !== input.expectedSessionId.trim()) {
		return false;
	}
	await persistMergedThreadState(
		input.thread,
		input.bindingsPath,
		{
			...threadState,
			sessionId: undefined,
		},
		input.errorLabel,
	);
	return true;
}

export async function clearSession<TState extends ConnectorThreadState>(input: {
	thread: Thread<TState>;
	client: HubSessionClient;
	bindingsPath: string;
	baseStartRequest: ChatStartSessionRequest;
	errorLabel: string;
}): Promise<void> {
	const threadState = await loadThreadState(
		input.thread,
		input.bindingsPath,
		input.baseStartRequest,
	);
	const sessionId = threadState.sessionId?.trim();
	if (sessionId) {
		try {
			await input.client.stopRuntimeSession(sessionId);
		} catch {}
		try {
			await input.client.deleteSession(sessionId, true);
		} catch {}
	}
	await persistMergedThreadState(
		input.thread,
		input.bindingsPath,
		{
			...threadState,
			sessionId: undefined,
		},
		input.errorLabel,
	);
}

export async function stopConnectorSessions(input: {
	rpcAddress: string;
	localMatcher: (metadata: Record<string, unknown> | undefined) => boolean;
	rpcMatcher: (metadata: Record<string, unknown> | undefined) => boolean;
}): Promise<number> {
	const client = new HubSessionClient({ address: input.rpcAddress });
	try {
		const rows = await client.listSessions({ limit: 5000 });
		const filtered = rows.filter((row) => {
			const { metadata, parentSessionId } = parseRowMetadata(row);
			return !parentSessionId && input.rpcMatcher(metadata);
		});
		await Promise.allSettled(
			filtered.map(async (row) => {
				try {
					await client.stopRuntimeSession(row.sessionId);
				} catch {}
				try {
					await client.deleteSession(row.sessionId, true);
				} catch {}
			}),
		);
		return filtered.length;
	} catch {
		// Fall back to local storage when the RPC server is unavailable.
	} finally {
		client.close();
	}

	const store = new SqliteSessionStore();
	const service = new CoreSessionService(store);
	try {
		const rows = await service.listSessions(5000);
		const filtered = rows.filter((row) => {
			if (row.parentSessionId?.trim()) {
				return false;
			}
			return input.localMatcher(parseLocalRowMetadata(row));
		});
		await Promise.allSettled(
			filtered.map(async (row) => {
				await service.deleteSession(row.sessionId);
			}),
		);
		return filtered.length;
	} finally {
		// The local fallback opens SQLite (WAL + shm files). Leaving the handle
		// open keeps the data dir locked for the life of the process, which on
		// Windows makes the directory undeletable (EPERM) and leaks a handle in
		// long-lived callers.
		store.close();
	}
}

export { readSessionMessageCount, readSessionReplyText };
