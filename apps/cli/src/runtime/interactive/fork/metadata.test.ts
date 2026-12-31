import { SessionSource } from "@cline/core";
import type { MessageWithMetadata } from "@cline/shared";
import { describe, expect, it } from "vitest";
import { buildForkSessionMetadata } from "./metadata";

describe("buildForkSessionMetadata", () => {
	it("copies non-usage source metadata, resets usage and cost, replaces fork lineage, and writes a fork title", () => {
		const messages = [
			{
				role: "user",
				content: "Fallback title",
			},
			{
				role: "assistant",
				content: "Answer",
				metrics: {
					inputTokens: 100,
					outputTokens: 50,
					cost: 1.25,
				},
			},
		] satisfies MessageWithMetadata[];

		const metadata = buildForkSessionMetadata({
			forkedFromSessionId: "sess_source",
			forkedAt: "2026-04-29T16:00:00.000Z",
			sourceSession: {
				source: SessionSource.CLI,
				prompt: "Prompt title",
				metadata: {
					title: "Source title",
					totalCost: 1.25,
					aggregatedAgentsCost: 1.75,
					usage: {
						inputTokens: 100,
						outputTokens: 50,
						cacheReadTokens: 0,
						cacheWriteTokens: 0,
						totalCost: 1.25,
					},
					aggregateUsage: {
						inputTokens: 140,
						outputTokens: 70,
						cacheReadTokens: 0,
						cacheWriteTokens: 0,
						totalCost: 1.75,
					},
					checkpoint: {
						latest: {
							ref: "abc123",
							runCount: 2,
						},
					},
					fork: {
						forkedFromSessionId: "older_source",
					},
				},
			},
			messages,
		});

		expect(metadata.title).toBe("Source title (fork)");
		expect(metadata.totalCost).toBe(0);
		expect(metadata.aggregatedAgentsCost).toBe(0);
		expect(metadata.usage).toEqual({
			inputTokens: 0,
			outputTokens: 0,
			cacheReadTokens: 0,
			cacheWriteTokens: 0,
			totalCost: 0,
		});
		expect(metadata.aggregateUsage).toEqual({
			inputTokens: 0,
			outputTokens: 0,
			cacheReadTokens: 0,
			cacheWriteTokens: 0,
			totalCost: 0,
		});
		expect(metadata.fork).toEqual({
			forkedFromSessionId: "sess_source",
			forkedAt: "2026-04-29T16:00:00.000Z",
			source: SessionSource.CLI,
			inheritedMessageCount: 2,
			checkpoints: {
				latest: {
					ref: "abc123",
					runCount: 2,
				},
			},
		});
	});
});
