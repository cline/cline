import {
	buildConnectionUpdate,
	type ConnectionUpdate,
	getCurrentContextSize,
	type ProviderSettings,
	ProviderSettingsManager,
	setCompactionModeGlobally,
	setPlanActModeGlobally,
	setToolAutoApproveGlobally,
	toProviderConfig,
	type UserInstructionConfigService,
} from "@cline/core";
import { formatModeSwitchNotice } from "@cline/shared";
import type { CliMigrationNotice } from "../kanban-migration/notice";
import { logCliError } from "../logging/errors";
import { exportHistorySession } from "../session/history-export";
import { deleteSession } from "../session/session";
import {
	loadClineAccountSnapshot,
	loadIndividualSubscriptionPlans,
	onProviderChange,
	switchClineAccount,
} from "../tui/cline-account";
import type {
	InteractiveConfigItem,
	LoadInteractiveConfigDataOptions,
} from "../tui/interactive-config";
import {
	type InteractiveSlashCommand,
	listInteractiveSlashCommands,
	resolveClineWelcomeLine,
} from "../tui/interactive-welcome";
import { disableOpenTuiGraphicsProbe } from "../tui/opentui-env";
import type { QueuedPromptItem, TuiStartupTarget } from "../tui/types";
import { type ChatCommandState, chatCommandHost } from "../utils/chat-commands";
import { isClineProviderRemoved } from "../utils/cline-provider-stage";
import { applyCliCompactionMode } from "../utils/compaction-mode";
import {
	shouldZeroClineFreeModelCost,
	zeroCliAgentEventCost,
	zeroCliUsageCost,
} from "../utils/free-model-cost";
import {
	prepareTerminalForPostTuiOutput,
	writeErr,
	writeln,
} from "../utils/output";
import { createWorkspaceChatCommandHost } from "../utils/plugin-chat-commands";
import { readRepoStatus } from "../utils/repo-status";
import type { Config } from "../utils/types";
import {
	clearAbortInProgress,
	isAbortInProgress,
	setActiveRuntimeAbort,
	setActiveRuntimeCleanup,
} from "./active-runtime";
import { createInteractiveApprovalController } from "./interactive/approvals";
import { runInteractiveChatCommand } from "./interactive/chat-command-runner";
import {
	createCliCloudSessions,
	isCloudSessionsEnabled,
} from "./interactive/cloud-sessions";
import { createInteractiveConfigDataLoader } from "./interactive/config-data";
import {
	formatInteractiveExitSummary,
	type InteractiveExitSummary,
} from "./interactive/exit-summary";
import { createMistakeLimitDecisionResolver } from "./interactive/mistakes";
import {
	type AppliedModeChange,
	createInteractiveModeSwitchTool,
	createModeSwitchNoticeTracker,
	type PendingModeChange,
	sendTurnWithActModeContinuation,
} from "./interactive/mode";
import { assertInteractivePreflight } from "./interactive/preflight";
import { createInteractiveSessionRuntime } from "./interactive/session-runtime";
import { buildUserInputMessage } from "./prompt";
import { getUIEventEmitter } from "./session-events";

type ModelChangeReasoningConfig = {
	thinking?: boolean;
	reasoningEffort?: Config["reasoningEffort"];
};

export function assertHistorySessionIsDeletable(
	sessionId: string,
	activeSessionId: string,
): void {
	if (activeSessionId && sessionId === activeSessionId) {
		throw new Error(
			"Cannot delete the active session. Start or resume another session first.",
		);
	}
}

export function resolveReasoningForModelChange(
	config: ModelChangeReasoningConfig,
	existing: Pick<ProviderSettings, "reasoning">,
): ProviderSettings["reasoning"] {
	if (config.thinking === false) return { enabled: false };
	if (config.reasoningEffort) {
		return { enabled: true, effort: config.reasoningEffort };
	}
	if (config.thinking === true) return { enabled: true };
	return existing.reasoning;
}

/**
 * Builds the complete live-session connection update for a model/provider
 * change. The CLI config only carries a few connection fields; provider
 * settings hold the endpoint, headers, and provider-specific options, so both
 * are merged here just like the runtime does when it builds a fresh session.
 */
export function resolveModelChangeConnectionUpdate(
	config: Config,
	existing: ProviderSettings | undefined,
	reasoning: ProviderSettings["reasoning"],
): ConnectionUpdate {
	const apiKey = config.apiKey || existing?.apiKey;
	const baseUrl = config.baseUrl ?? existing?.baseUrl;
	const headers = config.headers ?? existing?.headers;
	const providerConfig = toProviderConfig({
		...(existing ?? {}),
		provider: config.providerId,
		model: config.modelId,
		...(apiKey ? { apiKey } : {}),
		...(baseUrl ? { baseUrl } : {}),
		...(headers ? { headers } : {}),
		...(reasoning ? { reasoning } : {}),
	});
	// `none` is the CLI's "thinking off" selector; the connection update
	// represents that as `thinking: false` with no effort.
	const reasoningEffort = reasoning?.effort ?? config.reasoningEffort;
	const thinkingOff = reasoningEffort === "none";
	return buildConnectionUpdate({
		providerId: config.providerId,
		modelId: config.modelId,
		...(apiKey ? { apiKey } : {}),
		...(baseUrl ? { baseUrl } : {}),
		...(headers ? { headers } : {}),
		providerConfig: {
			...providerConfig,
			...(config.providerConfig ?? {}),
		},
		thinking: thinkingOff
			? false
			: reasoning?.enabled === undefined
				? config.thinking
				: reasoning.enabled,
		...(thinkingOff || reasoningEffort === undefined
			? {}
			: { reasoningEffort }),
		thinkingBudgetTokens:
			reasoning?.budgetTokens ?? config.thinkingBudgetTokens,
	});
}

export async function applyInteractiveModelChange(input: {
	config: Config;
	providerSettingsManager: Pick<
		ProviderSettingsManager,
		"getProviderSettings" | "saveProviderSettings"
	>;
	sessionRuntime: Pick<
		ReturnType<typeof createInteractiveSessionRuntime>,
		"ensureReady" | "applyModelConnectionChange"
	>;
}): Promise<{ restartDeferred: boolean }> {
	const { config, providerSettingsManager, sessionRuntime } = input;
	await sessionRuntime.ensureReady();
	await onProviderChange({
		config,
		providerId: config.providerId,
	});
	const existing = providerSettingsManager.getProviderSettings(
		config.providerId,
	) ?? {
		provider: config.providerId,
	};
	const reasoning = resolveReasoningForModelChange(config, existing);
	providerSettingsManager.saveProviderSettings({
		...existing,
		model: config.modelId,
		...(reasoning === undefined ? {} : { reasoning }),
	});

	// Apply the connection to the live session first. When a turn is active
	// (including while a tool approval is pending), the runtime defers its
	// rebuild until the turn ends: stopping/detaching a running session cancels
	// pending capability requests and drops the approval UI. A same-ID restart
	// later still rebuilds provider-specific tools and plugins.
	return await sessionRuntime.applyModelConnectionChange(
		resolveModelChangeConnectionUpdate(config, existing, reasoning),
	);
}

export async function resumeInteractiveSession(
	sessionRuntime: Pick<
		ReturnType<typeof createInteractiveSessionRuntime>,
		"resumeSession" | "getAccumulatedUsage"
	>,
	sessionId: string,
) {
	const previousAgentResume = process.env.CLINE_HOOK_AGENT_RESUME;
	process.env.CLINE_HOOK_AGENT_RESUME = "1";
	let messages: Awaited<ReturnType<typeof sessionRuntime.resumeSession>>;
	try {
		messages = await sessionRuntime.resumeSession(sessionId);
	} catch (error) {
		if (previousAgentResume === undefined) {
			delete process.env.CLINE_HOOK_AGENT_RESUME;
		} else {
			process.env.CLINE_HOOK_AGENT_RESUME = previousAgentResume;
		}
		throw error;
	}
	const usage = await sessionRuntime.getAccumulatedUsage({
		inputTokens: 0,
		outputTokens: 0,
	});
	return {
		messages,
		totalCost: usage.totalCost,
		currentContextSize: getCurrentContextSize(messages),
	};
}

export async function runInteractive(
	config: Config,
	userInstructionService?: UserInstructionConfigService,
	resumeSessionId?: string,
	options?: {
		clineApiBaseUrl?: string;
		clineProviderSettings?: ProviderSettings;
		startupTarget?: TuiStartupTarget;
		initialPrompt?: string;
		initialNotice?: CliMigrationNotice;
		onInitialNoticeShown?: (notice: CliMigrationNotice) => void | Promise<void>;
	},
): Promise<void> {
	assertInteractivePreflight(config);

	const initialRepoStatus = await readRepoStatus(config.cwd);
	const workflowSlashCommands = listInteractiveSlashCommands(
		userInstructionService,
	);
	let interactiveChatCommandHost = chatCommandHost;
	let pluginHostPromise:
		| ReturnType<typeof createWorkspaceChatCommandHost>
		| undefined;
	const ensurePluginHost = () => {
		pluginHostPromise ??= sessionRuntime
			.getPluginCommandsApi()
			.then((commands) =>
				createWorkspaceChatCommandHost({
					cwd: config.cwd,
					workspaceRoot: config.workspaceRoot,
					logger: config.logger,
					commands,
					getSessionId: () => sessionRuntime.getActiveSessionId(),
				}),
			)
			.then((host) => {
				interactiveChatCommandHost = host.host;
				return host;
			})
			.catch((error) => {
				pluginHostPromise = undefined;
				throw error;
			});
		return pluginHostPromise;
	};
	const loadAdditionalSlashCommands = async (): Promise<
		InteractiveSlashCommand[]
	> => {
		const host = await ensurePluginHost();
		return (await host.listCommands()).map((command) => ({
			...command,
			description: command.description ?? "Plugin command",
			instructions: "",
		}));
	};
	// Session commands come from the active session's plugins, so a session
	// change can change the catalog.
	const activeSessionListeners = new Set<() => void>();
	const subscribeAdditionalSlashCommands = (listener: () => void) => {
		activeSessionListeners.add(listener);
		return () => {
			activeSessionListeners.delete(listener);
		};
	};

	const enableChatCommands = true;
	const {
		autoApproveAllRef,
		setInteractiveAutoApprove,
		requestToolApproval,
		resolveToolPolicy,
		tuiToolApprover,
		tuiAskQuestion,
	} = createInteractiveApprovalController(config);

	const pendingModeChange: PendingModeChange = {
		current: null,
		source: null,
	};
	const tuiModeChanged: {
		current: ((mode: "plan" | "act") => void) | null;
	} = { current: null };

	const switchToActModeTool = createInteractiveModeSwitchTool({
		config,
		pendingModeChange,
		tuiModeChanged,
	});

	config.extraTools = config.mode === "plan" ? [switchToActModeTool] : [];

	const uiEvents = getUIEventEmitter();
	const chatCommandState: ChatCommandState = {
		enableTools: config.enableTools,
		autoApproveTools: autoApproveAllRef.current,
		cwd: config.cwd,
		workspaceRoot: config.workspaceRoot?.trim() || config.cwd,
	};
	const resolveMistakeLimitDecision = createMistakeLimitDecisionResolver({
		autoApproveAllRef,
		askQuestionRef: tuiAskQuestion,
	});
	const providerSettingsManager = new ProviderSettingsManager();
	let zeroCurrentTurnCost = false;

	const sessionRuntime = createInteractiveSessionRuntime({
		config,
		providerSettingsManager,
		userInstructionService,
		resumeSessionId,
		chatCommandState,
		requestToolApproval,
		resolveToolPolicy,
		askQuestionRef: tuiAskQuestion,
		resolveMistakeLimitDecision,
		switchToActModeTool,
		onAgentEvent: (event) => {
			uiEvents.emit("agent", zeroCliAgentEventCost(event, zeroCurrentTurnCost));
		},
		onTeamEvent: (event) => {
			uiEvents.emit("team", event);
		},
		onPendingPrompts: (event) => {
			uiEvents.emit("pending-prompts", event);
		},
		onPendingPromptSubmitted: (event) => {
			uiEvents.emit("pending-prompt-submitted", event);
		},
		onActiveSessionChange: () => {
			for (const listener of activeSessionListeners) listener();
		},
	});
	const configDataLoader = createInteractiveConfigDataLoader({
		config,
		userInstructionService,
		loadCoreSettings: sessionRuntime.listCoreSettings,
		toggleCoreSettings: sessionRuntime.toggleCoreSettings,
	});
	let modelChangeRestartFlush: Promise<void> | undefined;
	const flushPendingModelRestart = (): void => {
		if (modelChangeRestartFlush) return;
		modelChangeRestartFlush = sessionRuntime
			.flushPendingModelRestart()
			.then(() => undefined)
			.catch((error) => {
				logCliError(config.logger, "Deferred model change restart failed", {
					error,
				});
				writeErr(error instanceof Error ? error.message : String(error));
			})
			.finally(() => {
				modelChangeRestartFlush = undefined;
			});
	};
	let modeChangePromise: Promise<void> | undefined;
	let modeChangeTarget: "plan" | "act" | undefined;
	const modeSwitchNotice = createModeSwitchNoticeTracker();

	const isInteractiveMode = (mode: unknown): mode is "plan" | "act" =>
		mode === "plan" || mode === "act";

	const applyModeChange = (mode: "plan" | "act"): Promise<void> => {
		if (modeChangePromise && modeChangeTarget === mode) {
			return modeChangePromise;
		}
		let next: Promise<void>;
		next = (async () => {
			if (modeChangePromise) {
				await modeChangePromise;
			}
			// A retired Cline provider has no session; the mode applies once the
			// user picks another provider.
			if (!isClineProviderRemoved(config.providerId)) {
				await sessionRuntime.ensureReady();
			}
			const from = config.mode;
			await sessionRuntime.applyMode(mode);
			if (isInteractiveMode(from)) {
				modeSwitchNotice.record(from, mode);
			}
		})().finally(() => {
			if (modeChangePromise === next) {
				modeChangePromise = undefined;
				modeChangeTarget = undefined;
			}
		});
		modeChangePromise = next;
		modeChangeTarget = mode;
		return next;
	};

	const waitForSubmittedMode = async (mode: unknown): Promise<void> => {
		if (!isInteractiveMode(mode)) return;
		if (modeChangePromise) {
			await modeChangePromise;
		}
		if (config.mode !== mode) {
			await applyModeChange(mode);
		}
	};

	let isRunning = false;
	setActiveRuntimeAbort(sessionRuntime.abortAll);

	let cleanupPromise: Promise<InteractiveExitSummary | undefined> | undefined;

	const handleSigint = () => {
		if (isRunning) {
			if (sessionRuntime.abortAll()) {
				return;
			}
			void cleanupRuntime().finally(() => {
				process.exitCode = 0;
				tuiApp?.destroy();
			});
			return;
		}
		tuiApp?.destroy();
	};
	const handleSigterm = () => {
		if (isRunning) {
			sessionRuntime.abortAll();
			return;
		}
		tuiApp?.destroy();
	};
	const cleanupRuntime = async (): Promise<
		InteractiveExitSummary | undefined
	> => {
		if (cleanupPromise) {
			return await cleanupPromise;
		}
		cleanupPromise = (async () => {
			process.off("SIGINT", handleSigint);
			process.off("SIGTERM", handleSigterm);
			let exitSummary: InteractiveExitSummary | undefined;
			try {
				exitSummary = await sessionRuntime.cleanup();
			} finally {
				setActiveRuntimeAbort(undefined);
				setActiveRuntimeCleanup(undefined);
			}
			return exitSummary;
		})();
		return await cleanupPromise;
	};
	let sessionPolicyRefresh: Promise<void> | undefined;
	let pendingSessionPolicyRefresh = false;
	const refreshInteractiveSessionPolicies = async (): Promise<void> => {
		if (sessionRuntime.isShutdownRequested()) {
			return;
		}
		if (isRunning) {
			pendingSessionPolicyRefresh = true;
			return;
		}
		if (sessionPolicyRefresh) {
			return await sessionPolicyRefresh;
		}
		pendingSessionPolicyRefresh = false;
		sessionPolicyRefresh = (async () => {
			await sessionRuntime.ensureReady();
			if (isRunning || sessionRuntime.isShutdownRequested()) {
				pendingSessionPolicyRefresh = isRunning;
				return;
			}
			await sessionRuntime.restartWithCurrentMessages();
		})()
			.catch((error) => {
				logCliError(config.logger, "Interactive policy refresh failed", {
					error,
				});
				writeErr(error instanceof Error ? error.message : String(error));
			})
			.finally(() => {
				sessionPolicyRefresh = undefined;
			});
		return await sessionPolicyRefresh;
	};
	const refreshInteractiveSessionPoliciesIfPending = (): void => {
		if (pendingSessionPolicyRefresh) {
			void refreshInteractiveSessionPolicies();
		}
	};

	const shouldRefreshInteractiveSessionForConfigItem = (
		item: InteractiveConfigItem,
	): boolean =>
		item.kind === "tool" ||
		item.kind === "plugin" ||
		item.kind === "skill" ||
		item.kind === "mcp";

	const onToggleConfigItem = async (
		item: InteractiveConfigItem,
		options: LoadInteractiveConfigDataOptions = {},
	): Promise<
		Awaited<ReturnType<typeof configDataLoader.onToggleConfigItem>>
	> => {
		const data = await configDataLoader.onToggleConfigItem(item, options);
		if (data && shouldRefreshInteractiveSessionForConfigItem(item)) {
			await refreshInteractiveSessionPolicies();
		}
		return data;
	};
	const onDeleteConfigItem = async (
		item: InteractiveConfigItem,
		options: LoadInteractiveConfigDataOptions = {},
	): Promise<
		Awaited<ReturnType<typeof configDataLoader.onDeleteConfigItem>>
	> => {
		const data = await configDataLoader.onDeleteConfigItem(item, options);
		if (data && shouldRefreshInteractiveSessionForConfigItem(item)) {
			await refreshInteractiveSessionPolicies();
		}
		return data;
	};
	const toQueuedPromptItem = (prompt: {
		id: string;
		prompt: string;
		delivery: "queue" | "steer";
		attachmentCount: number;
	}): QueuedPromptItem => ({
		id: prompt.id,
		prompt: prompt.prompt,
		steer: prompt.delivery === "steer",
		attachmentCount: prompt.attachmentCount,
	});

	process.on("SIGINT", handleSigint);
	process.on("SIGTERM", handleSigterm);

	disableOpenTuiGraphicsProbe();
	const { renderOpenTui } = await import("../tui/index");

	// eslint-disable-next-line prefer-const
	let tuiApp: Awaited<ReturnType<typeof renderOpenTui>> | undefined;
	setActiveRuntimeCleanup(() => {
		tuiApp?.destroy();
	});
	let startupErrorReported = false;
	let updateCliAfterExit = false;
	const loadDeferredInitialMessages = resumeSessionId?.trim()
		? async () => {
				try {
					await sessionRuntime.ensureReady();
					const { messages } = await sessionRuntime.readCurrentMessages();
					const usage = await sessionRuntime.getAccumulatedUsage({
						inputTokens: 0,
						outputTokens: 0,
					});
					return {
						messages,
						totalCost: usage.totalCost,
						currentContextSize: getCurrentContextSize(messages),
					};
				} catch (error) {
					startupErrorReported = true;
					logCliError(config.logger, "Interactive startup failed", { error });
					throw error;
				}
			}
		: undefined;

	const cloudSessions = isCloudSessionsEnabled()
		? createCliCloudSessions(config.workspaceRoot?.trim() || config.cwd)
		: undefined;

	tuiApp = await renderOpenTui({
		config,
		cloudSessions: cloudSessions?.client,
		startupTarget: options?.startupTarget,
		initialPrompt: options?.initialPrompt,
		initialNotice: options?.initialNotice,
		onInitialNoticeShown: options?.onInitialNoticeShown,
		loadDeferredInitialMessages,
		initialRepoStatus,
		workflowSlashCommands,
		loadAdditionalSlashCommands,
		subscribeAdditionalSlashCommands,
		loadWelcomeLine: async () =>
			await resolveClineWelcomeLine({
				config,
				clineApiBaseUrl: options?.clineApiBaseUrl,
				clineProviderSettings: options?.clineProviderSettings,
			}),
		loadClineAccount: async () =>
			await loadClineAccountSnapshot({
				config,
				clineApiBaseUrl: options?.clineApiBaseUrl,
			}),
		loadIndividualSubscriptionPlans: async () =>
			await loadIndividualSubscriptionPlans({
				config,
				clineApiBaseUrl: options?.clineApiBaseUrl,
				clineProviderSettings: options?.clineProviderSettings,
			}),
		switchClineAccount: async (organizationId) =>
			await switchClineAccount({
				config,
				organizationId,
				clineApiBaseUrl: options?.clineApiBaseUrl,
			}),
		loadConfigData: configDataLoader.loadConfigData,
		onToggleConfigItem,
		onDeleteConfigItem,
		subscribeToEvents: ({
			onAgentEvent: onAgent,
			onTeamEvent: onTeam,
			onPendingPrompts,
			onPendingPromptSubmitted,
		}) => {
			uiEvents.on("agent", onAgent);
			uiEvents.on("team", onTeam);
			uiEvents.on("pending-prompts", onPendingPrompts);
			uiEvents.on("pending-prompt-submitted", onPendingPromptSubmitted);
			return () => {
				uiEvents.off("agent", onAgent);
				uiEvents.off("team", onTeam);
				uiEvents.off("pending-prompts", onPendingPrompts);
				uiEvents.off("pending-prompt-submitted", onPendingPromptSubmitted);
			};
		},
		onSubmit: async (input, mode, delivery, attachments, onCommandOutput) => {
			let commandOutput: string | undefined;
			let zeroTurnCost = false;
			try {
				await sessionRuntime.ensureReady();
				await waitForSubmittedMode(mode);
				sessionRuntime.resetAbortRequest();
				if (!delivery) {
					isRunning = true;
				}

				if (input.trimStart().startsWith("/")) await ensurePluginHost();
				const chatCommandResult = await runInteractiveChatCommand({
					prompt: input,
					enabled: enableChatCommands,
					config,
					host: interactiveChatCommandHost,
					chatCommandState,
					autoApproveAllRef,
					setInteractiveAutoApprove,
					sessionRuntime,
					stop: () => tuiApp?.destroy(),
					onCommandOutput,
				});
				if (chatCommandResult.handled) {
					return chatCommandResult.turnResult;
				}

				input = chatCommandResult.input;
				commandOutput = chatCommandResult.commandOutput;
				zeroTurnCost = await shouldZeroClineFreeModelCost(config);
				zeroCurrentTurnCost = zeroTurnCost;
				const {
					prompt: userInput,
					userImages,
					userFiles,
				} = await buildUserInputMessage(input, userInstructionService, {
					mode,
				});
				const mergedUserImages = [
					...(attachments?.userImages ?? []),
					...userImages,
				];
				// Mark a preceding user-initiated mode switch on this message so
				// the model sees exactly when the rules changed, instead of only
				// inferring it from the user_input mode attribute flipping.
				const switchNotice = modeSwitchNotice.consume();
				const noticedUserInput = switchNotice
					? `${formatModeSwitchNotice(switchNotice.from, switchNotice.to)}\n${userInput}`
					: userInput;

				const applyPendingModeChange = async (): Promise<
					AppliedModeChange | undefined
				> => {
					if (!pendingModeChange.current) return undefined;
					const applied: AppliedModeChange = {
						mode: pendingModeChange.current,
						source: pendingModeChange.source ?? "ui",
					};
					pendingModeChange.current = null;
					pendingModeChange.source = null;
					const from = config.mode;
					await sessionRuntime.applyMode(applied.mode);
					tuiModeChanged.current?.(applied.mode);
					// The switch_to_act_mode path announces itself through the
					// continuation prompt; only UI toggles need a notice.
					if (applied.source === "ui" && isInteractiveMode(from)) {
						modeSwitchNotice.record(from, applied.mode);
					}
					return applied;
				};

				const result = await sendTurnWithActModeContinuation({
					sendInitialTurn: () =>
						sessionRuntime.sendCurrentTurn({
							prompt: noticedUserInput,
							mode,
							userImages:
								mergedUserImages.length > 0 ? mergedUserImages : undefined,
							userFiles: userFiles.length > 0 ? userFiles : undefined,
							delivery,
						}),
					sendContinuationTurn: (prompt) =>
						sessionRuntime.sendCurrentTurn({ prompt, mode: "act" }),
					applyPendingModeChange,
				});

				if (!result) {
					return {
						usage: { inputTokens: 0, outputTokens: 0 },
						iterations: 0,
						finishReason: "queued",
						queued: delivery === "queue" || delivery === "steer",
						commandOutput,
					};
				}
				if (result.finishReason !== "completed") {
					if (result.finishReason === "aborted" || isAbortInProgress()) {
						const usage = zeroCliUsageCost(
							await sessionRuntime.getAccumulatedUsage(result.usage),
							zeroTurnCost,
						);
						return {
							usage,
							currentContextSize: getCurrentContextSize(result.messages),
							iterations: result.iterations,
							finishReason: "aborted",
							commandOutput,
						};
					}
					const errorText = result.text.trim();
					throw new Error(
						errorText || `Turn finished with ${result.finishReason}`,
					);
				}
				const usage = zeroCliUsageCost(
					await sessionRuntime.getAccumulatedUsage(result.usage),
					zeroTurnCost,
				);
				return {
					usage,
					currentContextSize: getCurrentContextSize(result.messages),
					iterations: result.iterations,
					finishReason: result.finishReason,
					commandOutput,
				};
			} catch (error) {
				if (isAbortInProgress()) {
					return {
						usage: { inputTokens: 0, outputTokens: 0 },
						iterations: 0,
						finishReason: "aborted",
						commandOutput,
					};
				}
				logCliError(config.logger, "Interactive turn failed", {
					error,
					sessionId: sessionRuntime.getActiveSessionId() || undefined,
					delivery,
				});
				throw error;
			} finally {
				zeroCurrentTurnCost = false;
				if (!delivery) {
					isRunning = false;
					clearAbortInProgress();
					refreshInteractiveSessionPoliciesIfPending();
					flushPendingModelRestart();
				}
			}
		},
		onUpdatePendingPrompt: async (update) => {
			await sessionRuntime.ensureReady();
			const result = await sessionRuntime.updatePendingPrompt(update);
			return {
				sessionId: result.sessionId,
				prompts: result.prompts.map(toQueuedPromptItem),
				prompt: result.prompt ? toQueuedPromptItem(result.prompt) : undefined,
				updated: result.updated,
				removed: result.removed,
			};
		},
		onAbort: () => {
			return sessionRuntime.abortAll();
		},
		onExit: () => {
			tuiApp?.destroy();
		},
		onHubUpdateRestart: () => {
			updateCliAfterExit = true;
			tuiApp?.destroy();
		},
		onRunningChange: (running) => {
			isRunning = running;
			if (!running) {
				sessionRuntime.resetAbortRequest();
				refreshInteractiveSessionPoliciesIfPending();
				flushPendingModelRestart();
			}
		},
		onTurnErrorReported: () => {},
		onAutoApproveChange: (enabled) => {
			setInteractiveAutoApprove(enabled);
			setToolAutoApproveGlobally(enabled);
			void refreshInteractiveSessionPolicies();
		},
		onCompactionModeChange: async (mode) => {
			await sessionRuntime.ensureReady();
			applyCliCompactionMode(config, mode);
			setCompactionModeGlobally(mode);
			await sessionRuntime.restartWithCurrentMessages();
		},
		onModeChange: async (mode) => {
			if (!isInteractiveMode(mode)) return;
			// Persist the user's choice immediately, even when the switch is
			// deferred until the current turn aborts, so it survives restarts.
			setPlanActModeGlobally(mode);
			if (isRunning) {
				pendingModeChange.current = mode;
				pendingModeChange.source = "ui";
				sessionRuntime.abortAll();
				return;
			}
			await applyModeChange(mode);
		},
		onNewSession: async () => {
			await sessionRuntime.resetForNewSession();
		},
		onModelChange: async () => {
			const result = await applyInteractiveModelChange({
				config,
				providerSettingsManager,
				sessionRuntime,
			});
			if (result.restartDeferred) {
				uiEvents.emit("agent", {
					type: "notice",
					noticeType: "status",
					displayRole: "status",
					message:
						"Model changed. The current task and its pending approval stay active; the full model configuration will refresh after this turn.",
				});
			}
		},
		onSessionRestart: async () => {
			await sessionRuntime.ensureReady();
			await sessionRuntime.restartEmpty();
		},
		onAccountChange: async () => {
			await sessionRuntime.ensureReady();
			await loadClineAccountSnapshot({
				config,
				clineApiBaseUrl: options?.clineApiBaseUrl,
			}).catch((error) => {
				logCliError(
					config.logger,
					"Cline account refresh after account change failed",
					{ error },
				);
			});
			await sessionRuntime.restartWithCurrentMessages();
		},
		// resumeSession initializes the manager and starts the selected session
		// directly. Ensuring a session first would mint an empty history entry
		// when the TUI was launched through `cline history`.
		onResumeSession: async (sessionId: string) =>
			await resumeInteractiveSession(sessionRuntime, sessionId),
		onExportHistorySession: async (sessionId, format) =>
			await exportHistorySession({
				sessionId,
				format,
				outputDirectory: config.cwd,
			}),
		onDeleteHistorySession: async (sessionId) => {
			assertHistorySessionIsDeletable(
				sessionId,
				sessionRuntime.getActiveSessionId(),
			);
			return (await deleteSession(sessionId)).deleted;
		},
		onCompact: async () => {
			await sessionRuntime.ensureReady();
			return await sessionRuntime.compactCurrentSession();
		},
		onFork: async () => {
			await sessionRuntime.ensureReady();
			return await sessionRuntime.forkCurrentSession();
		},
		getCheckpointData: async () => {
			await sessionRuntime.ensureReady();
			return await sessionRuntime.getCheckpointData();
		},
		onRestoreCheckpoint: async (runCount, restoreWorkspace) => {
			await sessionRuntime.ensureReady();
			return await sessionRuntime.restoreCheckpoint(runCount, restoreWorkspace);
		},
		setToolApprover: (fn) => {
			tuiToolApprover.current = fn;
		},
		setAskQuestion: (fn) => {
			tuiAskQuestion.current = fn;
		},
		setModeChangeNotifier: (fn) => {
			tuiModeChanged.current = fn;
		},
	});

	if (
		!loadDeferredInitialMessages &&
		options?.startupTarget !== "history" &&
		// A blocked Cline provider waits for a provider change; the notice explains.
		!isClineProviderRemoved(config.providerId)
	) {
		setTimeout(() => {
			void sessionRuntime.ensureReady().catch((error) => {
				if (sessionRuntime.isShutdownRequested() || startupErrorReported) {
					return;
				}
				startupErrorReported = true;
				logCliError(config.logger, "Interactive startup failed", { error });
				writeErr(error instanceof Error ? error.message : String(error));
				tuiApp?.destroy();
			});
		}, 0);
	}

	let exitSummary: InteractiveExitSummary | undefined;
	try {
		await tuiApp.waitUntilExit();
	} finally {
		await cloudSessions?.dispose().catch(() => {});
		exitSummary = await cleanupRuntime();
	}
	if (exitSummary) {
		prepareTerminalForPostTuiOutput();
		writeln(formatInteractiveExitSummary(exitSummary));
	}
	if (updateCliAfterExit) {
		if (!exitSummary) {
			prepareTerminalForPostTuiOutput();
		}
		writeln(
			"The shared Cline Hub was updated by another Cline installation. Updating this CLI…",
		);
		const { checkForUpdates } = await import("../commands/update");
		const exitCode = await checkForUpdates({ includeKanban: false });
		writeln(
			exitCode === 0
				? "Start cline again to reconnect to the updated Hub."
				: "Update did not complete. Run 'cline update' manually, then start cline again.",
		);
	}
}
