import { createInitialAccumulatedUsage, SessionSource } from "@cline/core";
import type { Message } from "@cline/shared";
import { deriveForkSessionTitle } from "./title";

type SourceSession = {
	source?: SessionSource;
	prompt?: string | null;
	metadata?: Record<string, unknown> | null;
};

const FORK_EXCLUDED_METADATA_KEYS = new Set([
	"fork",
	"totalCost",
	"aggregatedAgentsCost",
	"usage",
	"aggregateUsage",
]);

export function buildForkSessionMetadata(input: {
	forkedFromSessionId: string;
	forkedAt: string;
	sourceSession?: SourceSession;
	messages: Message[];
}): Record<string, unknown> {
	const forkMetadata: Record<string, unknown> = {};
	const sourceMetadata = input.sourceSession?.metadata ?? undefined;

	if (sourceMetadata) {
		for (const [key, value] of Object.entries(sourceMetadata)) {
			if (!FORK_EXCLUDED_METADATA_KEYS.has(key)) {
				forkMetadata[key] = value;
			}
		}
	}

	const checkpointMetadata = sourceMetadata?.checkpoint;
	const initialUsage = createInitialAccumulatedUsage();
	forkMetadata.fork = {
		forkedFromSessionId: input.forkedFromSessionId,
		forkedAt: input.forkedAt,
		source: input.sourceSession?.source ?? SessionSource.CLI,
		inheritedMessageCount: input.messages.length,
		...(checkpointMetadata !== undefined
			? { checkpoints: checkpointMetadata }
			: {}),
	};
	forkMetadata.totalCost = 0;
	forkMetadata.aggregatedAgentsCost = 0;
	forkMetadata.usage = initialUsage;
	forkMetadata.aggregateUsage = { ...initialUsage };
	forkMetadata.title = deriveForkSessionTitle({
		sourceTitle:
			typeof sourceMetadata?.title === "string"
				? sourceMetadata.title
				: undefined,
		sourcePrompt: input.sourceSession?.prompt,
		messages: input.messages,
	});

	return forkMetadata;
}
