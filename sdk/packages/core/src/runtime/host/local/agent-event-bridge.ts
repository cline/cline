import type {
	AgentEvent,
	AutomationEventEnvelope,
	BasicLogger,
	BasicLogMetadata,
} from "@cline/shared";
import type { TeamEvent } from "../../../extensions/tools/team";
import {
	type AgentEventContext,
	type AgentTelemetryContextOverrides,
	buildTelemetryAgentIdentity,
	extractAgentEventMetadata,
	handleAgentEvent,
} from "../../../services/agent-events";
import { captureAgentCreated } from "../../../services/telemetry/core-events";
import {
	dispatchTeamEventToBackend,
	emitTeamProgress,
	trackTeamRunState,
} from "../../../session/team";
import type { CoreSessionConfig } from "../../../types/config";
import type { CoreSessionEvent } from "../../../types/events";
import type { ActiveSession } from "../../../types/session";
import type { SessionRuntime } from "../../orchestration/session-runtime-orchestrator";
import type { SessionAccumulatedUsage } from "../runtime-host";

export interface AgentEventBridgeDeps {
	getSession(sessionId: string): ActiveSession | undefined;
	usageBySession: Map<string, SessionAccumulatedUsage>;
	aggregateUsageBySession: Map<string, SessionAccumulatedUsage>;
	emit(event: CoreSessionEvent): void;
	persistMessages: AgentEventContext["persistMessages"];
	persistUsageMetadata?: (sessionId: string) => Promise<void>;
	enqueuePendingPrompt(
		sessionId: string,
		entry: { prompt: string; delivery: "queue" | "steer" },
	): void;
	invokeBackendOptional(method: string, ...args: unknown[]): Promise<void>;
}

export class AgentEventBridge {
	constructor(private readonly deps: AgentEventBridgeDeps) {}

	/**
	 * Last agent identity stamped on each session's events while the session
	 * was still registered. A session's agent can keep emitting after the host
	 * removes it from the sessions map (teardown deletes the entry before the
	 * run fully drains), and without this snapshot those late events reach
	 * telemetry with no agent identity at all. Bounded FIFO so a long-lived
	 * host doesn't accumulate entries forever.
	 */
	private readonly lastKnownIdentityBySession = new Map<
		string,
		AgentTelemetryContextOverrides
	>();
	private static readonly MAX_IDENTITY_SNAPSHOTS = 512;

	dispatchAgentEvent(
		sessionId: string,
		config: CoreSessionConfig,
		event: AgentEvent,
	): void {
		const liveSession = this.deps.getSession(sessionId);
		const ctx: AgentEventContext = {
			sessionId,
			config,
			liveSession,
			usageBySession: this.deps.usageBySession,
			aggregateUsageBySession: this.deps.aggregateUsageBySession,
			persistMessages: this.deps.persistMessages,
			persistUsageMetadata: this.deps.persistUsageMetadata
				? (sid) => {
						void this.deps.persistUsageMetadata?.(sid);
					}
				: undefined,
			emit: this.deps.emit,
		};
		const eventMetadata = extractAgentEventMetadata(event);
		const isRootAgentEvent =
			!!liveSession &&
			(!eventMetadata.agentId ||
				eventMetadata.agentId === readAgentId(liveSession.agent));
		if (isRootAgentEvent) {
			const identity: AgentTelemetryContextOverrides = {
				agentId: readAgentId(liveSession.agent),
				conversationId: liveSession.agent.getConversationId(),
				...(liveSession?.runtime.teamRuntime
					? { teamRole: "lead" as const }
					: {}),
			};
			this.rememberSessionIdentity(sessionId, identity);
			handleAgentEvent(ctx, event, {
				...identity,
				isPrimaryAgentEvent: true,
			});
			return;
		}
		handleAgentEvent(ctx, event, {
			// Session-map miss: the session was already deregistered but its
			// agent is still emitting. Reuse the identity captured while it was
			// live so task.tool_used and friends keep their agentId/agentKind
			// attributes. When the session IS live this is a non-root
			// (sub-agent) event carrying its own metadata, so no fallback is
			// applied.
			...(liveSession ? {} : this.lastKnownIdentityBySession.get(sessionId)),
			isPrimaryAgentEvent: false,
		});
	}

	private rememberSessionIdentity(
		sessionId: string,
		identity: AgentTelemetryContextOverrides,
	): void {
		// Delete-then-set keeps insertion order acting as least-recently-updated
		// for the FIFO eviction below.
		this.lastKnownIdentityBySession.delete(sessionId);
		this.lastKnownIdentityBySession.set(sessionId, identity);
		if (
			this.lastKnownIdentityBySession.size >
			AgentEventBridge.MAX_IDENTITY_SNAPSHOTS
		) {
			const oldest = this.lastKnownIdentityBySession.keys().next().value;
			if (oldest !== undefined) {
				this.lastKnownIdentityBySession.delete(oldest);
			}
		}
	}

	async handleTeamEvent(
		rootSessionId: string,
		config: CoreSessionConfig,
		event: TeamEvent,
	): Promise<void> {
		const session = this.deps.getSession(rootSessionId);
		if (session) {
			trackTeamRunState(session, event);
		}
		if (event.type === "agent_event") {
			const ctx: AgentEventContext = {
				sessionId: rootSessionId,
				// The config the team was started with, not the live session's:
				// a teammate's tool can finish after the session was rebuilt
				// under the same id, e.g. on a switch from plan to act.
				config,
				liveSession: session,
				usageBySession: this.deps.usageBySession,
				aggregateUsageBySession: this.deps.aggregateUsageBySession,
				persistMessages: this.deps.persistMessages,
				persistUsageMetadata: this.deps.persistUsageMetadata
					? (sid) => {
							void this.deps.persistUsageMetadata?.(sid);
						}
					: undefined,
				emit: this.deps.emit,
			};
			handleAgentEvent(ctx, event.event, {
				agentId: event.agentId,
				teamRole: "teammate",
				teamAgentId: event.agentId,
				isPrimaryAgentEvent: false,
			});
		}
		if (
			!session?.turnUsageBaseline &&
			(event.type === "run_completed" ||
				event.type === "run_failed" ||
				event.type === "run_cancelled" ||
				event.type === "run_interrupted")
		) {
			await this.deps.persistUsageMetadata?.(rootSessionId);
		}
		if (session && event.type === "teammate_spawned") {
			const agentIdentity = buildTelemetryAgentIdentity({
				agentId: event.teammate.runtimeAgentId ?? event.agentId,
				conversationId: event.teammate.conversationId,
				parentAgentId: event.teammate.parentAgentId,
				createdByAgentId: readAgentId(session.agent),
				teamId: session.runtime.teamRuntime?.getTeamId(),
				teamName: session.runtime.teamRuntime?.getTeamName(),
				teamRole: "teammate",
				teamAgentId: event.agentId,
			});
			if (agentIdentity) {
				captureAgentCreated(session.config.telemetry, {
					ulid: rootSessionId,
					modelId: event.teammate.modelId ?? session.config.modelId,
					provider: session.config.providerId,
					...agentIdentity,
				});
			}
		}

		await dispatchTeamEventToBackend(
			rootSessionId,
			event,
			this.deps.invokeBackendOptional,
		);

		if (session) {
			emitTeamProgress(session, rootSessionId, event, this.deps.emit);
		}
	}

	async handlePluginEvent(
		rootSessionId: string,
		event: { name: string; payload?: unknown },
		fallbackAutomation?: NonNullable<
			CoreSessionConfig["extensionContext"]
		>["automation"],
		fallbackTelemetry?: CoreSessionConfig["telemetry"],
	): Promise<void> {
		if (event.name === "plugin_log") {
			this.handlePluginLog(rootSessionId, event.payload);
			return;
		}
		if (event.name === "plugin_telemetry") {
			this.handlePluginTelemetry(
				rootSessionId,
				event.payload,
				fallbackTelemetry,
			);
			return;
		}
		if (event.name === "automation_event") {
			const session = this.deps.getSession(rootSessionId);
			const automation =
				session?.config.extensionContext?.automation ?? fallbackAutomation;
			if (!automation) return;
			const payload =
				event.payload && typeof event.payload === "object"
					? (event.payload as AutomationEventEnvelope)
					: undefined;
			if (!payload) return;
			await automation.ingestEvent(payload);
			return;
		}
		if (
			event.name !== "steer_message" &&
			event.name !== "queue_message" &&
			event.name !== "pending_prompt"
		) {
			return;
		}
		const payload =
			event.payload && typeof event.payload === "object"
				? (event.payload as Record<string, unknown>)
				: undefined;
		const targetSessionId =
			typeof payload?.sessionId === "string" &&
			payload.sessionId.trim().length > 0
				? payload.sessionId.trim()
				: rootSessionId;
		const prompt =
			typeof payload?.prompt === "string" ? payload.prompt.trim() : "";
		if (!prompt) return;
		const delivery: "queue" | "steer" =
			event.name === "steer_message"
				? "steer"
				: event.name === "queue_message"
					? "queue"
					: payload?.delivery === "steer"
						? "steer"
						: "queue";
		this.deps.enqueuePendingPrompt(targetSessionId, { prompt, delivery });
	}

	/**
	 * Route `plugin_telemetry` events emitted by the sandbox-side telemetry
	 * bridge into the host telemetry service. Sandboxed plugins cannot hold
	 * the live service (it is not JSON-serializable across the IPC boundary),
	 * so their capture/record calls arrive as events. All plugin events are
	 * namespaced under `plugin.` and stamped with the plugin name so they
	 * cannot impersonate first-party events.
	 */
	handlePluginTelemetry(
		rootSessionId: string,
		payload: unknown,
		fallbackTelemetry?: CoreSessionConfig["telemetry"],
	): void {
		// Plugin setup() runs during session bootstrap, before the session is
		// registered in the sessions map — the fallback keeps setup-time
		// telemetry (and any other pre-registration events) from being
		// silently dropped, mirroring handlePluginLog's fallback logger.
		const session = this.deps.getSession(rootSessionId);
		const telemetry = session?.config.telemetry ?? fallbackTelemetry;
		if (!telemetry || !payload || typeof payload !== "object") return;
		const record = payload as Record<string, unknown>;
		const pluginName =
			typeof record.pluginName === "string" && record.pluginName
				? record.pluginName
				: "unknown";

		if (record.kind === "event") {
			const event = typeof record.event === "string" ? record.event.trim() : "";
			if (!event) return;
			const properties = {
				...(record.properties && typeof record.properties === "object"
					? (record.properties as Record<string, unknown>)
					: {}),
				plugin_name: pluginName,
				session_id: rootSessionId,
			};
			if (record.required === true) {
				telemetry.captureRequired(`plugin.${event}`, properties);
			} else {
				telemetry.capture({ event: `plugin.${event}`, properties });
			}
			return;
		}

		if (record.kind === "metric") {
			const name = typeof record.name === "string" ? record.name.trim() : "";
			const value = typeof record.value === "number" ? record.value : NaN;
			if (!name || Number.isNaN(value)) return;
			const attributes = {
				...(record.attributes && typeof record.attributes === "object"
					? (record.attributes as Record<string, unknown>)
					: {}),
				plugin_name: pluginName,
			};
			const description =
				typeof record.description === "string" ? record.description : undefined;
			const required = record.required === true;
			const metricName = `plugin.${name}`;
			if (record.metric === "counter") {
				telemetry.recordCounter(
					metricName,
					value,
					attributes,
					description,
					required,
				);
			} else if (record.metric === "histogram") {
				telemetry.recordHistogram(
					metricName,
					value,
					attributes,
					description,
					required,
				);
			} else if (record.metric === "gauge") {
				telemetry.recordGauge(
					metricName,
					value,
					attributes,
					description,
					required,
				);
			}
		}
	}

	handlePluginLog(
		rootSessionId: string,
		payload: unknown,
		fallbackLogger?: BasicLogger,
	): void {
		const session = this.deps.getSession(rootSessionId);
		const logger =
			fallbackLogger ??
			session?.config.extensionContext?.logger ??
			session?.config.logger;
		if (!logger || !payload || typeof payload !== "object") return;
		const record = payload as Record<string, unknown>;
		const message = typeof record.message === "string" ? record.message : "";
		if (!message) return;
		const metadata =
			record.metadata && typeof record.metadata === "object"
				? ({
						...(record.metadata as Record<string, unknown>),
					} as BasicLogMetadata)
				: {};
		metadata.sessionId ??= rootSessionId;
		if (typeof record.pluginName === "string" && record.pluginName) {
			metadata.pluginName = record.pluginName;
		}
		if (record.level === "debug") {
			logger.debug(message, metadata);
			return;
		}
		if (record.level === "error") {
			if (logger.error) {
				logger.error(message, metadata);
			} else {
				logger.log(message, { ...metadata, severity: "error" });
			}
			return;
		}
		logger.log(message, metadata);
	}
}

function readAgentId(agent: SessionRuntime): string {
	return agent.getAgentId();
}
