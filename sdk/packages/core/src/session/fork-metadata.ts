export function isForkSessionMetadata(
	metadata: Record<string, unknown> | null | undefined,
): boolean {
	const fork = metadata?.fork;
	return typeof fork === "object" && fork !== null && !Array.isArray(fork);
}

export function readForkInheritedMessageCount(
	metadata: Record<string, unknown> | null | undefined,
): number | undefined {
	if (!isForkSessionMetadata(metadata)) {
		return undefined;
	}
	const count = (metadata?.fork as Record<string, unknown>)
		.inheritedMessageCount;
	if (typeof count !== "number" || !Number.isFinite(count) || count < 0) {
		return undefined;
	}
	return Math.floor(count);
}

export function createForkSessionMetadata(input: {
	metadata?: Record<string, unknown> | null;
	forkedFromSessionId: string;
	forkedAt: string;
	source: string;
	beforeRunCount?: number;
}): Record<string, unknown> {
	const {
		handoff: _handoff,
		cloudHandoffScope: _scope,
		cloudHandoffIntent: _intent,
		cloudHandoffSeedDispatched: _seedDispatched,
		...metadata
	} = input.metadata ?? {};
	return {
		...metadata,
		fork: {
			forkedFromSessionId: input.forkedFromSessionId,
			forkedAt: input.forkedAt,
			source: input.source,
			...(input.beforeRunCount !== undefined
				? { beforeRunCount: input.beforeRunCount }
				: {}),
			...(metadata.checkpoint !== undefined
				? { checkpoints: metadata.checkpoint }
				: {}),
		},
	};
}
