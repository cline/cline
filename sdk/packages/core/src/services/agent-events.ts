import type { AgentEvent } from "@cline/shared";
import type { SessionAccumulatedUsage } from "../runtime/host/runtime-host";
import type { CoreSessionConfig } from "../types/config";
import type { CoreSessionEvent } from "../types/events";
import type { ActiveSession } from "../types/session";
import { serializeAgentEvent } from "./session-data";
import {
	captureConversationTurnEvent,
	captureDiffEditFailure,
	captureSkillUsed,
	captureTokenUsage,
	captureToolUsage,
	type TelemetryAgentIdentityProperties,
} from "./telemetry/core-events";
import {
	accumulateUsageTotals,
	createInitialAccumulatedUsage,
	sumUsageTotals,
} from "./usage";

export function extractSkillNameFromToolInput(
	input: unknown,
): string | undefined {
	if (!input || typeof input !== "object") return undefined;
	const record = input as Record<string, unknown>;
	const skillName = record.skill ?? record.skill_name ?? record.skillName;
	if (typeof skillName !== "string") return undefined;
	const trimmed = skillName.trim();
	return trimmed.length > 0 ? trimmed : undefined;
}

export interface AgentEventContext {
	sessionId: string;
	config: CoreSessionConfig;
	liveSession: ActiveSession | undefined;
	usageBySession: Map<string, SessionAccumulatedUsage>;
	aggregateUsageBySession: Map<string, SessionAccumulatedUsage>;
	persistMessages: (
		sessionId: string,
		messages: unknown[],
		systemPrompt?: string,
	) => void;
	persistUsageMetadata?: (sessionId: string) => void;
	emit: (event: CoreSessionEvent) => void;
}

export interface AgentTelemetryContextOverrides {
	agentId?: string;
	conversationId?: string;
	parentAgentId?: string | null;
	createdByAgentId?: string;
	teamId?: string;
	teamName?: string;
	teamRole?: "lead" | "teammate";
	teamAgentId?: string;
	isPrimaryAgentEvent?: boolean;
}

export function extractAgentEventMetadata(event: AgentEvent): {
	agentId?: string;
	conversationId?: string;
	parentAgentId?: string;
} {
	if (!event || typeof event !== "object") {
		return {};
	}
	const record = event as unknown as Record<string, unknown>;
	return {
		agentId: typeof record.agentId === "string" ? record.agentId : undefined,
		conversationId:
			typeof record.conversationId === "string"
				? record.conversationId
				: undefined,
		parentAgentId:
			typeof record.parentAgentId === "string"
				? record.parentAgentId
				: undefined,
	};
}

export function buildTelemetryAgentIdentity(
	context: AgentTelemetryContextOverrides,
): TelemetryAgentIdentityProperties | undefined {
	const agentId = context.agentId?.trim();
	if (!agentId) {
		return undefined;
	}
	const parentAgentId = context.parentAgentId?.trim() || undefined;
	const teamRole = context.teamRole;
	let agentKind: TelemetryAgentIdentityProperties["agentKind"] = "root";
	if (teamRole === "teammate") {
		agentKind = "team_teammate";
	} else if (teamRole === "lead") {
		agentKind = "team_lead";
	} else if (parentAgentId) {
		agentKind = "subagent";
	}
	return {
		agentId,
		agentKind,
		conversationId: context.conversationId?.trim() || undefined,
		parentAgentId,
		createdByAgentId:
			context.createdByAgentId?.trim() || parentAgentId || undefined,
		isSubagent: Boolean(parentAgentId),
		teamId: context.teamId?.trim() || undefined,
		teamName: context.teamName?.trim() || undefined,
		teamRole,
		teamAgentId: context.teamAgentId?.trim() || undefined,
	};
}

function usageDeltaFromEvent(event: Extract<AgentEvent, { type: "usage" }>) {
	return {
		inputTokens: event.inputTokens,
		outputTokens: event.outputTokens,
		cacheWriteTokens: event.cacheWriteTokens,
		cacheReadTokens: event.cacheReadTokens,
		totalCost: event.cost,
	};
}

/**
 * `task.tokens` telemetry contract (inherited from the legacy extension):
 * one event per completed model request, carrying that request's token/cost
 * deltas as DISJOINT buckets — `tokensIn` is uncached input only, with cache
 * reads/writes reported in their own attributes, so
 * `sum(tokensIn + cacheReadTokens + cacheWriteTokens)` equals total input.
 *
 * SDK usage events follow the AI SDK convention instead: `event.inputTokens`
 * is the FULL request input, cache reads/writes included. Emitting it as
 * `tokensIn` unchanged re-reports the whole (mostly cached) conversation
 * context on every request, so per-task sums re-count the same context
 * tokens once per request. This helper translates to the legacy disjoint
 * buckets (mirroring the webview's `normalizeUsageEvent`). The clamp keeps
 * ApiHandler-backed providers — whose `inputTokens` is already uncached-only
 * — from going negative.
 */
export function legacyTokenUsageFromUsageEvent(
	event: Extract<AgentEvent, { type: "usage" }>,
): {
	tokensIn: number;
	tokensOut: number;
	cacheWriteTokens: number;
	cacheReadTokens: number;
	totalCost?: number;
	reasoningTokenCount?: number;
} {
	const cacheWriteTokens = event.cacheWriteTokens ?? 0;
	const cacheReadTokens = event.cacheReadTokens ?? 0;
	return {
		tokensIn: Math.max(
			0,
			event.inputTokens - cacheReadTokens - cacheWriteTokens,
		),
		// Non-reasoning output only; normalizeUsage() already subtracted
		// reasoningTokenCount out of outputTokens, so report it separately
		// here rather than silently dropping it from this event.
		tokensOut: event.outputTokens,
		cacheWriteTokens,
		cacheReadTokens,
		totalCost: event.cost,
		reasoningTokenCount: event.reasoningTokenCount,
	};
}

function resolveUsageAgentKey(input: {
	isPrimaryAgentEvent: boolean;
	overrides?: AgentTelemetryContextOverrides;
	eventMetadata: ReturnType<typeof extractAgentEventMetadata>;
}): string {
	const candidates = input.isPrimaryAgentEvent
		? [
				input.overrides?.agentId,
				input.eventMetadata.agentId,
				input.overrides?.teamAgentId,
			]
		: [
				input.overrides?.teamAgentId,
				input.overrides?.agentId,
				input.eventMetadata.agentId,
				input.eventMetadata.conversationId,
			];
	for (const candidate of candidates) {
		const value = candidate?.trim();
		if (value) return value;
	}
	return input.isPrimaryAgentEvent ? "root" : "unknown";
}

export function handleAgentEvent(
	ctx: AgentEventContext,
	event: AgentEvent,
	overrides?: AgentTelemetryContextOverrides,
): void {
	const { sessionId, config, liveSession, emit } = ctx;
	const telemetry = config.telemetry;
	const teamRuntime = liveSession?.runtime.teamRuntime;
	const isPrimaryAgentEvent = overrides?.isPrimaryAgentEvent ?? true;
	const eventMetadata = extractAgentEventMetadata(event);
	const agentIdentity = buildTelemetryAgentIdentity({
		agentId: overrides?.agentId ?? eventMetadata.agentId,
		conversationId: overrides?.conversationId ?? eventMetadata.conversationId,
		parentAgentId: overrides?.parentAgentId ?? eventMetadata.parentAgentId,
		createdByAgentId: overrides?.createdByAgentId,
		teamId: overrides?.teamId ?? teamRuntime?.getTeamId(),
		teamName: overrides?.teamName ?? teamRuntime?.getTeamName(),
		teamRole: overrides?.teamRole,
		teamAgentId: overrides?.teamAgentId,
	});

	if (
		event.type === "content_start" &&
		event.contentType === "tool" &&
		event.toolName === "skills"
	) {
		const skillName = extractSkillNameFromToolInput(event.input);
		if (skillName) {
			captureSkillUsed(telemetry, {
				ulid: sessionId,
				skillName,
				skillSource: "project",
				skillsAvailableGlobal: 0,
				skillsAvailableProject: 0,
				provider: config.providerId,
				modelId: config.modelId,
				...agentIdentity,
			});
		}
	}

	if (event.type === "content_end" && event.contentType === "tool") {
		const toolName = event.toolName ?? "unknown";
		const success = !event.error;
		captureToolUsage(telemetry, {
			ulid: sessionId,
			tool: toolName,
			autoApproved: undefined,
			success,
			modelId: config.modelId,
			provider: config.providerId,
			mode: config.mode ?? "act",
			...agentIdentity,
		});
		if (!success && (toolName === "editor" || toolName === "apply_patch")) {
			captureDiffEditFailure(telemetry, {
				ulid: sessionId,
				modelId: config.modelId,
				provider: config.providerId,
				errorType: event.error,
				...agentIdentity,
			});
		}
	}

	if (event.type === "usage") {
		const usageDelta = usageDeltaFromEvent(event);
		if (liveSession?.turnUsageBaseline) {
			if (isPrimaryAgentEvent) {
				liveSession.turnPrimaryUsage = accumulateUsageTotals(
					liveSession.turnPrimaryUsage ?? createInitialAccumulatedUsage(),
					usageDelta,
				);
				const mainUsage = accumulateUsageTotals(
					liveSession.turnUsageBaseline,
					liveSession.turnPrimaryUsage,
				);
				ctx.usageBySession.set(sessionId, mainUsage);
				captureConversationTurnEvent(telemetry, {
					ulid: sessionId,
					provider: config.providerId,
					model: config.modelId,
					source: "assistant",
					mode: config.mode,
					...agentIdentity,
				});
				captureTokenUsage(telemetry, {
					ulid: sessionId,
					...legacyTokenUsageFromUsageEvent(event),
					provider: config.providerId,
					model: config.modelId,
					...agentIdentity,
				});
			} else {
				const agentKey = resolveUsageAgentKey({
					isPrimaryAgentEvent,
					overrides,
					eventMetadata,
				});
				const turnUsageByAgent =
					liveSession.turnUsageByAgent ??
					new Map<string, SessionAccumulatedUsage>();
				liveSession.turnUsageByAgent = turnUsageByAgent;
				turnUsageByAgent.set(
					agentKey,
					accumulateUsageTotals(
						turnUsageByAgent.get(agentKey) ?? createInitialAccumulatedUsage(),
						usageDelta,
					),
				);
			}
			const aggregateTurnUsage = accumulateUsageTotals(
				liveSession.turnPrimaryUsage ?? createInitialAccumulatedUsage(),
				sumUsageTotals(liveSession.turnUsageByAgent?.values() ?? []),
			);
			ctx.aggregateUsageBySession.set(
				sessionId,
				accumulateUsageTotals(
					liveSession.turnAggregateUsageBaseline ??
						liveSession.turnUsageBaseline,
					aggregateTurnUsage,
				),
			);
		} else if (!isPrimaryAgentEvent) {
			const baseAggregate =
				ctx.aggregateUsageBySession.get(sessionId) ??
				ctx.usageBySession.get(sessionId) ??
				createInitialAccumulatedUsage();
			ctx.aggregateUsageBySession.set(
				sessionId,
				accumulateUsageTotals(baseAggregate, usageDelta),
			);
			ctx.persistUsageMetadata?.(sessionId);
		}
	}

	if (event.type === "iteration_end" && isPrimaryAgentEvent) {
		ctx.persistMessages(
			sessionId,
			liveSession?.agent.getMessages() ?? [],
			liveSession?.config.systemPrompt,
		);
	}

	emit({
		type: "agent_event",
		payload: {
			sessionId,
			event,
			teamAgentId: overrides?.teamAgentId,
			teamRole:
				overrides !== undefined
					? (overrides.teamRole ?? (isPrimaryAgentEvent ? "lead" : undefined))
					: undefined,
		},
	});
	emit({
		type: "chunk",
		payload: {
			sessionId,
			stream: "agent",
			chunk: serializeAgentEvent(event),
			ts: Date.now(),
		},
	});
}
