import { getProviderAuthStorageId } from "@cline/core"
import { createSessionId } from "@cline/shared"
import { CLINE_ACCOUNT_AUTH_ERROR_MESSAGE } from "@shared/ClineAccount"
import type { ClineMessage } from "@shared/ExtensionMessage"
import type { HistoryItem } from "@shared/HistoryItem"
import type { Settings } from "@shared/storage/state-keys"
import type { Mode } from "@shared/storage/types"
import type { StateManager } from "@/core/storage/StateManager"
import { Logger } from "@/shared/services/Logger"
import { isDirectory } from "@/utils/fs"
import { ClineProviderRemovedError, isClineProviderRemoved, taskErrorText } from "./cline-provider-gate"
import { PROVIDER_FAILURE_ERROR_TYPE, PROVIDER_FAILURE_PHASE, type ProviderFailureTelemetry } from "./provider-failure-telemetry"
import type { SdkMessageCoordinator } from "./sdk-message-coordinator"
import type { SdkSessionConfigBuilder } from "./sdk-session-config-builder"
import type { SdkSessionLifecycle } from "./sdk-session-lifecycle"
import { historyItemToSessionMetadata, type SdkTaskHistory } from "./sdk-task-history"
import type { SdkSessionHost } from "./session-host"
import { createTaskProxy, type TaskProxy } from "./task-proxy"
import type { VscodeSessionHost } from "./vscode-session-host"

type StartInput = Parameters<VscodeSessionHost["start"]>[0]
type InitialMessages = StartInput["initialMessages"]
type SessionConfig = Awaited<ReturnType<SdkSessionConfigBuilder["build"]>>

function usesClineAccountAuth(providerId: string): boolean {
	return getProviderAuthStorageId(providerId) === "cline"
}

export interface SdkTaskStartCoordinatorOptions {
	stateManager: StateManager
	sessions: SdkSessionLifecycle
	messages: SdkMessageCoordinator
	taskHistory: SdkTaskHistory
	sessionConfigBuilder: SdkSessionConfigBuilder
	buildStartSessionInput: (
		config: SessionConfig,
		input: {
			prompt?: string
			images?: string[]
			files?: string[]
			historyItem?: HistoryItem
			taskSettings?: Partial<Settings>
			cwd: string
			mode: Mode
		},
	) => StartInput
	createHistoryItemFromSession: (sessionId: string, prompt: string, modelId?: string, cwd?: string) => HistoryItem
	clearTask: () => Promise<void>
	setTask: (task: TaskProxy | undefined) => void
	onAskResponse: (text?: string, images?: string[], files?: string[]) => Promise<void>
	onCancelTask: () => Promise<void>
	getWorkspaceRoot: () => Promise<string>
	createTempSessionHost: () => Promise<SdkSessionHost>
	loadInitialMessages: (reader: SdkSessionHost, taskId: string) => Promise<unknown[] | undefined>
	resolveContextMentions: (text: string) => Promise<string>
	isClineManagedProviderActive: () => boolean
	emitClineAuthError: (task?: string) => void
	/** A start was refused before any session existed (retired Cline provider). */
	onStartBlocked: (task: TaskProxy, input: { prompt: string; images?: string[]; files?: string[] }) => void
	captureProviderApiError?: (event: ProviderFailureTelemetry) => void
	postStateToWebview: () => Promise<void>
}

export class SdkTaskStartCoordinator {
	constructor(private readonly options: SdkTaskStartCoordinatorOptions) {}

	async initTask(
		prompt?: string,
		images?: string[],
		files?: string[],
		historyItem?: HistoryItem,
		taskSettings?: Partial<Settings>,
		onSessionStarted?: (sessionId: string) => void,
		onSessionStartFailed?: (sessionId: string) => void,
	): Promise<string | undefined> {
		Logger.log(`[SdkController] initTask called: "${prompt?.substring(0, 50)}"`)
		let taskSessionId: string | undefined
		let boundSessionId: string | undefined
		let startupCommitted = false
		let providerId: string | undefined
		let modelId: string | undefined
		try {
			await this.options.clearTask()

			// Tracked from the mode read until the first prompt is sent, so a mode
			// toggle in between waits for this session instead of missing it.
			return await this.options.sessions.trackSessionStart(async () => {
				const cwd = await this.options.getWorkspaceRoot()
				const mode = this.getCurrentMode()
				Logger.log(`[SdkController] Building session config: mode=${mode}, cwd=${cwd}`)
				const config = await this.options.sessionConfigBuilder.build({
					prompt,
					images,
					files,
					historyItem,
					taskSettings,
					cwd,
					mode,
				})
				providerId = config.providerId
				modelId = config.modelId

				Logger.log(
					`[SdkController] Session config: provider=${config.providerId}, model=${config.modelId}, hasApiKey=${!!config.apiKey}`,
				)

				// Runs before the Cline auth check, so a retired provider never prompts for sign-in.
				if (isClineProviderRemoved(config.providerId)) {
					// Show the prompt as the task so the error renders as a chat row, not as the task text.
					const blockedId = createSessionId()
					const blockedTask = this.createAndSetTask(blockedId)
					const taskTs = this.emitInitialTaskMessage(blockedId, prompt ?? "", images, files)
					// The webview keys messages by ts, so the error needs a later one.
					this.handleInitError(new ClineProviderRemovedError(), blockedId, taskTs + 1)
					// Nothing is running: settle the streaming phase set for this start, so the
					// chat offers Retry / Start New Task instead of an endless Thinking + Cancel.
					this.options.onStartBlocked(blockedTask, { prompt: prompt ?? "", images, files })
					await this.options.postStateToWebview()
					return undefined
				}

				if (usesClineAccountAuth(config.providerId) && !config.apiKey) {
					Logger.warn(
						`[SdkController] ${config.providerId} provider selected but no Cline auth token — emitting auth error`,
					)
					// No task/session id exists yet, so this preflight auth UI path is
					// intentionally not recorded as task-joinable provider error telemetry.
					this.options.emitClineAuthError(prompt)
					return undefined
				}

				taskSessionId = config.sessionId?.trim() || createSessionId()
				const configWithSessionId = {
					...config,
					sessionId: taskSessionId,
				}

				const startInput = this.options.buildStartSessionInput(configWithSessionId, {
					prompt: prompt,
					images,
					files,
					historyItem,
					taskSettings,
					cwd,
					mode,
				})

				const task = this.createAndSetTask(taskSessionId)
				this.emitInitialTaskMessage(taskSessionId, prompt ?? "", images, files)

				// The turn phase was already set to "streaming" (in SdkController.initTask), but the
				// webview only learns the phase through a full state post. Ship one now, in parallel
				// with the potentially slow session startup below, so the chat shows the thinking
				// indicator as soon as the task message lands instead of after startNewSession settles.
				this.options.postStateToWebview().catch((error) => {
					Logger.error("[SdkController] Failed to post state after emitting initial task message:", error)
				})

				const { startResult, sdkHost } = await this.options.sessions.startNewSession(startInput)
				if (startResult.sessionId !== taskSessionId) {
					Logger.warn(
						`[SdkController] SDK returned session id ${startResult.sessionId} after requested id ${taskSessionId}`,
					)
					task.taskId = startResult.sessionId
					taskSessionId = startResult.sessionId
				}

				// Bind approved BF2B work before the first prompt can reach Cline.
				// If binding fails, stop the new session and do not send the prompt.
				if (onSessionStarted) {
					try {
						onSessionStarted(taskSessionId)
						boundSessionId = taskSessionId
					} catch (error) {
						await this.options.sessions.endActiveSession("developmentExecutionBindingFailed", { awaitStop: true })
						throw error
					}
				}

				const newHistoryItem = this.options.createHistoryItemFromSession(
					taskSessionId,
					prompt ?? "",
					configWithSessionId.modelId,
					cwd,
				)
				await this.options.taskHistory.updateTaskHistoryItem(newHistoryItem)
				await this.options.postStateToWebview()

				if (prompt?.trim() || images?.length || files?.length) {
					Logger.log(`[SdkController] Sending prompt to session: ${taskSessionId}`)
					const resolvedTask = await this.options.resolveContextMentions(prompt || "")
					this.options.sessions.fireAndForgetSend(sdkHost, taskSessionId, resolvedTask, images, files)
				}
				startupCommitted = true

				Logger.log(`[SdkController] Task initialized: ${taskSessionId}`)
				return taskSessionId
			})
		} catch (error) {
			if (boundSessionId && !startupCommitted) {
				try {
					onSessionStartFailed?.(boundSessionId)
				} catch (bindingCleanupError) {
					Logger.error("[SdkController] Failed to revoke BF2B execution binding after startup failure:", bindingCleanupError)
				}
				try {
					await this.options.sessions.endActiveSession("developmentExecutionStartFailed", { awaitStop: true })
				} catch (stopError) {
					Logger.error("[SdkController] Failed to stop session after BF2B execution startup failure:", stopError)
				}
			}
			this.options.captureProviderApiError?.({
				sessionId: taskSessionId,
				error,
				providerId,
				modelId,
				errorType: PROVIDER_FAILURE_ERROR_TYPE.TASK_INIT,
				failurePhase: PROVIDER_FAILURE_PHASE.PREFLIGHT,
			})
			this.handleInitError(error, taskSessionId)
			await this.options.postStateToWebview().catch((postError) => {
				Logger.error("[SdkController] Failed to post state after init error:", postError)
			})
			return undefined
		}
	}

	async reinitExistingTaskFromId(taskId: string): Promise<void> {
		try {
			await this.options.clearTask()

			const historyItem = await this.options.taskHistory.findHistoryItem(taskId)
			if (!historyItem) {
				Logger.error(`[SdkController] Task not found in history: ${taskId}`)
				return
			}

			// A task's stored cwd may have been deleted/moved since the task ran
			// (or migrated from another machine) — feeding a stale path into the
			// session bootstrap makes workspace init fail. Fall back to the live
			// workspace root instead.
			const storedCwd = historyItem.cwdOnTaskInitialization
			const cwd = storedCwd && (await isDirectory(storedCwd)) ? storedCwd : await this.options.getWorkspaceRoot()
			const config = await this.options.sessionConfigBuilder.build({
				cwd,
				mode: "act",
			})

			const tempManager = await this.options.createTempSessionHost()
			const initialMessages = await this.options.loadInitialMessages(tempManager, taskId)
			await tempManager.dispose("readMessages")

			const { startResult } = await this.options.sessions.startNewSession({
				config,
				interactive: true,
				...(initialMessages ? { initialMessages: initialMessages as InitialMessages } : {}),
				sessionMetadata: historyItemToSessionMetadata(historyItem, config.modelId),
			})

			this.createAndSetTask(startResult.sessionId)
			await this.options.postStateToWebview()

			Logger.log(`[SdkController] Task resumed: ${taskId} → ${startResult.sessionId}`)
		} catch (error) {
			this.handleReinitError(taskId, error)
		}
	}

	private getCurrentMode(): Mode {
		const m = this.options.stateManager.getGlobalSettingsKey("mode")
		return m === "plan" ? m : "act"
	}

	private createAndSetTask(sessionId: string): TaskProxy {
		const task = createTaskProxy(
			sessionId,
			(text?: string, images?: string[], files?: string[]) => this.options.onAskResponse(text, images, files),
			() => this.options.onCancelTask(),
		)
		this.options.setTask(task)
		return task
	}

	private emitInitialTaskMessage(sessionId: string, task: string, images?: string[], files?: string[]): number {
		// Attachments must ride on the authoritative task message: the webview's
		// optimistic pending copy is only cleared once an identical message (text
		// AND images/files) arrives from the extension. Omitting them left the
		// optimistic message unconfirmed forever, so it was re-injected into the
		// transcript even after "New Task" cleared it (#12924).
		const taskMessage: ClineMessage = {
			ts: Date.now(),
			type: "say",
			say: "task",
			text: task,
			...(images?.length ? { images } : {}),
			...(files?.length ? { files } : {}),
			partial: false,
		}
		this.options.messages.appendAndEmit([taskMessage], {
			type: "status",
			payload: { sessionId, status: "running" },
		})
		return taskMessage.ts
	}

	private handleInitError(error: unknown, sessionId?: string, ts = Date.now()): void {
		const errorDetails =
			error instanceof Error ? `${error.name}: ${error.message}\n${error.stack?.substring(0, 500)}` : String(error)
		Logger.error(`[SdkController] Failed to init task: ${errorDetails}`)
		;(globalThis as Record<string, unknown>).__cline_last_init_error = errorDetails
		;(globalThis as Record<string, unknown>).__cline_last_init_error_raw = error
		this.options.messages.appendAndEmit(
			[
				{
					ts,
					type: "say",
					say: "error",
					text: taskErrorText("Failed to start task", error),
					partial: false,
				},
			],
			{ type: "status", payload: { sessionId: sessionId ?? "", status: "error" } },
		)
	}

	private handleReinitError(taskId: string, error: unknown): void {
		Logger.error("[SdkController] Failed to reinit task:", error)

		const reinitErrorMsg = error instanceof Error ? error.message : String(error)
		const isClineAuthReinit =
			this.options.isClineManagedProviderActive() &&
			(reinitErrorMsg.includes(CLINE_ACCOUNT_AUTH_ERROR_MESSAGE) ||
				reinitErrorMsg.toLowerCase().includes("missing api key") ||
				reinitErrorMsg.toLowerCase().includes("unauthorized"))

		if (isClineAuthReinit) {
			this.options.emitClineAuthError()
			return
		}

		this.options.messages.emitSessionEvents(
			[
				{
					ts: Date.now(),
					type: "say",
					say: "error",
					text: taskErrorText("Failed to resume task", error),
					partial: false,
				},
			],
			{ type: "status", payload: { sessionId: taskId, status: "error" } },
		)
	}
}
