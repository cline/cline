import type * as LlmsProviders from "@cline/llms";
import {
	estimateRequestInputTokens,
	type MessageWithMetadata,
} from "@cline/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	createSessionCompactionState,
	projectSessionCompactionState,
} from "../../session/models/session-compaction";
import type {
	CoreCompactionContext,
	CoreCompactionSummarizerConfig,
} from "../../types/config";
import { buildAgenticSummaryInputBudget } from "./agentic-compaction";
import { runBasicCompaction } from "./basic-compaction";
import {
	createCompactionStateAwarePrepareTurn,
	createContextCompactionPrepareTurn,
	createImportedHistoryCompactionPrepareTurn,
} from "./compaction";
import {
	COMPACTION_TRIGGER_RATIO,
	createTokenEstimator,
	DEFAULT_MAX_INPUT_TOKENS,
	estimateTokens,
	isSameModelAsActiveSession,
	MAX_INPUT_UNDERESTIMATE_FACTOR,
	resolveEffectiveMaxInputTokens,
	resolveSummarizerConfig,
	serializeMessage,
	TOOL_RESULT_CHAR_LIMIT,
} from "./compaction-shared";

type FakeChunk = Record<string, unknown>;

const createHandlerMock = vi.fn();

vi.mock("@cline/llms", () => ({
	createHandlerAsync: (config: unknown) => createHandlerMock(config),
}));

async function* streamChunks(chunks: FakeChunk[]): AsyncGenerator<FakeChunk> {
	for (const chunk of chunks) {
		yield chunk;
	}
}

const estimateJsonTokens = (message: LlmsProviders.Message): number =>
	JSON.stringify(message).length;

function totalJsonTokens(messages: LlmsProviders.Message[]): number {
	return messages.reduce(
		(total, message) => total + estimateJsonTokens(message),
		0,
	);
}

/** Multi-turn transcript with prunable tool output for basic-compaction tests. */
function overflowRecoveryTranscript(): MessageWithMetadata[] {
	return [
		{ role: "user", content: "Initial request that should survive" },
		{
			role: "assistant",
			content: [
				{ type: "text", text: "Older assistant explanation" },
				{
					type: "tool_use",
					id: "tool-1",
					name: "read_files",
					input: { file_paths: ["/tmp/example.ts"] },
				},
			],
		},
		{
			role: "user",
			content: [
				{
					type: "tool_result",
					tool_use_id: "tool-1",
					name: "tool",
					content: "tool output that should be removed",
				},
			],
		},
		{ role: "user", content: "Most recent user turn" },
		{
			role: "assistant",
			content: [{ type: "text", text: "Most recent assistant reply" }],
		},
	];
}

/** The compaction produced messages and pruned the marked tool output. */
function assertBasicCompactionResult(
	result: { messages: MessageWithMetadata[] } | undefined,
): void {
	expect(result?.messages).toBeDefined();
	expect(result?.messages.length).toBeGreaterThan(0);
	for (const message of result?.messages ?? []) {
		if (typeof message.content === "string") {
			expect(message.content).not.toContain(
				"tool output that should be removed",
			);
		} else {
			for (const block of message.content) {
				if (block.type === "text") {
					expect(block.text).not.toContain(
						"tool output that should be removed",
					);
				}
			}
		}
	}
}

describe("createTokenEstimator", () => {
	it("does not treat cumulative request metrics as per-message token counts", () => {
		const estimateMessageTokens = createTokenEstimator();
		const message: MessageWithMetadata = {
			role: "assistant",
			content: "short",
			metrics: {
				inputTokens: 100,
				cacheReadTokens: 80,
				outputTokens: 7,
			},
		};

		expect(estimateMessageTokens(message)).toBe(
			Math.ceil(JSON.stringify(message).length / 3),
		);
	});

	it("falls back to serialized character estimation when metrics are incomplete", () => {
		const estimateMessageTokens = createTokenEstimator();
		const message: MessageWithMetadata = {
			role: "assistant",
			content: "short",
			metrics: {
				inputTokens: 12,
			},
		};

		expect(estimateMessageTokens(message)).toBe(
			Math.ceil(JSON.stringify(message).length / 3),
		);
	});

	it("does not bill an image block's base64 payload at CHARS_PER_TOKEN", () => {
		const estimateMessageTokens = createTokenEstimator();
		const base64Data = "A".repeat(90_000);
		const message: MessageWithMetadata = {
			role: "user",
			content: [{ type: "image", data: base64Data, mediaType: "image/png" }],
		};

		const naiveCharBasedEstimate = Math.ceil(base64Data.length / 3);
		expect(estimateMessageTokens(message)).toBeLessThan(
			naiveCharBasedEstimate / 10,
		);
		// Payload length must not move the estimate at all. Fresh objects, since
		// the estimator caches by message reference.
		expect(
			estimateMessageTokens({
				role: "user",
				content: [{ type: "image", data: "A", mediaType: "image/png" }],
			}),
		).toBe(
			estimateMessageTokens({
				role: "user",
				content: [
					{ type: "image", data: "A".repeat(500_000), mediaType: "image/png" },
				],
			}),
		);
	});

	it("does not add a duplicate per-image bonus after JSON.stringify falls back", () => {
		// A BigInt in the message's metadata makes the primary,
		// replacer-driven JSON.stringify throw, so createTokenEstimator
		// falls back to serializeMessage, which already renders images
		// without base64 ("[User image]: mediaType"). The images the
		// replacer counted before the throw must not still add
		// ESTIMATED_TOKENS_PER_IMAGE on top of that fallback text.
		const base64Data = "A".repeat(90_000);
		const imageBlock = {
			type: "image" as const,
			data: base64Data,
			mediaType: "image/png",
		};
		const buildMessage = (imageCount: number): MessageWithMetadata =>
			({
				role: "user",
				content: Array.from({ length: imageCount }, () => imageBlock),
				metadata: { broken: 1n },
			}) as unknown as MessageWithMetadata;

		const estimateMessageTokens = createTokenEstimator();
		const oneImage = estimateMessageTokens(buildMessage(1));
		const twoImages = estimateMessageTokens(buildMessage(2));

		// serializeMessage's fallback text differs by only a short constant
		// line per extra image, not another flat 1600-token bonus.
		expect(twoImages - oneImage).toBeLessThan(50);
	});
});

describe("resolveEffectiveMaxInputTokens", () => {
	it("uses maxInputTokens when it differs from contextWindow", () => {
		expect(
			resolveEffectiveMaxInputTokens({
				maxInputTokens: 200_000,
				contextWindow: 400_000,
			}),
		).toBe(200_000);
	});

	it("caps maxInputTokens at contextWindow", () => {
		expect(
			resolveEffectiveMaxInputTokens({
				maxInputTokens: 500_000,
				contextWindow: 400_000,
			}),
		).toBe(400_000);
	});

	it("keeps maxInputTokens authoritative when it equals contextWindow", () => {
		expect(
			resolveEffectiveMaxInputTokens({
				maxInputTokens: 400_000,
				contextWindow: 400_000,
			}),
		).toBe(400_000);
	});

	it("uses 90 percent of contextWindow when maxTokens is unavailable", () => {
		expect(
			resolveEffectiveMaxInputTokens({
				contextWindow: 400_000,
			}),
		).toBe(360_000);
	});

	it("does not reserve catalog maxTokens when only contextWindow is available", () => {
		const modelInfo = {
			contextWindow: 400_000,
			maxTokens: 128_000,
		};
		expect(resolveEffectiveMaxInputTokens(modelInfo)).toBe(360_000);
	});

	it("keeps maxInputTokens when maxTokens would leave no input budget", () => {
		const modelInfo = {
			maxInputTokens: 200_000,
			contextWindow: 200_000,
			maxTokens: 200_000,
		};
		expect(resolveEffectiveMaxInputTokens(modelInfo)).toBe(200_000);
	});
});

function runForcedBasicCompaction(
	messages: LlmsProviders.Message[],
	targetTokens: number,
): LlmsProviders.Message[] {
	const result = runBasicCompaction({
		context: {
			agentId: "agent-1",
			conversationId: "conv-1",
			parentAgentId: null,
			iteration: 1,
			messages,
			model: {
				id: "mock-model",
				provider: "anthropic",
				info: { id: "mock-model", maxInputTokens: targetTokens },
			},
			mode: "manual",
			budget: {
				request: {
					inputTokens: targetTokens * 2,
					maxInputTokens: targetTokens,
					triggerTokens: targetTokens,
					targetTokens,
					overheadTokens: 0,
					thresholdRatio: 1,
					utilizationRatio: 2,
				},
				messages: {
					inputTokens: targetTokens * 2,
					triggerTokens: targetTokens,
					targetTokens,
				},
			},
		},
		estimateMessageTokens: estimateJsonTokens,
	});
	return result?.messages ?? messages;
}

function assistantToolUseMessage(
	id: string,
	extraContent: LlmsProviders.ContentBlock[] = [],
): LlmsProviders.Message {
	return {
		role: "assistant",
		content: [
			...extraContent,
			{
				type: "tool_use",
				id,
				name: "read_files",
				input: { file_paths: [`/tmp/${id}.ts`] },
			},
		],
	};
}

function assistantMultiToolUseMessage(ids: string[]): LlmsProviders.Message {
	return {
		role: "assistant",
		content: ids.map((id) => ({
			type: "tool_use",
			id,
			name: "read_files",
			input: { file_paths: [`/tmp/${id}.ts`] },
		})),
	};
}

function toolResultMessage(
	id: string,
	content = "tool result",
): LlmsProviders.Message {
	return {
		role: "user",
		content: [
			{
				type: "tool_result",
				tool_use_id: id,
				name: "read_files",
				content,
			},
		],
	};
}

function collectToolPairPresence(messages: LlmsProviders.Message[]): Map<
	string,
	{
		hasResult: boolean;
		hasUse: boolean;
	}
> {
	const presence = new Map<string, { hasResult: boolean; hasUse: boolean }>();
	const ensure = (id: string) => {
		const existing = presence.get(id);
		if (existing) {
			return existing;
		}
		const next = { hasResult: false, hasUse: false };
		presence.set(id, next);
		return next;
	};
	for (const message of messages) {
		if (!Array.isArray(message.content)) {
			continue;
		}
		for (const block of message.content) {
			if (block.type === "tool_use") {
				ensure(block.id).hasUse = true;
			} else if (block.type === "tool_result") {
				ensure(block.tool_use_id).hasResult = true;
			}
		}
	}
	return presence;
}

function expectNoOrphanedToolPairs(messages: LlmsProviders.Message[]): void {
	for (const [id, presence] of collectToolPairPresence(messages)) {
		expect(presence, `tool pair ${id}`).toEqual({
			hasResult: presence.hasUse,
			hasUse: presence.hasResult,
		});
	}
}

describe("createContextCompactionPrepareTurn", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it.each([
		undefined,
		{ id: "custom-model" },
		{ id: "custom-model", maxInputTokens: 0, contextWindow: Number.NaN },
	])("does not auto-compact an unknown input budget (%j)", async (info) => {
		const compact = vi.fn();
		const emitStatusNotice = vi.fn();
		const prepareTurn = createContextCompactionPrepareTurn({
			providerId: "openai-compatible",
			modelId: "custom-model",
			compaction: { enabled: true, compact },
		});
		const messages: MessageWithMetadata[] = [{ role: "user", content: "hi" }];
		const result = await prepareTurn?.({
			agentId: "agent-1",
			conversationId: "conv-1",
			parentAgentId: null,
			iteration: 1,
			abortSignal: new AbortController().signal,
			// Reproduce a startup request exceeding the old guessed threshold.
			systemPrompt: "x".repeat(DEFAULT_MAX_INPUT_TOKENS * 3),
			tools: [],
			messages,
			apiMessages: messages,
			model: { id: "custom-model", provider: "openai-compatible", info },
			emitStatusNotice,
		});

		expect(result).toBeUndefined();
		expect(compact).not.toHaveBeenCalled();
		expect(createHandlerMock).not.toHaveBeenCalled();
		expect(emitStatusNotice).not.toHaveBeenCalled();
	});

	it.each([
		"manual",
		"overflow_recovery",
	] as const)("keeps %s compaction available without model limits", async (mode) => {
		const messages = overflowRecoveryTranscript();
		const compact = vi.fn((_context: CoreCompactionContext) => ({
			messages: [{ role: "user" as const, content: "Compacted" }],
		}));
		const prepareTurn = createContextCompactionPrepareTurn(
			{
				providerId: "openai-compatible",
				modelId: "custom-model",
				compaction: { enabled: true, compact },
			},
			{ mode: mode === "manual" ? "manual" : "auto" },
		);
		const result = await prepareTurn?.({
			agentId: "agent-1",
			conversationId: "conv-1",
			parentAgentId: null,
			iteration: 1,
			abortSignal: new AbortController().signal,
			overflowRecovery: mode === "overflow_recovery",
			systemPrompt: "You are helpful.",
			tools: [],
			messages,
			apiMessages: messages,
			model: { id: "custom-model", provider: "openai-compatible" },
		});

		expect(result?.messages).toEqual([{ role: "user", content: "Compacted" }]);
		expect(compact).toHaveBeenCalledTimes(1);
		expect(compact.mock.calls[0]?.[0]).toMatchObject({
			mode,
			budget: { request: { maxInputTokens: DEFAULT_MAX_INPUT_TOKENS } },
		});
	});

	it.each([
		{ maxInputTokens: 1_000 },
		{ contextWindow: 1_000 },
	])("auto-compacts a custom model with configured limits (%j)", async (limits) => {
		const compact = vi.fn((_context: CoreCompactionContext) => ({
			messages: [{ role: "user" as const, content: "Compacted" }],
		}));
		const prepareTurn = createContextCompactionPrepareTurn({
			providerId: "openai-compatible",
			modelId: "custom-model",
			compaction: { enabled: true, compact },
		});
		const messages: MessageWithMetadata[] = [
			{ role: "user", content: "x".repeat(3_000) },
		];
		const result = await prepareTurn?.({
			agentId: "agent-1",
			conversationId: "conv-1",
			parentAgentId: null,
			iteration: 1,
			abortSignal: new AbortController().signal,
			systemPrompt: "You are helpful.",
			tools: [],
			messages,
			apiMessages: messages,
			model: {
				id: "custom-model",
				provider: "openai-compatible",
				info: { id: "custom-model", ...limits },
			},
		});

		expect(compact).toHaveBeenCalledTimes(1);
		expect(result?.messages).toEqual([{ role: "user", content: "Compacted" }]);
	});

	it("truncates text-block tool results when serializing compaction input", () => {
		const longToolOutput = "x".repeat(TOOL_RESULT_CHAR_LIMIT + 100);

		const serializedStringResult = serializeMessage({
			role: "user",
			content: [
				{
					type: "tool_result",
					tool_use_id: "tool-1",
					name: "tool",
					content: longToolOutput,
				},
			],
		});
		const serializedTextBlockResult = serializeMessage({
			role: "user",
			content: [
				{
					type: "tool_result",
					tool_use_id: "tool-1",
					name: "tool",
					content: [{ type: "text", text: longToolOutput }],
				},
			],
		});

		expect(serializedTextBlockResult).toBe(serializedStringResult);
		expect(serializedTextBlockResult).toContain(`...[truncated 100 chars]`);
		expect(serializedTextBlockResult.length).toBeLessThan(
			longToolOutput.length,
		);
	});

	it("keeps structured tool results when serializing compaction input", () => {
		const omittedTail = "TAIL_SHOULD_NOT_SURVIVE_TRUNCATION";
		const longOutput = "y".repeat(TOOL_RESULT_CHAR_LIMIT + 100) + omittedTail;
		const serialized = serializeMessage({
			role: "user",
			content: [
				{
					type: "tool_result",
					tool_use_id: "tool-1",
					name: "run_commands",
					content: [
						{ query: "ls /repo", result: "README.md\nsrc\n", success: true },
						{ query: "cat big.log", result: longOutput, success: true },
					] as unknown as LlmsProviders.ToolResultContent["content"],
				},
			],
		});

		expect(serialized).toContain('"query":"ls /repo"');
		expect(serialized).toContain("README.md\\nsrc\\n");
		expect(serialized).toContain('"query":"cat big.log"');
		expect(serialized).toContain("...[truncated ");
		expect(serialized).not.toContain(omittedTail);
	});

	it("omits nested image payloads from structured tool results", () => {
		const imagePayload = "IMAGE_PAYLOAD_SHOULD_NOT_SURVIVE";
		const serialized = serializeMessage({
			role: "user",
			content: [
				{
					type: "tool_result",
					tool_use_id: "tool-1",
					name: "read_files",
					content: [
						{
							query: "/repo/screenshot.png",
							result: [
								{ type: "text", text: "Successfully read image" },
								{ type: "image", data: imagePayload, mediaType: "image/png" },
							],
							success: true,
						},
					] as unknown as LlmsProviders.ToolResultContent["content"],
				},
			],
		});

		expect(serialized).toContain('"query":"/repo/screenshot.png"');
		expect(serialized).toContain('"mediaType":"image/png"');
		expect(serialized).not.toContain(imagePayload);
	});

	it("returns no result when the transcript has no typed user prompt", () => {
		// The whole-history fold anchors on typed user prompts; a transcript
		// of pure tool traffic has nothing to fold around.
		const omittedTail = "TAIL_SHOULD_NOT_SURVIVE_BASIC_COMPACTION";
		const longToolOutput =
			"x".repeat(TOOL_RESULT_CHAR_LIMIT + 5_000) + omittedTail;
		const result = runBasicCompaction({
			context: {
				agentId: "agent-1",
				conversationId: "conv-1",
				parentAgentId: null,
				iteration: 1,
				messages: [
					{
						role: "assistant",
						content: [
							{
								type: "tool_use",
								id: "tool-custom",
								name: "custom_reporter",
								input: {},
							},
						],
					},
					{
						role: "user",
						content: [
							{
								type: "tool_result",
								tool_use_id: "tool-custom",
								name: "tool",
								content: [{ type: "text", text: longToolOutput }],
							},
						],
					},
				],
				model: {
					id: "mock-model",
					provider: "anthropic",
					info: { id: "mock-model", maxInputTokens: 100_000 },
				},
				mode: "manual",
				budget: {
					request: {
						inputTokens: 10_000,
						maxInputTokens: 100_000,
						triggerTokens: 100_000,
						targetTokens: 100_000,
						overheadTokens: 0,
						thresholdRatio: 1,
						utilizationRatio: 0.1,
					},
					messages: {
						inputTokens: 10_000,
						triggerTokens: 100_000,
						targetTokens: 100_000,
					},
				},
			},
			estimateMessageTokens: createTokenEstimator(),
		});

		expect(result).toBeUndefined();
	});

	it("drops the latest turn's tool pair atomically when over budget", () => {
		// The whole history is compactable — there is no protected latest
		// turn. A fresh tool pair that does not fit the budget is removed
		// with both halves together, never split.
		const messages: LlmsProviders.Message[] = [
			{ role: "user", content: "Read the file" },
			assistantToolUseMessage("tool-a"),
			toolResultMessage("tool-a", "a".repeat(1_000)),
		];
		const targetTokens =
			totalJsonTokens(messages) - estimateJsonTokens(messages[2]) + 10;

		const compacted = runForcedBasicCompaction(messages, targetTokens);

		expectNoOrphanedToolPairs(compacted);
		expect(collectToolPairPresence(compacted).get("tool-a")).toBeUndefined();
		expect(compacted).toEqual([
			{
				role: "user",
				content: "Read the file",
				metadata: {
					kind: "compaction",
					reason: "manual_compaction",
					displayRole: "system",
					messagesRemoved: 2,
					userRunSpan: 1,
				},
			},
		]);
	});

	it("removes older tool pairs atomically while preserving a newer pair", () => {
		const messages: LlmsProviders.Message[] = [
			{ role: "user", content: "Read the files" },
			assistantToolUseMessage("tool-a"),
			toolResultMessage("tool-a", "a".repeat(1_000)),
			{ role: "user", content: "Read the latest file" },
			assistantToolUseMessage("tool-b"),
			toolResultMessage("tool-b", "latest result"),
		];
		const targetTokens =
			totalJsonTokens(messages) -
			estimateJsonTokens(messages[1]) -
			estimateJsonTokens(messages[2]) +
			10;

		const compacted = runForcedBasicCompaction(messages, targetTokens);
		const pairs = collectToolPairPresence(compacted);

		expectNoOrphanedToolPairs(compacted);
		expect(pairs.get("tool-a")).toBeUndefined();
		expect(JSON.stringify(compacted)).toContain("Read the latest file");
	});

	it("may drop the latest completed tool pair under aggressive basic compaction", () => {
		const messages: LlmsProviders.Message[] = [
			{ role: "user", content: "Read the files" },
			assistantToolUseMessage("tool-a"),
			toolResultMessage("tool-a", "a".repeat(1_000)),
			{ role: "user", content: "Read the latest file" },
			assistantToolUseMessage("tool-b"),
			toolResultMessage("tool-b", "b".repeat(1_000)),
		];

		const compacted = runForcedBasicCompaction(messages, 1);
		const pairs = collectToolPairPresence(compacted);

		expectNoOrphanedToolPairs(compacted);
		expect(pairs.get("tool-a")).toBeUndefined();
		expect(pairs.get("tool-b")).toBeUndefined();
		expect(JSON.stringify(compacted)).toContain("Read the latest file");
	});

	it("treats multi-tool assistant turns as one atomic group in basic compaction", () => {
		const messages: LlmsProviders.Message[] = [
			{ role: "user", content: "Read both old files" },
			assistantMultiToolUseMessage(["tool-a", "tool-b"]),
			toolResultMessage("tool-a", "a".repeat(1_000)),
			toolResultMessage("tool-b", "b".repeat(1_000)),
			{ role: "user", content: "Now continue" },
		];
		const targetTokens =
			totalJsonTokens(messages) - estimateJsonTokens(messages[2]) + 10;

		const compacted = runForcedBasicCompaction(messages, targetTokens);

		expectNoOrphanedToolPairs(compacted);
		expect(collectToolPairPresence(compacted).size).toBe(0);
	});

	it("removes matching tool results when basic compaction removes an assistant tool use", () => {
		const messages: LlmsProviders.Message[] = [
			{ role: "user", content: "Read and continue" },
			assistantToolUseMessage("tool-a", [
				{ type: "text", text: "large assistant context ".repeat(100) },
			]),
			toolResultMessage("tool-a", "short result"),
			{ role: "user", content: "Latest user turn" },
			{ role: "assistant", content: "latest assistant response" },
		];
		const targetTokens =
			totalJsonTokens(messages) - estimateJsonTokens(messages[1]) + 10;

		const compacted = runForcedBasicCompaction(messages, targetTokens);

		expectNoOrphanedToolPairs(compacted);
		expect(collectToolPairPresence(compacted).get("tool-a")).toBeUndefined();
	});

	it("preserves the latest typed user prompt without requiring completed tool work", () => {
		const messages: LlmsProviders.Message[] = [
			{ role: "user", content: "Old request" },
			{ role: "assistant", content: "Old answer that can be compacted" },
			{ role: "user", content: "Read the latest file" },
			assistantToolUseMessage("tool-a"),
			toolResultMessage("tool-a", "latest result"),
		];

		const compacted = runForcedBasicCompaction(messages, 1);

		// Adjacent typed user messages left behind by the removals merge
		// into a single user message carrying the compaction metadata.
		expect(compacted).toEqual([
			{
				role: "user",
				content: [
					{ type: "text", text: "Old request" },
					{ type: "text", text: "Read the latest file" },
				],
				metadata: {
					kind: "compaction",
					reason: "manual_compaction",
					displayRole: "system",
					messagesRemoved: 4,
					userRunSpan: 2,
				},
			},
		]);
		expectNoOrphanedToolPairs(compacted);
	});

	it("bridges merged user turns with dropped-work summaries and drops stale metrics", () => {
		const grepCommand =
			'grep -rn "sidebarItem\\|sidebarText\\|sidebar:\\|variant" /repo/webview/components/ui/button.tsx --include "*.tsx" --color=never';
		const editorDiff = JSON.stringify({
			query: "edit:/repo/webview/components/agent-sidebar.tsx",
			result:
				"Edited /repo/webview/components/agent-sidebar.tsx\n```diff\n-467: \told\n+467: \tnew\n-479: \tolder\n+479: \tnewer\n```",
		});
		const messages: MessageWithMetadata[] = [
			{
				id: "u1",
				role: "user",
				content: [
					{ type: "text", text: "request one" },
					{
						type: "file",
						path: "/repo/webview/components/agent-sidebar.tsx",
						content: "x".repeat(5_000),
					},
				],
			},
			{
				id: "a1",
				role: "assistant",
				metrics: { inputTokens: 100, outputTokens: 10, cost: 0.25 },
				content: [
					{
						type: "tool_use",
						id: "tool-edit",
						name: "editor",
						input: {
							path: "/repo/webview/components/agent-sidebar.tsx",
							old_text: "a",
							new_text: "b",
						},
					},
				],
			},
			{
				id: "t1",
				role: "user",
				content: [
					{
						type: "tool_result",
						tool_use_id: "tool-edit",
						name: "editor",
						content: editorDiff,
					},
				],
			},
			{
				id: "a2",
				role: "assistant",
				content: [
					{
						type: "tool_use",
						id: "tool-read",
						name: "read_files",
						input: {
							files: [
								{
									path: "/repo/webview/components/agent-sidebar.tsx",
									start_line: 462,
									end_line: 480,
								},
							],
						},
					},
				],
			},
			{
				id: "t2",
				role: "user",
				content: [
					{
						type: "tool_result",
						tool_use_id: "tool-read",
						name: "read_files",
						content: "462 | ...",
					},
				],
			},
			{ id: "a3", role: "assistant", content: "Done with the first request." },
			{
				id: "u2",
				role: "user",
				content: [{ type: "text", text: "request two" }],
			},
			{
				id: "a4",
				role: "assistant",
				content: [
					{
						type: "tool_use",
						id: "tool-grep",
						name: "run_commands",
						input: { commands: [grepCommand] },
					},
				],
			},
			{
				id: "t3",
				role: "user",
				content: [
					{
						type: "tool_result",
						tool_use_id: "tool-grep",
						name: "run_commands",
						content: "button.tsx:12: ...",
					},
				],
			},
			{ id: "a5", role: "assistant", content: "Done with the second request." },
			{
				id: "u3",
				role: "user",
				content: [{ type: "text", text: "request three" }],
			},
			{
				id: "a6",
				role: "assistant",
				metrics: {
					inputTokens: 500,
					outputTokens: 20,
					cacheReadTokens: 400,
					cacheWriteTokens: 0,
					cost: 0.5,
				},
				content: "Final answer for request three.",
			},
		];
		// Roomy budget: typed prompts, each turn's concluding assistant
		// answer, and the latest turn's messages all fit.
		const targetTokens =
			estimateJsonTokens(messages[0]) +
			estimateJsonTokens(messages[6]) +
			estimateJsonTokens(messages[10]) +
			estimateJsonTokens(messages[5]) +
			estimateJsonTokens(messages[9]) +
			estimateJsonTokens(messages[11]) +
			200;

		const compacted = runForcedBasicCompaction(
			messages,
			targetTokens,
		) as MessageWithMetadata[];

		// Typed prompts survive; each older turn keeps its concluding
		// assistant answer as a real message; the latest turn's tail (the
		// final answer) is preserved verbatim.
		expect(compacted.map((message) => message.id)).toEqual([
			"u1",
			"a3",
			"u2",
			"a5",
			"u3",
			"a6",
		]);
		const first = compacted[0];
		expect(first.role).toBe("user");
		const texts = (Array.isArray(first.content) ? first.content : []).map(
			(block) => (block.type === "text" ? block.text : `[${block.type}]`),
		);
		// request text plus the dropped-work summary for its turn's tool work
		expect(texts).toHaveLength(2);
		expect(texts[0]).toBe("request one");
		expect(texts[1]).toContain("<SYSTEM_NOTICE>");
		expect(texts[1]).toContain(
			"Files read:\n/repo/webview/components/agent-sidebar.tsx:462-480",
		);
		expect(texts[1]).toContain(
			"Files edited:\n/repo/webview/components/agent-sidebar.tsx:467-479",
		);
		// Kept assistant answers are not duplicated into the summaries.
		expect(JSON.stringify(compacted)).not.toContain("Your recent responses");
		expect(compacted[1].content).toBe("Done with the first request.");
		const secondTexts = (
			Array.isArray(compacted[2].content) ? compacted[2].content : []
		).map((block) => (block.type === "text" ? block.text : `[${block.type}]`));
		expect(secondTexts[0]).toBe("request two");
		expect(secondTexts[1]).toContain("Commands ran:\ngrep -rn");
		// Long commands are truncated to 100 chars with a trailing ellipsis.
		expect(secondTexts[1]).not.toContain("--color=never");
		expect(secondTexts[1]).toContain("...");
		expect(compacted[5].content).toBe("Final answer for request three.");
		// Stale attached file contents are dropped from merged turns.
		expect(JSON.stringify(compacted)).not.toContain('"type":"file"');
		// Token metrics no longer add up after compaction and are dropped;
		// the aggregate survives on the compaction message's metadata.
		expect(JSON.stringify(compacted)).not.toContain('"metrics"');
		expect(first.metadata).toEqual({
			kind: "compaction",
			reason: "manual_compaction",
			displayRole: "system",
			messagesRemoved: 6,
			userRunSpan: 1,
			usageBefore: {
				inputTokens: 600,
				outputTokens: 30,
				cacheReadTokens: 400,
				cacheWriteTokens: 0,
				cost: 0.75,
			},
		});
	});

	it("keeps the newest messages of the latest turn and drops only the oldest", () => {
		const bigResult = "x".repeat(3_000);
		const messages: MessageWithMetadata[] = [
			{ id: "u1", role: "user", content: "do the thing" },
			{
				id: "a1",
				role: "assistant",
				content: [
					{
						type: "tool_use",
						id: "pair-1",
						name: "read_files",
						input: { file_paths: ["/tmp/one.ts"] },
					},
				],
			},
			{
				id: "t1",
				role: "user",
				content: [
					{
						type: "tool_result",
						tool_use_id: "pair-1",
						name: "read_files",
						content: bigResult,
					},
				],
			},
			{
				id: "a2",
				role: "assistant",
				content: [
					{
						type: "tool_use",
						id: "pair-2",
						name: "read_files",
						input: { file_paths: ["/tmp/two.ts"] },
					},
				],
			},
			{
				id: "t2",
				role: "user",
				content: [
					{
						type: "tool_result",
						tool_use_id: "pair-2",
						name: "read_files",
						content: "small result",
					},
				],
			},
			{ id: "a3", role: "assistant", content: "Done with the thing." },
		];
		// Room for the typed prompt plus the newest pair and final answer,
		// but not the big first pair.
		const targetTokens =
			estimateJsonTokens(messages[0]) +
			estimateJsonTokens(messages[3]) +
			estimateJsonTokens(messages[4]) +
			estimateJsonTokens(messages[5]) +
			150;

		const compacted = runForcedBasicCompaction(
			messages,
			targetTokens,
		) as MessageWithMetadata[];

		expect(compacted.map((message) => message.id)).toEqual([
			"u1",
			"a2",
			"t2",
			"a3",
		]);
		expectNoOrphanedToolPairs(compacted);
		const pairs = collectToolPairPresence(compacted);
		expect(pairs.get("pair-2")).toEqual({ hasResult: true, hasUse: true });
		expect(pairs.get("pair-1")).toBeUndefined();
		// The dropped oldest pair is summarized onto the typed prompt.
		const firstTexts = (
			Array.isArray(compacted[0].content) ? compacted[0].content : []
		).map((block) => (block.type === "text" ? block.text : ""));
		expect(firstTexts[1]).toContain("Files read:\n/tmp/one.ts");
		expect(firstTexts[1]).not.toContain("/tmp/two.ts");

		// Tighter budget cutting inside the newest pair: the kept suffix
		// snaps forward to the next assistant message so the pair is never
		// split.
		const tightTarget =
			estimateJsonTokens(messages[0]) +
			estimateJsonTokens(messages[4]) +
			estimateJsonTokens(messages[5]) +
			100;
		const snapped = runForcedBasicCompaction(
			messages,
			tightTarget,
		) as MessageWithMetadata[];
		expect(snapped.map((message) => message.id)).toEqual(["u1", "a3"]);
		expectNoOrphanedToolPairs(snapped);
	});

	it("does not re-fold the output of an earlier compaction", () => {
		const firstPassMessages: MessageWithMetadata[] = [
			{ id: "u1", role: "user", content: "set up the feature" },
			{
				id: "a1",
				role: "assistant",
				content: [
					{
						type: "tool_use",
						id: "pair-a",
						name: "read_files",
						input: { file_paths: ["/tmp/a.ts"] },
					},
				],
			},
			{
				id: "t1",
				role: "user",
				content: [
					{
						type: "tool_result",
						tool_use_id: "pair-a",
						name: "read_files",
						content: "a".repeat(600),
					},
				],
			},
			{
				id: "a2",
				role: "assistant",
				content: "Feature is set up.",
				metrics: { inputTokens: 100, outputTokens: 10, cost: 0.25 },
			},
			{ id: "u2", role: "user", content: "now polish it" },
			{
				id: "a3",
				role: "assistant",
				content: "Polished.",
				metrics: { inputTokens: 200, outputTokens: 20, cost: 0.5 },
			},
		];
		const firstTarget = totalJsonTokens(firstPassMessages) + 300;
		const firstPass = runForcedBasicCompaction(
			firstPassMessages,
			firstTarget,
		) as MessageWithMetadata[];

		expect(firstPass.map((message) => message.id)).toEqual([
			"u1",
			"a2",
			"u2",
			"a3",
		]);
		// Survivors of the fold are frozen for later passes.
		expect(firstPass[1].metadata).toMatchObject({ compaction: "preserved" });
		expect(firstPass[3].metadata).toMatchObject({ compaction: "preserved" });
		expect(firstPass[0].metadata).toMatchObject({
			kind: "compaction",
			messagesRemoved: 2,
			usageBefore: {
				inputTokens: 300,
				outputTokens: 30,
				cost: 0.75,
			},
		});

		// The session continues: a new turn lands after the compacted state.
		const secondPassMessages: MessageWithMetadata[] = [
			...firstPass,
			{ id: "u3", role: "user", content: "add tests" },
			{
				id: "b1",
				role: "assistant",
				content: [
					{
						type: "tool_use",
						id: "pair-b",
						name: "read_files",
						input: { file_paths: ["/tmp/b.ts"] },
					},
				],
			},
			{
				id: "t2",
				role: "user",
				content: [
					{
						type: "tool_result",
						tool_use_id: "pair-b",
						name: "read_files",
						content: "b".repeat(3_000),
					},
				],
			},
			{
				id: "b3",
				role: "assistant",
				content: "Tests added.",
				metrics: { inputTokens: 50, outputTokens: 5, cost: 0.25 },
			},
		];
		// Room for everything except the new turn's big tool pair.
		const secondTarget =
			totalJsonTokens(firstPass as LlmsProviders.Message[]) +
			estimateJsonTokens(secondPassMessages[4]) +
			estimateJsonTokens(secondPassMessages[7]) +
			250;
		const secondPass = runForcedBasicCompaction(
			secondPassMessages,
			secondTarget,
		) as MessageWithMetadata[];

		expect(secondPass.map((message) => message.id)).toEqual([
			"u1",
			"a2",
			"u2",
			"a3",
			"u3",
			"b3",
		]);
		// The earlier compaction's output is untouched: same answers, no
		// stacked summary blocks on the already-folded prompts.
		expect(secondPass[1]).toEqual(firstPass[1]);
		expect(secondPass[3]).toEqual(firstPass[3]);
		expect(secondPass[2]).toEqual(firstPass[2]);
		const firstPromptBlocks = Array.isArray(secondPass[0].content)
			? secondPass[0].content
			: [];
		expect(
			firstPromptBlocks.filter(
				(block) =>
					block.type === "text" && block.text.includes("<SYSTEM_NOTICE>"),
			),
		).toHaveLength(1);
		// Only the new turn was folded; its dropped pair is summarized onto
		// the new prompt.
		const newPromptBlocks = Array.isArray(secondPass[4].content)
			? secondPass[4].content
			: [];
		const newSummary = newPromptBlocks.find(
			(block) =>
				block.type === "text" && block.text.includes("<SYSTEM_NOTICE>"),
		);
		expect(
			newSummary && newSummary.type === "text" ? newSummary.text : "",
		).toContain("Files read:\n/tmp/b.ts");
		expect(secondPass[5].metadata).toMatchObject({ compaction: "preserved" });
		// Stats accumulate across passes instead of being overwritten.
		expect(secondPass[0].metadata).toMatchObject({
			kind: "compaction",
			messagesRemoved: 4,
			usageBefore: {
				inputTokens: 350,
				outputTokens: 35,
				cost: 1.0,
			},
		});
	});

	it("budgets the complete basic compaction output including the latest turn", () => {
		const messages: LlmsProviders.Message[] = [
			{ role: "user", content: "original task" },
			{ role: "assistant", content: "old assistant " + "x".repeat(10_000) },
			{ role: "user", content: "latest typed prompt" },
			assistantToolUseMessage("tool-live"),
			toolResultMessage("tool-live", "live result " + "y".repeat(10_000)),
		];

		const compacted = runForcedBasicCompaction(messages, 700);

		expect(totalJsonTokens(compacted)).toBeLessThanOrEqual(700);
		expect(JSON.stringify(compacted)).toContain("latest typed prompt");
		expectNoOrphanedToolPairs(compacted);
	});

	it("does not compact a single typed user message", () => {
		const messages: LlmsProviders.Message[] = [
			{ role: "user", content: "Only current request" },
		];

		const compacted = runForcedBasicCompaction(messages, 1);

		expect(compacted).toBe(messages);
	});

	it("does not truncate a shallow first task prompt below the trigger for high-output models", async () => {
		const prepareTurn = createContextCompactionPrepareTurn({
			providerId: "openrouter",
			modelId: "minimax/minimax-m3",
			providerConfig: {
				providerId: "openrouter",
				modelId: "minimax/minimax-m3",
			} as LlmsProviders.ProviderConfig,
			compaction: {
				enabled: true,
				strategy: "basic",
			},
			logger: undefined,
		});
		const task =
			'<user_input mode="act">Create /app/filter.py that removes JavaScript from HTML files. ' +
			"Keep this task prompt intact. ".repeat(25) +
			"</user_input>";
		const messages: LlmsProviders.Message[] = [
			{ role: "user", content: task },
			{ role: "assistant", content: "old assistant context ".repeat(500) },
			{ role: "user", content: "Continue" },
		];

		const result = await prepareTurn?.({
			agentId: "agent-1",
			conversationId: "conv-1",
			parentAgentId: null,
			iteration: 1,
			abortSignal: new AbortController().signal,
			systemPrompt: "You are helpful.",
			tools: [],
			messages,
			apiMessages: messages,
			model: {
				id: "minimax/minimax-m3",
				provider: "openrouter",
				info: {
					id: "minimax/minimax-m3",
					maxInputTokens: 1_000,
					maxTokens: 950,
				},
			},
		});

		// The task prompt and the follow-up merge into one user message; the
		// task text itself must survive verbatim, not truncated.
		const firstContent = result?.messages?.[0]?.content;
		const firstText =
			Array.isArray(firstContent) && firstContent[0]?.type === "text"
				? firstContent[0].text
				: firstContent;
		expect(firstText).toBe(task);
		expect(JSON.stringify(result?.messages)).toContain("Create /app/filter.py");
		expect(JSON.stringify(result?.messages)).not.toContain("<user_input\n...");
	});

	describe("provider-reported input tokens", () => {
		const systemPrompt = "You are helpful.";
		/** Transcript with prunable assistant context and a typed user prompt. */
		const transcript = (): LlmsProviders.Message[] => [
			{ role: "user", content: "<user_input>original task</user_input>" },
			{ role: "assistant", content: "older assistant context ".repeat(400) },
			{ role: "user", content: "Continue" },
		];
		const estimate = () =>
			estimateRequestInputTokens({
				systemPrompt,
				messages: transcript(),
				tools: [],
			});

		/**
		 * Runs basic compaction against a budget expressed as a multiple of the
		 * character estimate, so the trigger arithmetic stays readable.
		 * Returns undefined when the pipeline declined to compact.
		 */
		const run = async (opts: {
			maxInputTokensMultiple: number;
			previousRequestInputTokens?: number;
		}) => {
			const messages = transcript();
			const maxInputTokens = Math.ceil(
				(estimate() * opts.maxInputTokensMultiple) / COMPACTION_TRIGGER_RATIO,
			);
			const prepareTurn = createContextCompactionPrepareTurn({
				providerId: "openrouter",
				modelId: "test/model",
				providerConfig: {
					providerId: "openrouter",
					modelId: "test/model",
				} as LlmsProviders.ProviderConfig,
				compaction: { enabled: true, strategy: "basic" },
				logger: undefined,
			});
			return await prepareTurn?.({
				agentId: "agent-1",
				conversationId: "conv-1",
				parentAgentId: null,
				iteration: 1,
				abortSignal: new AbortController().signal,
				systemPrompt,
				tools: [],
				messages,
				apiMessages: messages,
				previousRequestInputTokens: opts.previousRequestInputTokens,
				model: {
					id: "test/model",
					provider: "openrouter",
					info: { id: "test/model", maxInputTokens },
				},
			});
		};

		it("leaves the transcript alone when the estimate sits under the trigger", async () => {
			// Budget is 1.05x the estimate, so nothing should compact.
			await expect(
				run({ maxInputTokensMultiple: 1.05 }),
			).resolves.toBeUndefined();
		});

		it("compacts when the provider's actual count crosses a trigger the estimate does not", async () => {
			// Same under-the-trigger estimate, but the provider reports that the
			// PREVIOUS (smaller) request already consumed more than the estimate
			// claims the current one does — the estimator is under-counting.
			// 1.5x sits comfortably past the 1.05x trigger; a count right at the
			// multiple would only cross it by rounding.
			const result = await run({
				maxInputTokensMultiple: 1.05,
				previousRequestInputTokens: Math.ceil(estimate() * 1.5),
			});
			expect(result).toBeDefined();
			// The retention target must tighten with the trigger, not stay on the
			// unscaled budget, so the compacted output is genuinely smaller.
			expect(JSON.stringify(result?.messages).length).toBeLessThan(
				JSON.stringify(transcript()).length,
			);
			expect(JSON.stringify(result?.messages)).toContain("original task");
		});

		it("ignores a provider count that agrees with or undercuts the estimate", async () => {
			// Well-estimated models must keep their existing behavior: a count at or
			// below the estimate cannot loosen or tighten the budget.
			await expect(
				run({
					maxInputTokensMultiple: 1.05,
					previousRequestInputTokens: Math.floor(estimate() * 0.5),
				}),
			).resolves.toBeUndefined();
		});

		it("caps how far a provider count may tighten the budget", async () => {
			// An absurd count (100x the estimate) against a budget 10x the estimate.
			// Uncapped this would collapse the trigger to a tenth of the estimate and
			// compact; the cap keeps the trigger at 10x/4 = 2.5x the estimate.
			expect(MAX_INPUT_UNDERESTIMATE_FACTOR).toBeLessThan(10);
			await expect(
				run({
					maxInputTokensMultiple: 10,
					previousRequestInputTokens: estimate() * 100,
				}),
			).resolves.toBeUndefined();
		});
	});

	it("can truncate an oversized first task prompt when it exceeds the trigger", () => {
		const oversizedPrompt = "<user_input>".repeat(500);
		const messages: LlmsProviders.Message[] = [
			{ role: "user", content: oversizedPrompt },
			{ role: "assistant", content: "old assistant context ".repeat(500) },
			{ role: "user", content: "current turn" },
		];

		const compacted = runBasicCompaction({
			context: {
				agentId: "agent-1",
				conversationId: "conv-1",
				parentAgentId: null,
				iteration: 1,
				messages,
				model: {
					id: "mock-model",
					provider: "openrouter",
					info: { id: "mock-model", maxInputTokens: 1_000 },
				},
				mode: "manual",
				budget: {
					request: {
						inputTokens: 2_000,
						maxInputTokens: 1_000,
						triggerTokens: 900,
						targetTokens: 100,
						overheadTokens: 0,
						thresholdRatio: 0.9,
						utilizationRatio: 2,
					},
					messages: {
						inputTokens: 2_000,
						triggerTokens: 900,
						targetTokens: 100,
					},
				},
			},
			estimateMessageTokens: estimateJsonTokens,
		});

		expect(compacted?.messages[0]?.content).not.toBe(oversizedPrompt);
		const mergedContent = compacted?.messages[0]?.content;
		const mergedText = Array.isArray(mergedContent)
			? mergedContent
					.map((block) => (block.type === "text" ? block.text : ""))
					.join("\n")
			: String(mergedContent);
		expect(mergedText).toContain("\n...");
	});

	it("does not add unsupported max output tokens to Codex OAuth summarizer requests", () => {
		const codexConfig = resolveSummarizerConfig({
			activeProviderConfig: {
				providerId: "openai-codex",
				modelId: "gpt-5.4",
				maxOutputTokens: 16_000,
			},
		});
		const anthropicConfig = resolveSummarizerConfig({
			activeProviderConfig: {
				providerId: "anthropic",
				modelId: "claude-sonnet",
			},
		});

		expect(codexConfig).not.toHaveProperty("maxOutputTokens");
		expect(codexConfig.preferThinkingOff).toBe(true);
		expect(codexConfig).not.toHaveProperty("thinking");
		expect(anthropicConfig.maxOutputTokens).toBe(8_192);
	});

	it("asks for thinking off while keeping the session's own reasoning settings", () => {
		const fromLevel = resolveSummarizerConfig({
			activeProviderConfig: {
				providerId: "openai-compatible",
				modelId: "gpt-6-astra",
				thinking: true,
				reasoningEffort: "high",
			},
		});
		expect(fromLevel).toMatchObject({
			thinking: true,
			reasoningEffort: "high",
			preferThinkingOff: true,
		});

		const fromDisable = resolveSummarizerConfig({
			activeProviderConfig: {
				providerId: "openai-compatible",
				modelId: "gpt-6-astra",
				thinking: false,
			},
		});
		expect(fromDisable).toMatchObject({
			thinking: false,
			preferThinkingOff: true,
		});
	});

	it("resolves the summarizer output budget from explicit config, else the default clamped by model metadata", () => {
		// An explicit value is user/product intent and wins as-is (the gateway
		// still clamps against model limits and remaining context per request).
		const explicitWins = resolveSummarizerConfig({
			activeProviderConfig: {
				providerId: "openai",
				modelId: "local-model",
				maxOutputTokens: 16_000,
				modelInfo: { id: "local-model", maxTokens: 8_000 },
			} as LlmsProviders.ProviderConfig,
		});
		expect(explicitWins.maxOutputTokens).toBe(16_000);

		// Model metadata is reported capability, not a request default: it only
		// ever lowers the default, never raises it.
		const clampedByModelInfo = resolveSummarizerConfig({
			activeProviderConfig: {
				providerId: "openai",
				modelId: "local-model",
				modelInfo: { id: "local-model", maxTokens: 2_000 },
			} as LlmsProviders.ProviderConfig,
		});
		expect(clampedByModelInfo.maxOutputTokens).toBe(2_000);

		const notRaisedByModelInfo = resolveSummarizerConfig({
			activeProviderConfig: {
				providerId: "openai",
				modelId: "local-model",
				modelInfo: { id: "local-model", maxTokens: 64_000 },
			} as LlmsProviders.ProviderConfig,
		});
		expect(notRaisedByModelInfo.maxOutputTokens).toBe(8_192);

		const clampedByKnownModels = resolveSummarizerConfig({
			activeProviderConfig: {
				providerId: "openai",
				modelId: "local-model",
				knownModels: {
					"local-model": { id: "local-model", maxTokens: 3_000 },
				},
			} as LlmsProviders.ProviderConfig,
		});
		expect(clampedByKnownModels.maxOutputTokens).toBe(3_000);

		const fromDefault = resolveSummarizerConfig({
			activeProviderConfig: {
				providerId: "openai",
				modelId: "local-model",
			} as LlmsProviders.ProviderConfig,
		});
		expect(fromDefault.maxOutputTokens).toBe(8_192);
	});

	it("clamps an explicit summarizer's default budget by its own model info but lets its explicit value win", () => {
		const clamped = resolveSummarizerConfig({
			activeProviderConfig: {
				providerId: "anthropic",
				modelId: "primary-model",
			} as LlmsProviders.ProviderConfig,
			summarizer: {
				providerId: "openai",
				modelId: "small-summary",
				modelInfo: { id: "small-summary", maxTokens: 2_000 },
			},
		});
		expect(clamped.maxOutputTokens).toBe(2_000);

		const explicitWins = resolveSummarizerConfig({
			activeProviderConfig: {
				providerId: "anthropic",
				modelId: "primary-model",
			} as LlmsProviders.ProviderConfig,
			summarizer: {
				providerId: "openai",
				modelId: "small-summary",
				modelInfo: { id: "small-summary", maxTokens: 2_000 },
				maxOutputTokens: 6_000,
			},
		});
		expect(explicitWins.maxOutputTokens).toBe(6_000);
	});

	it("skips with a diagnostic warning when the summarizer only produced reasoning output", async () => {
		// Repro for CLINE-2911: a reasoning model can spend the entire output
		// budget thinking. Reasoning chunks are discarded, so no summary text
		// arrives and compaction is skipped — that skip must be diagnosable.
		const logger = { debug: vi.fn(), log: vi.fn() };
		const emitStatusNotice = vi.fn();
		createHandlerMock.mockReturnValue({
			createMessage: vi.fn(() =>
				streamChunks([
					{
						type: "reasoning",
						id: "summary-think",
						reasoning: "thinking about the summary...",
					},
					{
						type: "done",
						id: "summary-think",
						success: true,
						incompleteReason: "max_output_tokens",
					},
				]),
			),
		});

		const prepareTurn = createContextCompactionPrepareTurn({
			providerId: "openai",
			modelId: "local-reasoner",
			providerConfig: {
				providerId: "openai",
				modelId: "local-reasoner",
			} as LlmsProviders.ProviderConfig,
			compaction: {
				enabled: true,
				strategy: "agentic",
				preserveRecentTokens: 1,
			},
			logger,
		});

		const result = await prepareTurn?.({
			agentId: "agent-1",
			conversationId: "conv-1",
			parentAgentId: null,
			iteration: 1,
			abortSignal: new AbortController().signal,
			systemPrompt: "You are helpful.",
			tools: [],
			messages: [
				{ role: "user", content: "Old turn" },
				{ role: "assistant", content: "Old answer" },
				{ role: "user", content: "Latest turn" },
				{ role: "assistant", content: "Latest answer" },
			],
			apiMessages: [
				{ role: "user", content: "Old turn" },
				{ role: "assistant", content: "Old answer" },
				{ role: "user", content: "Latest turn" },
				{ role: "assistant", content: "Latest answer" },
			],
			model: {
				id: "local-reasoner",
				provider: "openai",
				info: { id: "local-reasoner", maxInputTokens: 10 },
			},
			emitStatusNotice,
		});

		expect(result).toBeUndefined();
		expect(emitStatusNotice).toHaveBeenCalledWith(
			"auto-compaction-skipped",
			expect.objectContaining({ phase: "skipped" }),
		);
		expect(logger.log).toHaveBeenCalledWith(
			"Skipped agentic compaction: summarizer returned no summary text",
			expect.objectContaining({
				severity: "warn",
				reasoningChars: "thinking about the summary...".length,
				incompleteReason: "max_output_tokens",
				likelyCause: "output_budget_consumed_by_reasoning",
			}),
		);
	});

	it("preserves summarizer modelInfo without a nested providerConfig", () => {
		const resolved = resolveSummarizerConfig({
			activeProviderConfig: {
				providerId: "anthropic",
				modelId: "primary-model",
				modelInfo: { id: "primary-model", maxInputTokens: 100_000 },
			} as LlmsProviders.ProviderConfig,
			summarizer: {
				providerId: "openai",
				modelId: "small-summary",
				modelInfo: { id: "small-summary", maxInputTokens: 600 },
			},
		});

		expect(resolved.modelInfo?.maxInputTokens).toBe(600);
	});

	it("summarizes older messages and keeps recent messages", async () => {
		const emitStatusNotice = vi.fn();
		createHandlerMock.mockReturnValue({
			createMessage: vi.fn(() =>
				streamChunks([
					{
						type: "text",
						id: "summary-1",
						text: "## Goal\nShip the feature\n\n## Next\n- Finish it",
					},
					{ type: "done", id: "summary-1", success: true },
				]),
			),
		});

		const prepareTurn = createContextCompactionPrepareTurn({
			providerId: "anthropic",
			modelId: "mock-model",
			providerConfig: {
				providerId: "anthropic",
				modelId: "mock-model",
			} as LlmsProviders.ProviderConfig,
			compaction: {
				enabled: true,
				strategy: "agentic",
				preserveRecentTokens: 1,
			},
			logger: undefined,
		});

		const result = await prepareTurn?.({
			agentId: "agent-1",
			conversationId: "conv-1",
			parentAgentId: null,
			iteration: 1,
			abortSignal: new AbortController().signal,
			emitStatusNotice,
			systemPrompt: "You are helpful.",
			tools: [],
			messages: [
				{ role: "user", content: "Old turn to compact" },
				{ role: "assistant", content: "Old answer" },
				{ role: "user", content: "Older follow-up to compact" },
				{ role: "assistant", content: "Older follow-up answer" },
				{ role: "user", content: "Implement the change" },
				{
					role: "assistant",
					content: [
						{
							type: "tool_use",
							id: "tool-1",
							name: "read_files",
							input: { file_paths: ["/tmp/example.ts"] },
						},
					],
				},
				{
					role: "user",
					content: [
						{
							type: "tool_result",
							tool_use_id: "tool-1",
							name: "tool",
							content: "file contents",
						},
					],
				},
				{ role: "assistant", content: "Recent assistant state" },
			],
			apiMessages: [
				{ role: "user", content: "Old turn to compact" },
				{ role: "assistant", content: "Old answer" },
				{ role: "user", content: "Older follow-up to compact" },
				{ role: "assistant", content: "Older follow-up answer" },
				{ role: "user", content: "Implement the change" },
				{
					role: "assistant",
					content: [
						{
							type: "tool_use",
							id: "tool-1",
							name: "read_files",
							input: { file_paths: ["/tmp/example.ts"] },
						},
					],
				},
				{
					role: "user",
					content: [
						{
							type: "tool_result",
							tool_use_id: "tool-1",
							name: "tool",
							content: "file contents",
						},
					],
				},
				{ role: "assistant", content: "Recent assistant state" },
			],
			model: {
				id: "mock-model",
				provider: "anthropic",
				info: { id: "mock-model", maxInputTokens: 10 },
			},
		});

		expect(createHandlerMock).toHaveBeenCalledTimes(1);
		expect(emitStatusNotice).toHaveBeenCalledWith(
			"auto-compacting",
			expect.objectContaining({
				kind: "auto_compaction",
				reason: "auto_compaction",
				iteration: 1,
			}),
		);
		expect(result?.messages).toHaveLength(5);
		expect(result?.messages[0]).toMatchObject({
			role: "user",
			metadata: expect.objectContaining({
				kind: "compaction_summary",
				displayRole: "system",
				userRunSpan: 2,
				details: {
					readFiles: [],
					modifiedFiles: [],
				},
			}),
		});
		expect(result?.messages[0]?.content).toEqual([
			expect.objectContaining({ type: "text" }),
		]);
		const summaryContent = Array.isArray(result?.messages[0]?.content)
			? result.messages[0].content[0]?.type === "text"
				? result.messages[0].content[0].text
				: ""
			: "";
		expect(summaryContent).toContain("Context summary:");
		expect(summaryContent).toContain("## Files");
		expect(result?.messages[1]).toEqual({
			role: "user",
			content: "Implement the change",
		});
		expect(result?.messages[4]).toEqual({
			role: "assistant",
			content: "Recent assistant state",
		});
	});

	describe("summarizer connection resolution", () => {
		const messages: LlmsProviders.Message[] = [
			{ role: "user", content: "Old turn to compact" },
			{ role: "assistant", content: "Old answer" },
			{ role: "user", content: "Recent turn" },
			{ role: "assistant", content: "Recent assistant state" },
		];
		const context = {
			agentId: "agent-1",
			conversationId: "conv-1",
			parentAgentId: null,
			iteration: 1,
			abortSignal: new AbortController().signal,
			systemPrompt: "You are helpful.",
			tools: [],
			messages,
			apiMessages: messages,
			model: {
				id: "mock-model",
				provider: "cline",
				info: { id: "mock-model", maxInputTokens: 10 },
			},
		};
		// Mirrors bootstrap.config: the nested providerConfig is a snapshot of
		// the connection resolved at session start.
		const liveConfig = (): Parameters<
			typeof createContextCompactionPrepareTurn
		>[0] => ({
			providerId: "cline",
			modelId: "cline-free/model",
			apiKey: "workos:initial",
			providerConfig: {
				providerId: "cline",
				modelId: "cline-free/model",
				apiKey: "workos:initial",
				baseUrl: "https://api.cline.bot",
				headers: { "X-CLIENT-TYPE": "cline-desktop" },
			} as LlmsProviders.ProviderConfig,
			compaction: {
				enabled: true,
				strategy: "agentic",
				preserveRecentTokens: 1,
			},
			logger: undefined,
		});

		beforeEach(() => {
			createHandlerMock.mockReturnValue({
				createMessage: vi.fn(() =>
					streamChunks([
						{ type: "text", id: "summary-1", text: "## Goal\nShip it" },
						{ type: "done", id: "summary-1", success: true },
					]),
				),
			});
		});

		it("uses a refreshed top-level token while the nested snapshot is stale", async () => {
			const config = liveConfig();
			const prepareTurn = createContextCompactionPrepareTurn(config);
			const importedPrepareTurn = createImportedHistoryCompactionPrepareTurn({
				config,
				importedFrom: "claude-code",
			});
			// syncOAuthCredentials only writes the top-level apiKey.
			config.apiKey = "workos:refreshed";

			await prepareTurn?.(context);
			await importedPrepareTurn(context);

			expect(createHandlerMock).toHaveBeenCalledTimes(2);
			for (const [summarizerConfig] of createHandlerMock.mock.calls) {
				expect(summarizerConfig).toMatchObject({
					providerId: "cline",
					modelId: "cline-free/model",
					apiKey: "workos:refreshed",
					baseUrl: "https://api.cline.bot",
					headers: { "X-CLIENT-TYPE": "cline-desktop" },
				});
			}
		});

		it("drops the nested snapshot when the provider changes without replacing it", async () => {
			const config = liveConfig();
			const prepareTurn = createContextCompactionPrepareTurn(config);
			// updateConnection({ providerId, modelId, apiKey }) with no new
			// providerConfig leaves the old provider's snapshot in place.
			config.providerId = "anthropic";
			config.modelId = "claude-sonnet-4.5";
			config.apiKey = "sk-ant-key";

			await prepareTurn?.(context);

			expect(createHandlerMock).toHaveBeenCalledTimes(1);
			const [summarizerConfig] = createHandlerMock.mock.calls[0] ?? [];
			expect(summarizerConfig).toMatchObject({
				providerId: "anthropic",
				modelId: "claude-sonnet-4.5",
				apiKey: "sk-ant-key",
			});
			expect(summarizerConfig.baseUrl).toBeUndefined();
			expect(summarizerConfig.headers).toBeUndefined();
		});
	});

	it("falls back to basic compaction when the agentic request fails", async () => {
		const providerError = new Error("temporary summarizer failure");
		createHandlerMock.mockReturnValue({
			createMessage: vi.fn(() => {
				throw providerError;
			}),
		});
		const log = vi.fn();
		const messages: LlmsProviders.Message[] = [
			{ role: "user", content: "Original task" },
			{ role: "assistant", content: `Old answer ${"x".repeat(500)}` },
			{ role: "user", content: "Older follow-up" },
			{ role: "assistant", content: "Older response" },
			{ role: "user", content: "Latest request" },
		];
		const prepareTurn = createContextCompactionPrepareTurn({
			providerId: "anthropic",
			modelId: "mock-model",
			providerConfig: {
				providerId: "anthropic",
				modelId: "mock-model",
			} as LlmsProviders.ProviderConfig,
			compaction: {
				enabled: true,
				strategy: "agentic",
				preserveRecentTokens: 1,
			},
			logger: { debug: vi.fn(), log },
		});

		const result = await prepareTurn?.({
			agentId: "agent-1",
			conversationId: "conv-1",
			parentAgentId: null,
			iteration: 1,
			abortSignal: new AbortController().signal,
			systemPrompt: "You are helpful.",
			tools: [],
			messages,
			apiMessages: messages,
			model: {
				id: "mock-model",
				provider: "anthropic",
				info: { id: "mock-model", maxInputTokens: 10 },
			},
		});

		expect(result?.messages).toBeDefined();
		expect(result?.messages[0]?.metadata?.kind).not.toBe("compaction_summary");
		expect(log).toHaveBeenCalledWith(
			"Agentic compaction failed; falling back to basic compaction",
			expect.objectContaining({
				severity: "warn",
				errorMessage: providerError.message,
			}),
		);
	});

	it.each([
		"auto",
		"manual",
	] as const)("counts an active %s compaction cancellation once", async (mode) => {
		const controller = new AbortController();
		const recordCounter = vi.fn();
		const capture = vi.fn();
		const error = new Error("user stopped compaction");
		createHandlerMock.mockReturnValue({
			createMessage: vi.fn(() => {
				controller.abort(error);
				controller.abort(error);
				throw error;
			}),
		});
		const messages: LlmsProviders.Message[] = [
			{ role: "user", content: "Original task" },
			{ role: "assistant", content: "x".repeat(500) },
			{ role: "user", content: "Latest request" },
		];
		const prepareTurn = createContextCompactionPrepareTurn(
			{
				providerId: "anthropic",
				modelId: "mock-model",
				compaction: { enabled: true, preserveRecentTokens: 1 },
				telemetry: { recordCounter, capture } as unknown as Parameters<
					typeof createContextCompactionPrepareTurn
				>[0]["telemetry"],
			},
			{ mode },
		);
		await expect(
			prepareTurn?.({
				agentId: "agent-1",
				conversationId: "conv-1",
				parentAgentId: null,
				iteration: 1,
				abortSignal: controller.signal,
				systemPrompt: "",
				tools: [],
				messages,
				apiMessages: messages,
				model: {
					id: "mock-model",
					provider: "anthropic",
					info: { id: "mock-model", maxInputTokens: 10 },
				},
			}),
		).rejects.toBe(error);
		expect(recordCounter).toHaveBeenCalledExactlyOnceWith(
			"cline.compaction.cancelled.total",
			1,
			{ mode, strategy: "agentic" },
			"Compaction attempts cancelled via their abort signal",
		);
		expect(capture).not.toHaveBeenCalled();
	});

	it.each([
		"success",
		"failure",
		"pre-aborted",
		"telemetry-error",
	] as const)("does not miscount or interfere with compaction: %s", async (outcome) => {
		const controller = new AbortController();
		const recordCounter = vi.fn(() => {
			if (outcome === "telemetry-error")
				throw new Error("telemetry unavailable");
		});
		const error = new Error("compaction failed");
		if (outcome === "pre-aborted") controller.abort();
		const messages: LlmsProviders.Message[] = [
			{ role: "user", content: "Original task" },
		];
		const prepareTurn = createContextCompactionPrepareTurn(
			{
				providerId: "anthropic",
				modelId: "mock-model",
				compaction: {
					enabled: true,
					compact: async () => {
						if (outcome === "telemetry-error") controller.abort();
						if (outcome !== "success") throw error;
						return { messages };
					},
				},
				telemetry: { recordCounter, capture: vi.fn() } as unknown as Parameters<
					typeof createContextCompactionPrepareTurn
				>[0]["telemetry"],
			},
			{ mode: "manual" },
		);
		const pending = prepareTurn?.({
			agentId: "agent-1",
			conversationId: "conv-1",
			parentAgentId: null,
			iteration: 1,
			abortSignal: controller.signal,
			systemPrompt: "",
			tools: [],
			messages,
			apiMessages: messages,
			model: { id: "mock-model", provider: "anthropic" },
		});
		if (outcome === "success")
			await expect(pending).resolves.toEqual({ messages });
		else await expect(pending).rejects.toBe(error);
		// Stopping a later turn must not count a compaction that already ended.
		controller.abort();
		expect(recordCounter).toHaveBeenCalledTimes(
			outcome === "telemetry-error" ? 1 : 0,
		);
	});

	it("does not fall back to basic compaction when agentic compaction is cancelled", async () => {
		const providerError = new Error("request stopped");
		createHandlerMock.mockReturnValue({
			createMessage: vi.fn(() => {
				throw providerError;
			}),
		});
		const controller = new AbortController();
		controller.abort();
		const log = vi.fn();
		const messages: LlmsProviders.Message[] = [
			{ role: "user", content: "Original task" },
			{ role: "assistant", content: `Old answer ${"x".repeat(500)}` },
			{ role: "user", content: "Latest request" },
		];
		const prepareTurn = createContextCompactionPrepareTurn({
			providerId: "anthropic",
			modelId: "mock-model",
			providerConfig: {
				providerId: "anthropic",
				modelId: "mock-model",
			} as LlmsProviders.ProviderConfig,
			compaction: {
				enabled: true,
				strategy: "agentic",
				preserveRecentTokens: 1,
			},
			logger: { debug: vi.fn(), log },
		});

		await expect(
			prepareTurn?.({
				agentId: "agent-1",
				conversationId: "conv-1",
				parentAgentId: null,
				iteration: 1,
				abortSignal: controller.signal,
				systemPrompt: "You are helpful.",
				tools: [],
				messages,
				apiMessages: messages,
				model: {
					id: "mock-model",
					provider: "anthropic",
					info: { id: "mock-model", maxInputTokens: 10 },
				},
			}),
		).rejects.toBe(providerError);
		expect(log).not.toHaveBeenCalledWith(
			"Agentic compaction failed; falling back to basic compaction",
			expect.anything(),
		);
	});

	it("sends truncated text-block tool results to the agentic summarizer", async () => {
		const createMessage = vi.fn(() =>
			streamChunks([
				{
					type: "text",
					id: "summary-tool-output",
					text: "## Goal\nSummarized tool output\n\n## Next\nContinue",
				},
				{ type: "done", id: "summary-tool-output", success: true },
			]),
		);
		createHandlerMock.mockReturnValue({ createMessage });
		const omittedTail = "TAIL_SHOULD_NOT_REACH_SUMMARIZER";
		const longToolOutput =
			"x".repeat(TOOL_RESULT_CHAR_LIMIT + 10_000) + omittedTail;
		const prepareTurn = createContextCompactionPrepareTurn({
			providerId: "anthropic",
			modelId: "mock-model",
			providerConfig: {
				providerId: "anthropic",
				modelId: "mock-model",
			} as LlmsProviders.ProviderConfig,
			compaction: {
				enabled: true,
				strategy: "agentic",
				preserveRecentTokens: 1,
			},
			logger: undefined,
		});

		await prepareTurn?.({
			agentId: "agent-1",
			conversationId: "conv-1",
			parentAgentId: null,
			iteration: 1,
			abortSignal: new AbortController().signal,
			systemPrompt: "You are helpful.",
			tools: [],
			messages: [
				{ role: "user", content: "Run a large command" },
				{
					role: "assistant",
					content: [
						{
							type: "tool_use",
							id: "tool-large",
							name: "execute_command",
							input: { command: "print-large-output" },
						},
					],
				},
				{
					role: "user",
					content: [
						{
							type: "tool_result",
							tool_use_id: "tool-large",
							name: "tool",
							content: [{ type: "text", text: longToolOutput }],
						},
					],
				},
				{ role: "assistant", content: "Observed large output" },
				{ role: "user", content: "Latest request" },
				{ role: "assistant", content: "Latest answer" },
			],
			apiMessages: [
				{ role: "user", content: "Run a large command" },
				{
					role: "assistant",
					content: [
						{
							type: "tool_use",
							id: "tool-large",
							name: "execute_command",
							input: { command: "print-large-output" },
						},
					],
				},
				{
					role: "user",
					content: [
						{
							type: "tool_result",
							tool_use_id: "tool-large",
							name: "tool",
							content: [{ type: "text", text: longToolOutput }],
						},
					],
				},
				{ role: "assistant", content: "Observed large output" },
				{ role: "user", content: "Latest request" },
				{ role: "assistant", content: "Latest answer" },
			],
			model: {
				id: "mock-model",
				provider: "anthropic",
				info: { id: "mock-model", maxInputTokens: 10 },
			},
		});

		expect(createMessage).toHaveBeenCalledTimes(1);
		const createMessageCalls = createMessage.mock.calls as unknown as [
			string,
			Array<{ role: string; content: string }>,
		][];
		const summarizerMessages = createMessageCalls[0]?.[1];
		const summarizerPrompt = summarizerMessages?.[0]?.content ?? "";
		expect(summarizerPrompt).toContain("[Tool result]");
		expect(summarizerPrompt).toContain("...[truncated ");
		expect(summarizerPrompt).not.toContain(omittedTail);
		expect(summarizerPrompt.length).toBeLessThan(longToolOutput.length);
	});

	it("budgets agentic summary input before serialization", () => {
		const result = buildAgenticSummaryInputBudget({
			messages: [
				{ role: "user", content: "Run a large command" },
				{
					role: "assistant",
					content: [
						{
							type: "tool_use",
							id: "tool-large",
							name: "execute_command",
							input: { command: "print-large-output" },
						},
					],
				},
				{
					role: "user",
					content: [
						{
							type: "tool_result",
							tool_use_id: "tool-large",
							name: "execute_command",
							content: "x".repeat(50_000),
						},
					],
				},
				{ role: "user", content: "Latest typed prompt" },
			],
			targetTokens: 400,
			estimateMessageTokens: estimateJsonTokens,
		});

		expect(result.estimatedTokens).toBeLessThanOrEqual(400);
		expect(JSON.stringify(result.messages)).toContain("Latest typed prompt");
		expect(result.actions.length).toBeGreaterThan(0);
	});

	it("never lands the agentic cut in the middle of a tool pair", async () => {
		// Repro for the "No tool call found for function call output" provider
		// error: findCutIndex used to walk back by token budget and could land
		// between an assistant tool_use and its matching user tool_result,
		// leaving the tool_result in the preserved tail while the tool_use was
		// folded into the summary.
		createHandlerMock.mockReturnValue({
			createMessage: vi.fn(() =>
				streamChunks([
					{
						type: "text",
						id: "summary-pair",
						text: "## Goal\nDescribed earlier work\n\n## Next\nContinue",
					},
					{ type: "done", id: "summary-pair", success: true },
				]),
			),
		});

		const prepareTurn = createContextCompactionPrepareTurn({
			providerId: "anthropic",
			modelId: "mock-model",
			providerConfig: {
				providerId: "anthropic",
				modelId: "mock-model",
			} as LlmsProviders.ProviderConfig,
			compaction: {
				enabled: true,
				strategy: "agentic",
				// A tiny preserve budget so findCutIndex's natural candidate
				// would land at the most recent message (the tool_result),
				// splitting the pair before the snap-to-turn-start fix.
				preserveRecentTokens: 1,
			},
			logger: undefined,
		});

		const heavyToolOutput = "x".repeat(1_500);
		const sharedMessages = [
			{ role: "user" as const, content: "Old turn to summarize" },
			{ role: "assistant" as const, content: "Old reply" },
			{ role: "user" as const, content: "Read the file" },
			{
				role: "assistant" as const,
				content: [
					{
						type: "tool_use" as const,
						id: "tool-pair",
						name: "read_files",
						input: { file_paths: ["/tmp/x.ts"] },
					},
				],
			},
			{
				role: "user" as const,
				content: [
					{
						type: "tool_result" as const,
						tool_use_id: "tool-pair",
						name: "tool",
						content: heavyToolOutput,
					},
				],
			},
			{ role: "user" as const, content: "Now do the next thing" },
		];

		const result = await prepareTurn?.({
			agentId: "agent-1",
			conversationId: "conv-1",
			parentAgentId: null,
			iteration: 1,
			abortSignal: new AbortController().signal,
			systemPrompt: "You are helpful.",
			tools: [],
			messages: sharedMessages,
			apiMessages: sharedMessages,
			model: {
				id: "mock-model",
				provider: "anthropic",
				info: { id: "mock-model", maxInputTokens: 10 },
			},
		});

		expect(result?.messages).toBeDefined();
		const messages = result?.messages ?? [];
		const toolUseIds = new Set<string>();
		const toolResultIds = new Set<string>();
		for (const msg of messages) {
			if (!Array.isArray(msg.content)) continue;
			for (const block of msg.content) {
				if (block.type === "tool_use") toolUseIds.add(block.id);
				if (block.type === "tool_result") toolResultIds.add(block.tool_use_id);
			}
		}
		// Either both halves of the pair are in the preserved tail, or both
		// are folded into the summary. Never one without the other.
		for (const id of toolUseIds) {
			expect(toolResultIds.has(id)).toBe(true);
		}
		for (const id of toolResultIds) {
			expect(toolUseIds.has(id)).toBe(true);
		}
	});

	it("compacts a single-task tool loop by cutting at an assistant boundary", async () => {
		// Repro for agentic auto-compaction permanently skipping in hosts like
		// the VS Code extension: the canonical transcript is one typed task
		// message followed by a long assistant tool_use / user tool_result
		// loop. findCutIndex used to accept only typed-user turn starts as cut
		// boundaries, so the snap always walked back to index 0 and
		// runAgenticCompaction returned undefined ("auto-compaction-skipped")
		// on every turn. Assistant messages are equally safe boundaries: a
		// tool_use keeps its result in the user message that follows it.
		createHandlerMock.mockReturnValue({
			createMessage: vi.fn(() =>
				streamChunks([
					{
						type: "text",
						id: "summary-loop",
						text: "## Goal\nBuild the feature\n\n## Next\nContinue",
					},
					{ type: "done", id: "summary-loop", success: true },
				]),
			),
		});

		const messages: MessageWithMetadata[] = [
			{ role: "user", content: "<task>Build the feature</task>" },
		];
		for (let i = 0; i < 12; i++) {
			messages.push({
				role: "assistant",
				content: [
					{
						type: "tool_use",
						id: `loop-tool-${i}`,
						name: "read_files",
						input: { file_paths: [`/tmp/f${i}.ts`] },
					},
				],
			});
			messages.push({
				role: "user",
				content: [
					{
						type: "tool_result",
						tool_use_id: `loop-tool-${i}`,
						name: "read_files",
						content: "x".repeat(1_500),
					},
				],
			});
		}
		messages.push({ role: "assistant", content: "working on it" });

		const emitStatusNotice = vi.fn();
		const prepareTurn = createContextCompactionPrepareTurn({
			providerId: "anthropic",
			modelId: "mock-model",
			providerConfig: {
				providerId: "anthropic",
				modelId: "mock-model",
			} as LlmsProviders.ProviderConfig,
			compaction: {
				enabled: true,
				strategy: "agentic",
				preserveRecentTokens: 1_000,
			},
			logger: undefined,
		});

		const result = await prepareTurn?.({
			agentId: "agent-1",
			conversationId: "conv-1",
			parentAgentId: null,
			iteration: 1,
			abortSignal: new AbortController().signal,
			emitStatusNotice,
			systemPrompt: "You are helpful.",
			tools: [],
			messages,
			apiMessages: messages,
			model: {
				id: "mock-model",
				provider: "anthropic",
				info: { id: "mock-model", maxInputTokens: 4_000 },
			},
		});

		expect(emitStatusNotice).toHaveBeenCalledWith(
			"auto-compacted",
			expect.objectContaining({ kind: "auto_compaction" }),
		);
		expect(result?.messages[0]).toMatchObject({
			role: "user",
			metadata: expect.objectContaining({ kind: "compaction_summary" }),
		});
		expect(result?.messages.length).toBeLessThan(messages.length);
		// The preserved tail must not orphan either half of a tool pair.
		const toolUseIds2 = new Set<string>();
		const toolResultIds2 = new Set<string>();
		for (const msg of result?.messages ?? []) {
			if (!Array.isArray(msg.content)) continue;
			for (const block of msg.content) {
				if (block.type === "tool_use") toolUseIds2.add(block.id);
				if (block.type === "tool_result") {
					toolResultIds2.add(block.tool_use_id);
				}
			}
		}
		for (const id of toolUseIds2) {
			expect(toolResultIds2.has(id)).toBe(true);
		}
		for (const id of toolResultIds2) {
			expect(toolUseIds2.has(id)).toBe(true);
		}
	});

	it("re-compacts a projection that starts with a compaction summary", async () => {
		// After a successful compaction, the state-aware wrapper re-runs the
		// strategy on [summary message, ...preserved tail]. The summary is not
		// a typed turn start, so the old boundary rule made every follow-up
		// auto-compaction skip while the tail kept growing.
		createHandlerMock.mockReturnValue({
			createMessage: vi.fn(() =>
				streamChunks([
					{
						type: "text",
						id: "summary-refold",
						text: "## Goal\nStill building\n\n## Next\nContinue",
					},
					{ type: "done", id: "summary-refold", success: true },
				]),
			),
		});

		const messages: MessageWithMetadata[] = [
			{
				role: "user",
				content: [{ type: "text", text: "Context summary:\n\nearlier work" }],
				metadata: {
					kind: "compaction_summary",
					displayRole: "system",
					userRunSpan: 2,
					summary: "earlier work",
					details: { readFiles: [], modifiedFiles: [] },
					tokensBefore: 100,
					generatedAt: 1,
				},
			},
		];
		for (let i = 0; i < 12; i++) {
			messages.push({
				role: "assistant",
				content: [
					{
						type: "tool_use",
						id: `refold-tool-${i}`,
						name: "read_files",
						input: { file_paths: [`/tmp/g${i}.ts`] },
					},
				],
			});
			messages.push({
				role: "user",
				content: [
					{
						type: "tool_result",
						tool_use_id: `refold-tool-${i}`,
						name: "read_files",
						content: "y".repeat(1_500),
					},
				],
			});
		}

		const emitStatusNotice = vi.fn();
		const prepareTurn = createContextCompactionPrepareTurn({
			providerId: "anthropic",
			modelId: "mock-model",
			providerConfig: {
				providerId: "anthropic",
				modelId: "mock-model",
			} as LlmsProviders.ProviderConfig,
			compaction: {
				enabled: true,
				strategy: "agentic",
				preserveRecentTokens: 1_000,
			},
			logger: undefined,
		});

		const result = await prepareTurn?.({
			agentId: "agent-1",
			conversationId: "conv-1",
			parentAgentId: null,
			iteration: 2,
			abortSignal: new AbortController().signal,
			emitStatusNotice,
			systemPrompt: "You are helpful.",
			tools: [],
			messages,
			apiMessages: messages,
			model: {
				id: "mock-model",
				provider: "anthropic",
				info: { id: "mock-model", maxInputTokens: 4_000 },
			},
		});

		expect(emitStatusNotice).toHaveBeenCalledWith(
			"auto-compacted",
			expect.objectContaining({ kind: "auto_compaction" }),
		);
		expect(result?.messages[0]).toMatchObject({
			role: "user",
			metadata: expect.objectContaining({
				kind: "compaction_summary",
				userRunSpan: 2,
			}),
		});
		expect(result?.messages.length).toBeLessThan(messages.length);
	});

	it("uses the configured summarizer model for compaction", async () => {
		createHandlerMock.mockReturnValue({
			createMessage: vi.fn(() =>
				streamChunks([
					{ type: "text", id: "summary-3", text: "## Goal\nSummarized" },
					{ type: "done", id: "summary-3", success: true },
				]),
			),
		});

		const prepareTurn = createContextCompactionPrepareTurn({
			providerId: "anthropic",
			modelId: "primary-model",
			providerConfig: {
				providerId: "anthropic",
				modelId: "primary-model",
			} as LlmsProviders.ProviderConfig,
			compaction: {
				enabled: true,
				strategy: "agentic",
				preserveRecentTokens: 1,
				summarizer: {
					providerId: "openai",
					modelId: "gpt-summary",
					maxOutputTokens: 512,
				},
			},
			logger: undefined,
		});

		await prepareTurn?.({
			agentId: "agent-1",
			conversationId: "conv-1",
			parentAgentId: null,
			iteration: 1,
			abortSignal: new AbortController().signal,
			systemPrompt: "You are helpful.",
			tools: [],
			messages: [
				{ role: "user", content: "Old turn" },
				{ role: "assistant", content: "Old answer" },
				{ role: "user", content: "Latest turn" },
				{ role: "assistant", content: "Latest answer" },
			],
			apiMessages: [
				{ role: "user", content: "Old turn" },
				{ role: "assistant", content: "Old answer" },
				{ role: "user", content: "Latest turn" },
				{ role: "assistant", content: "Latest answer" },
			],
			model: {
				id: "primary-model",
				provider: "anthropic",
				info: { id: "primary-model", maxInputTokens: 10 },
			},
		});

		expect(createHandlerMock).toHaveBeenCalledWith(
			expect.objectContaining({
				providerId: "openai",
				modelId: "gpt-summary",
				maxOutputTokens: 512,
				preferThinkingOff: true,
			}),
		);
	});

	it("budgets agentic summary input against the configured summarizer context window", async () => {
		let summaryRequest = "";
		createHandlerMock.mockReturnValue({
			createMessage: vi.fn(
				(_system: string, messages: LlmsProviders.Message[]) => {
					summaryRequest = String(messages[0]?.content ?? "");
					return streamChunks([
						{ type: "text", id: "summary-small", text: "## Goal\nSummarized" },
						{ type: "done", id: "summary-small", success: true },
					]);
				},
			),
		});

		const summarizerLimit = 600;
		const oversizedAssistant = "assistant details ".repeat(5_000);
		const prepareTurn = createContextCompactionPrepareTurn({
			providerId: "anthropic",
			modelId: "primary-model",
			providerConfig: {
				providerId: "anthropic",
				modelId: "primary-model",
				modelInfo: { id: "primary-model", maxInputTokens: 10_000 },
			} as LlmsProviders.ProviderConfig,
			compaction: {
				enabled: true,
				strategy: "agentic",
				preserveRecentTokens: 1,
				summarizer: {
					providerId: "openai",
					modelId: "small-summary",
					modelInfo: {
						id: "small-summary",
						maxInputTokens: summarizerLimit,
					},
				},
			},
			logger: undefined,
		});

		await prepareTurn?.({
			agentId: "agent-1",
			conversationId: "conv-1",
			parentAgentId: null,
			iteration: 1,
			abortSignal: new AbortController().signal,
			systemPrompt: "You are helpful.",
			tools: [],
			messages: [
				{ role: "user", content: "Old request" },
				{ role: "assistant", content: oversizedAssistant },
				{ role: "user", content: "Latest turn" },
				{ role: "assistant", content: "Latest answer" },
			],
			apiMessages: [
				{ role: "user", content: "Old request" },
				{ role: "assistant", content: oversizedAssistant },
				{ role: "user", content: "Latest turn" },
				{ role: "assistant", content: "Latest answer" },
			],
			model: {
				id: "primary-model",
				provider: "anthropic",
				info: { id: "primary-model", maxInputTokens: 10_000 },
			},
		});

		expect(createHandlerMock).toHaveBeenCalledTimes(1);
		expect(estimateTokens(summaryRequest.length)).toBeLessThanOrEqual(
			summarizerLimit,
		);
		expect(summaryRequest).not.toContain(oversizedAssistant);
	});

	it("uses basic compaction without calling the summarizer", async () => {
		const emitStatusNotice = vi.fn();
		const prepareTurn = createContextCompactionPrepareTurn({
			providerId: "anthropic",
			modelId: "mock-model",
			providerConfig: {
				providerId: "anthropic",
				modelId: "mock-model",
			} as LlmsProviders.ProviderConfig,
			compaction: {
				enabled: true,
				strategy: "basic",
			},
			logger: undefined,
		});

		const result = await prepareTurn?.({
			agentId: "agent-1",
			conversationId: "conv-1",
			parentAgentId: null,
			iteration: 1,
			abortSignal: new AbortController().signal,
			emitStatusNotice,
			systemPrompt: "You are helpful.",
			tools: [],
			messages: [
				{ role: "user", content: "Initial request that should survive" },
				{
					role: "assistant",
					content: [
						{ type: "thinking", thinking: "internal reasoning" },
						{ type: "text", text: "Older assistant explanation" },
						{
							type: "tool_use",
							id: "tool-1",
							name: "read_files",
							input: { file_paths: ["/tmp/example.ts"] },
						},
					],
				},
				{
					role: "user",
					content: [
						{
							type: "tool_result",
							tool_use_id: "tool-1",
							name: "tool",
							content: "tool output that should be removed",
						},
					],
				},
				{
					role: "user",
					content: [
						{ type: "text", text: "Most recent user turn" },
						{
							type: "image",
							data: "abc",
							mediaType: "image/png",
						},
					],
				},
				{
					role: "assistant",
					content: [
						{ type: "text", text: "Most recent assistant reply" },
						{
							type: "file",
							path: "/tmp/out.ts",
							content: "export const value = 1;",
						},
					],
				},
			],
			apiMessages: [
				{ role: "user", content: "Initial request that should survive" },
				{
					role: "assistant",
					content: [
						{ type: "thinking", thinking: "internal reasoning" },
						{ type: "text", text: "Older assistant explanation" },
						{
							type: "tool_use",
							id: "tool-1",
							name: "read_files",
							input: { file_paths: ["/tmp/example.ts"] },
						},
					],
				},
				{
					role: "user",
					content: [
						{
							type: "tool_result",
							tool_use_id: "tool-1",
							name: "tool",
							content: "tool output that should be removed",
						},
					],
				},
				{
					role: "user",
					content: [
						{ type: "text", text: "Most recent user turn" },
						{
							type: "image",
							data: "abc",
							mediaType: "image/png",
						},
					],
				},
				{
					role: "assistant",
					content: [
						{ type: "text", text: "Most recent assistant reply" },
						{
							type: "file",
							path: "/tmp/out.ts",
							content: "export const value = 1;",
						},
					],
				},
			],
			model: {
				id: "mock-model",
				provider: "anthropic",
				info: { id: "mock-model", maxInputTokens: 10 },
			},
		});

		expect(createHandlerMock).not.toHaveBeenCalled();
		expect(emitStatusNotice).toHaveBeenCalledWith(
			"auto-compacting",
			expect.objectContaining({
				kind: "auto_compaction",
				reason: "auto_compaction",
			}),
		);
		assertBasicCompactionResult(result);
	});

	it.each([
		false,
		true,
	])("preserves active attachments with hidden continuation context (overflow recovery: %s)", async (overflowRecovery) => {
		const attachments: LlmsProviders.ContentBlock[] = [
			{ type: "image", data: "abc", mediaType: "image/png" },
			{
				type: "file",
				path: "/tmp/question.txt",
				content: "Attached information",
			},
		];
		const messages: MessageWithMetadata[] = [
			{ role: "user", content: "Older request" },
			{ role: "assistant", content: "Old context ".repeat(10_000) },
			{
				role: "user",
				content: [
					{ type: "text", text: "Answer about these attachments" },
					...attachments,
				],
			},
			{ role: "assistant", content: "Partial response" },
			{
				role: "user",
				content:
					"Previous turn ended unexpectedly. Continue from where you left off.",
				metadata: { displayRole: "system", userRunSpan: 0 },
			},
		];
		const prepareTurn = createContextCompactionPrepareTurn({
			providerId: "anthropic",
			modelId: "mock-model",
			providerConfig: {
				providerId: "anthropic",
				modelId: "mock-model",
			} as LlmsProviders.ProviderConfig,
			compaction: { enabled: true, strategy: "basic" },
			logger: undefined,
		});
		const result = await prepareTurn?.({
			agentId: "agent-1",
			conversationId: "conv-1",
			parentAgentId: null,
			iteration: 1,
			abortSignal: new AbortController().signal,
			overflowRecovery,
			systemPrompt: "You are helpful.",
			tools: [],
			messages,
			apiMessages: messages,
			model: {
				id: "mock-model",
				provider: "anthropic",
				info: {
					id: "mock-model",
					maxInputTokens: overflowRecovery ? 1_000_000 : 5_000,
				},
			},
		});
		expect(result).toBeDefined();
		expect(
			result?.messages.flatMap((message) =>
				Array.isArray(message.content) ? message.content : [],
			),
		).toEqual(expect.arrayContaining(attachments));
		expect(result?.messages.at(-1)).toMatchObject({
			role: "user",
			content: messages.at(-1)?.content,
			metadata: { displayRole: "system", userRunSpan: 0 },
		});
	});

	it("forces a basic compaction on overflow recovery, bypassing the estimate gate", async () => {
		const emitStatusNotice = vi.fn();
		const prepareTurn = createContextCompactionPrepareTurn({
			providerId: "anthropic",
			modelId: "mock-model",
			providerConfig: {
				providerId: "anthropic",
				modelId: "mock-model",
			} as LlmsProviders.ProviderConfig,
			compaction: {
				enabled: true,
				// Agentic is configured, but recovery must not depend on a
				// summarizer call succeeding.
				strategy: "agentic",
			},
			logger: undefined,
		});

		const result = await prepareTurn?.({
			agentId: "agent-1",
			conversationId: "conv-1",
			parentAgentId: null,
			iteration: 1,
			abortSignal: new AbortController().signal,
			emitStatusNotice,
			overflowRecovery: true,
			systemPrompt: "You are helpful.",
			tools: [],
			messages: overflowRecoveryTranscript(),
			apiMessages: overflowRecoveryTranscript(),
			model: {
				id: "mock-model",
				provider: "anthropic",
				// Large window: the estimate-based trigger would not fire, yet
				// the provider said otherwise — recovery must compact anyway.
				info: { id: "mock-model", maxInputTokens: 1_000_000 },
			},
		});

		expect(createHandlerMock).not.toHaveBeenCalled();
		expect(emitStatusNotice).toHaveBeenCalledWith(
			"overflow-recovery-compacting",
			expect.objectContaining({
				kind: "overflow_recovery_compaction",
				reason: "overflow_recovery_compaction",
			}),
		);
		expect(emitStatusNotice).toHaveBeenCalledWith(
			"overflow-recovery-compacted",
			expect.objectContaining({
				kind: "overflow_recovery_compaction",
				phase: "completed",
			}),
		);
		assertBasicCompactionResult(result);
	});

	it("skips overflow-recovery compaction when there is nothing to remove", async () => {
		const emitStatusNotice = vi.fn();
		const prepareTurn = createContextCompactionPrepareTurn({
			providerId: "anthropic",
			modelId: "mock-model",
			providerConfig: {
				providerId: "anthropic",
				modelId: "mock-model",
			} as LlmsProviders.ProviderConfig,
			compaction: {
				enabled: true,
				strategy: "agentic",
			},
			logger: undefined,
		});

		const messages: MessageWithMetadata[] = [
			{ role: "user", content: "A single oversized first prompt" },
		];
		const result = await prepareTurn?.({
			agentId: "agent-1",
			conversationId: "conv-1",
			parentAgentId: null,
			iteration: 1,
			abortSignal: new AbortController().signal,
			emitStatusNotice,
			overflowRecovery: true,
			systemPrompt: "You are helpful.",
			tools: [],
			messages,
			apiMessages: messages,
			model: {
				id: "mock-model",
				provider: "anthropic",
				info: { id: "mock-model", maxInputTokens: 1_000_000 },
			},
		});

		expect(result).toBeUndefined();
		expect(createHandlerMock).not.toHaveBeenCalled();
		expect(emitStatusNotice).toHaveBeenCalledWith(
			"overflow-recovery-compaction-skipped",
			expect.objectContaining({
				kind: "overflow_recovery_compaction",
				phase: "skipped",
			}),
		);
	});

	it("uses a successful custom compactor during overflow recovery", async () => {
		const abortSignal = new AbortController().signal;
		const compacted = [{ role: "user" as const, content: "custom fold" }];
		const compact = vi.fn(async (context: CoreCompactionContext) => {
			expect(context.mode).toBe("overflow_recovery");
			// Custom compactors receive the turn's abort signal so a stalled
			// external call can be cancelled instead of blocking recovery.
			expect(context.abortSignal).toBe(abortSignal);
			return { messages: compacted };
		});
		const prepareTurn = createContextCompactionPrepareTurn({
			providerId: "anthropic",
			modelId: "mock-model",
			providerConfig: {
				providerId: "anthropic",
				modelId: "mock-model",
			} as LlmsProviders.ProviderConfig,
			compaction: { enabled: true, compact },
			logger: undefined,
		});

		const result = await prepareTurn?.({
			agentId: "agent-1",
			conversationId: "conv-1",
			parentAgentId: null,
			iteration: 1,
			abortSignal,
			overflowRecovery: true,
			systemPrompt: "You are helpful.",
			tools: [],
			messages: overflowRecoveryTranscript(),
			apiMessages: overflowRecoveryTranscript(),
			model: {
				id: "mock-model",
				provider: "anthropic",
				info: { id: "mock-model", maxInputTokens: 1_000_000 },
			},
		});

		expect(compact).toHaveBeenCalledTimes(1);
		expect(result?.messages).toEqual(compacted);
	});

	it("falls back to basic compaction when a custom compactor fails during overflow recovery", async () => {
		const compact = vi.fn(async () => {
			throw new Error("custom compactor overflowed too");
		});
		const prepareTurn = createContextCompactionPrepareTurn({
			providerId: "anthropic",
			modelId: "mock-model",
			providerConfig: {
				providerId: "anthropic",
				modelId: "mock-model",
			} as LlmsProviders.ProviderConfig,
			compaction: { enabled: true, compact },
			logger: undefined,
		});

		const result = await prepareTurn?.({
			agentId: "agent-1",
			conversationId: "conv-1",
			parentAgentId: null,
			iteration: 1,
			abortSignal: new AbortController().signal,
			overflowRecovery: true,
			systemPrompt: "You are helpful.",
			tools: [],
			messages: overflowRecoveryTranscript(),
			apiMessages: overflowRecoveryTranscript(),
			model: {
				id: "mock-model",
				provider: "anthropic",
				info: { id: "mock-model", maxInputTokens: 1_000_000 },
			},
		});

		expect(compact).toHaveBeenCalledTimes(1);
		expect(createHandlerMock).not.toHaveBeenCalled();
		assertBasicCompactionResult(result);
	});

	it("falls back to basic compaction when a custom compactor does not shrink during overflow recovery", async () => {
		// Echoes its input back — "succeeds" without removing anything, which
		// the runtime would reject as a non-shrinking retry.
		const compact = vi.fn(async (context: CoreCompactionContext) => ({
			messages: context.messages,
		}));
		const prepareTurn = createContextCompactionPrepareTurn({
			providerId: "anthropic",
			modelId: "mock-model",
			providerConfig: {
				providerId: "anthropic",
				modelId: "mock-model",
			} as LlmsProviders.ProviderConfig,
			compaction: { enabled: true, compact },
			logger: undefined,
		});

		const result = await prepareTurn?.({
			agentId: "agent-1",
			conversationId: "conv-1",
			parentAgentId: null,
			iteration: 1,
			abortSignal: new AbortController().signal,
			overflowRecovery: true,
			systemPrompt: "You are helpful.",
			tools: [],
			messages: overflowRecoveryTranscript(),
			apiMessages: overflowRecoveryTranscript(),
			model: {
				id: "mock-model",
				provider: "anthropic",
				info: { id: "mock-model", maxInputTokens: 1_000_000 },
			},
		});

		expect(compact).toHaveBeenCalledTimes(1);
		assertBasicCompactionResult(result);
	});

	it("falls back to basic compaction when a custom compactor returns an empty transcript", async () => {
		// An empty result is trivially "smaller" and under target, but would
		// erase the very request the retry is supposed to re-send.
		const compact = vi.fn(async () => ({ messages: [] }));
		const prepareTurn = createContextCompactionPrepareTurn({
			providerId: "anthropic",
			modelId: "mock-model",
			providerConfig: {
				providerId: "anthropic",
				modelId: "mock-model",
			} as LlmsProviders.ProviderConfig,
			compaction: { enabled: true, compact },
			logger: undefined,
		});

		const result = await prepareTurn?.({
			agentId: "agent-1",
			conversationId: "conv-1",
			parentAgentId: null,
			iteration: 1,
			abortSignal: new AbortController().signal,
			overflowRecovery: true,
			systemPrompt: "You are helpful.",
			tools: [],
			messages: overflowRecoveryTranscript(),
			apiMessages: overflowRecoveryTranscript(),
			model: {
				id: "mock-model",
				provider: "anthropic",
				info: { id: "mock-model", maxInputTokens: 1_000_000 },
			},
		});

		expect(compact).toHaveBeenCalledTimes(1);
		assertBasicCompactionResult(result);
	});

	it("falls back to basic compaction when a custom compactor shrinks but misses the recovery target", async () => {
		// Drops only the short final message — strictly smaller, but far above
		// the ~50% recovery target, so the retry would still not fit.
		const compact = vi.fn(async (context: CoreCompactionContext) => ({
			messages: context.messages.slice(0, -1),
		}));
		const prepareTurn = createContextCompactionPrepareTurn({
			providerId: "anthropic",
			modelId: "mock-model",
			providerConfig: {
				providerId: "anthropic",
				modelId: "mock-model",
			} as LlmsProviders.ProviderConfig,
			compaction: { enabled: true, compact },
			logger: undefined,
		});

		const result = await prepareTurn?.({
			agentId: "agent-1",
			conversationId: "conv-1",
			parentAgentId: null,
			iteration: 1,
			abortSignal: new AbortController().signal,
			overflowRecovery: true,
			systemPrompt: "You are helpful.",
			tools: [],
			messages: overflowRecoveryTranscript(),
			apiMessages: overflowRecoveryTranscript(),
			model: {
				id: "mock-model",
				provider: "anthropic",
				info: { id: "mock-model", maxInputTokens: 1_000_000 },
			},
		});

		expect(compact).toHaveBeenCalledTimes(1);
		expect(createHandlerMock).not.toHaveBeenCalled();
		assertBasicCompactionResult(result);
	});

	it("falls back to basic compaction when a custom compactor declines during overflow recovery", async () => {
		const compact = vi.fn(async () => undefined);
		const prepareTurn = createContextCompactionPrepareTurn({
			providerId: "anthropic",
			modelId: "mock-model",
			providerConfig: {
				providerId: "anthropic",
				modelId: "mock-model",
			} as LlmsProviders.ProviderConfig,
			compaction: { enabled: true, compact },
			logger: undefined,
		});

		const result = await prepareTurn?.({
			agentId: "agent-1",
			conversationId: "conv-1",
			parentAgentId: null,
			iteration: 1,
			abortSignal: new AbortController().signal,
			overflowRecovery: true,
			systemPrompt: "You are helpful.",
			tools: [],
			messages: overflowRecoveryTranscript(),
			apiMessages: overflowRecoveryTranscript(),
			model: {
				id: "mock-model",
				provider: "anthropic",
				info: { id: "mock-model", maxInputTokens: 1_000_000 },
			},
		});

		expect(compact).toHaveBeenCalledTimes(1);
		assertBasicCompactionResult(result);
	});

	it("triggers compaction when input reaches exactly 90 percent", async () => {
		const compact = vi.fn((_context: CoreCompactionContext) => ({
			messages: [{ role: "user" as const, content: "Compacted at 90%" }],
		}));
		const prepareTurn = createContextCompactionPrepareTurn({
			providerId: "anthropic",
			modelId: "mock-model",
			providerConfig: {
				providerId: "anthropic",
				modelId: "mock-model",
			} as LlmsProviders.ProviderConfig,
			compaction: { enabled: true, compact },
			logger: undefined,
		});

		const messages: MessageWithMetadata[] = [
			{ role: "user", content: "At the exact compaction boundary" },
		];
		const inputTokens = estimateRequestInputTokens({
			systemPrompt: "You are helpful.",
			messages,
			tools: [],
		});
		const maxInputTokens = inputTokens / 0.9;
		const result = await prepareTurn?.({
			agentId: "agent-1",
			conversationId: "conv-1",
			parentAgentId: null,
			iteration: 1,
			abortSignal: new AbortController().signal,
			systemPrompt: "You are helpful.",
			tools: [],
			messages,
			apiMessages: messages,
			model: {
				id: "mock-model",
				provider: "openai-codex",
				info: { id: "mock-model", maxInputTokens },
			},
		});

		expect(createHandlerMock).not.toHaveBeenCalled();
		expect(compact).toHaveBeenCalledTimes(1);
		const context = compact.mock.calls[0]?.[0];
		expect(context?.budget.request.triggerTokens).toBe(inputTokens);
		expect(context?.budget.request.thresholdRatio).toBe(0.9);
		expect(result?.messages).toEqual([
			{ role: "user", content: "Compacted at 90%" },
		]);
	});

	it("triggers at 81 percent when only contextWindow is available", async () => {
		const compact = vi.fn((_context: CoreCompactionContext) => ({
			messages: [{ role: "user" as const, content: "Compacted at 81%" }],
		}));
		const prepareTurn = createContextCompactionPrepareTurn({
			providerId: "anthropic",
			modelId: "mock-model",
			providerConfig: {
				providerId: "anthropic",
				modelId: "mock-model",
			} as LlmsProviders.ProviderConfig,
			compaction: { enabled: true, compact },
			logger: undefined,
		});
		const messages: MessageWithMetadata[] = [
			{ role: "user", content: "At the context fallback boundary" },
		];
		const inputTokens = estimateRequestInputTokens({
			systemPrompt: "You are helpful.",
			messages,
			tools: [],
		});
		const contextWindow = inputTokens / 0.81;

		const result = await prepareTurn?.({
			agentId: "agent-1",
			conversationId: "conv-1",
			parentAgentId: null,
			iteration: 1,
			abortSignal: new AbortController().signal,
			systemPrompt: "You are helpful.",
			tools: [],
			messages,
			apiMessages: messages,
			model: {
				id: "mock-model",
				provider: "anthropic",
				info: {
					id: "mock-model",
					contextWindow,
				},
			},
		});

		expect(compact).toHaveBeenCalledTimes(1);
		const context = compact.mock.calls[0]?.[0];
		expect(context?.budget.request.maxInputTokens).toBeCloseTo(
			contextWindow * 0.9,
		);
		expect(context?.budget.request.triggerTokens).toBeCloseTo(inputTokens);
		expect(result?.messages).toEqual([
			{ role: "user", content: "Compacted at 81%" },
		]);
	});

	it("includes system prompt and tools in the automatic trigger", async () => {
		const compact = vi.fn((_context: CoreCompactionContext) => ({
			messages: [{ role: "user" as const, content: "Compacted full request" }],
		}));
		const prepareTurn = createContextCompactionPrepareTurn({
			providerId: "anthropic",
			modelId: "mock-model",
			providerConfig: {
				providerId: "anthropic",
				modelId: "mock-model",
			} as LlmsProviders.ProviderConfig,
			compaction: { enabled: true, compact },
			logger: undefined,
		});
		const messages: MessageWithMetadata[] = [
			{ role: "user", content: "small message" },
		];
		const systemPrompt = "s".repeat(3_000);
		const tools = [
			{
				name: "large_tool",
				description: "t".repeat(3_000),
				inputSchema: { type: "object" },
			},
		];

		await prepareTurn?.({
			agentId: "agent-1",
			conversationId: "conv-1",
			parentAgentId: null,
			iteration: 1,
			abortSignal: new AbortController().signal,
			systemPrompt,
			tools,
			messages,
			apiMessages: messages,
			model: {
				id: "mock-model",
				provider: "anthropic",
				info: { id: "mock-model", maxInputTokens: 2_000 },
			},
		});

		expect(createTokenEstimator()(messages[0])).toBeLessThan(1_800);
		expect(
			estimateRequestInputTokens({ systemPrompt, messages, tools }),
		).toBeGreaterThanOrEqual(1_800);
		expect(compact).toHaveBeenCalledTimes(1);
	});

	it("translates full-request targets into attainable message budgets", async () => {
		const messages: MessageWithMetadata[] = [
			{ role: "user", content: `old request ${"u".repeat(800)}` },
			{ role: "assistant", content: `old answer ${"a".repeat(800)}` },
			{ role: "user", content: `latest request ${"l".repeat(800)}` },
		];
		const systemPrompt = "s".repeat(4_000);
		const requestInputTokens = estimateRequestInputTokens({
			systemPrompt,
			messages,
			tools: [],
		});
		const prepareTurn = createContextCompactionPrepareTurn({
			providerId: "anthropic",
			modelId: "mock-model",
			providerConfig: {
				providerId: "anthropic",
				modelId: "mock-model",
			} as LlmsProviders.ProviderConfig,
			compaction: { enabled: true, strategy: "basic" },
			logger: undefined,
		});

		const result = await prepareTurn?.({
			agentId: "agent-1",
			conversationId: "conv-1",
			parentAgentId: null,
			iteration: 1,
			abortSignal: new AbortController().signal,
			systemPrompt,
			tools: [],
			messages,
			apiMessages: messages,
			model: {
				id: "mock-model",
				provider: "anthropic",
				info: {
					id: "mock-model",
					maxInputTokens: requestInputTokens / 0.91,
				},
			},
		});

		expect(result?.messages).toBeDefined();
		expect(result?.messages).not.toEqual(messages);
	});

	it("triggers at 90 percent of maxInputTokens", async () => {
		const compact = vi.fn((_context: CoreCompactionContext) => ({
			messages: [{ role: "user" as const, content: "Compacted by ratio" }],
		}));
		const prepareTurn = createContextCompactionPrepareTurn({
			providerId: "openai-codex",
			modelId: "gpt-5.4-mini",
			providerConfig: {
				providerId: "openai-codex",
				modelId: "gpt-5.4-mini",
			} as LlmsProviders.ProviderConfig,
			compaction: { enabled: true, compact },
			logger: undefined,
		});

		const result = await prepareTurn?.({
			agentId: "agent-1",
			conversationId: "conv-1",
			parentAgentId: null,
			iteration: 1,
			abortSignal: new AbortController().signal,
			systemPrompt: "You are helpful.",
			tools: [],
			messages: [
				{ role: "user", content: "x".repeat(365_000) },
				{ role: "assistant", content: "y".repeat(365_000) },
			],
			apiMessages: [
				{ role: "user", content: "x".repeat(365_000) },
				{ role: "assistant", content: "y".repeat(365_000) },
			],
			model: {
				id: "gpt-5.4-mini",
				provider: "openai-codex",
				info: { id: "gpt-5.4-mini", maxInputTokens: 200_000 },
			},
		});

		expect(createHandlerMock).not.toHaveBeenCalled();
		expect(compact).toHaveBeenCalledTimes(1);
		const context = compact.mock.calls[0]?.[0];
		expect(context?.budget.request.triggerTokens).toBe(180_000);
		expect(context?.budget.request.thresholdRatio).toBe(0.9);
		expect(result?.messages).toEqual([
			{ role: "user", content: "Compacted by ratio" },
		]);
	});

	it("does not subtract maxTokens when maxInputTokens differs from contextWindow", async () => {
		const compact = vi.fn((_context: CoreCompactionContext) => ({
			messages: [
				{ role: "user" as const, content: "Compacted by input budget" },
			],
		}));
		const prepareTurn = createContextCompactionPrepareTurn({
			providerId: "openai-codex",
			modelId: "gpt-5.4-mini",
			providerConfig: {
				providerId: "openai-codex",
				modelId: "gpt-5.4-mini",
			} as LlmsProviders.ProviderConfig,
			compaction: { enabled: true, compact },
			logger: undefined,
		});
		const messages: MessageWithMetadata[] = [
			{
				role: "user",
				content: "large prompt ".repeat(20_000),
			},
		];

		const result = await prepareTurn?.({
			agentId: "agent-1",
			conversationId: "conv-1",
			parentAgentId: null,
			iteration: 1,
			abortSignal: new AbortController().signal,
			systemPrompt: "You are helpful.",
			tools: [],
			messages,
			apiMessages: messages,
			model: {
				id: "gpt-5.4-mini",
				provider: "openai-codex",
				info: {
					id: "gpt-5.4-mini",
					contextWindow: 400_000,
					maxInputTokens: 200_000,
					maxTokens: 128_000,
				},
			},
		});

		expect(compact).not.toHaveBeenCalled();
		expect(result).toBeUndefined();
	});

	it("targets basic compaction at half the input budget for long conversations", async () => {
		const compact = vi.fn((_context: CoreCompactionContext) => ({
			messages: [
				{ role: "user" as const, content: "Compacted by target budget" },
			],
		}));
		const prepareTurn = createContextCompactionPrepareTurn({
			providerId: "openai-codex",
			modelId: "gpt-5.5",
			providerConfig: {
				providerId: "openai-codex",
				modelId: "gpt-5.5",
			} as LlmsProviders.ProviderConfig,
			compaction: { enabled: true, strategy: "basic", compact },
			logger: undefined,
		});
		const messages: MessageWithMetadata[] = [
			{ role: "user", content: "turn 1" },
			{ role: "assistant", content: "answer 1" },
			{ role: "user", content: "turn 2" },
			{ role: "assistant", content: "answer 2" },
			{ role: "user", content: "turn 3" },
			{ role: "assistant", content: "answer 3" },
			{ role: "user", content: "turn 4" },
			{ role: "assistant", content: "answer 4" },
			{ role: "user", content: "turn 5" },
			{ role: "assistant", content: "answer 5" },
			{ role: "user", content: "large prompt ".repeat(70_000) },
		];

		await prepareTurn?.({
			agentId: "agent-1",
			conversationId: "conv-1",
			parentAgentId: null,
			iteration: 1,
			abortSignal: new AbortController().signal,
			systemPrompt: "You are helpful.",
			tools: [],
			messages,
			apiMessages: messages,
			model: {
				id: "gpt-5.5",
				provider: "openai-codex",
				info: {
					id: "gpt-5.5",
					maxInputTokens: 272_000,
					maxTokens: 128_000,
				},
			},
		});

		expect(compact).toHaveBeenCalledTimes(1);
		const context = compact.mock.calls[0]?.[0];
		expect(context?.budget.request.triggerTokens).toBe(244_800);
		expect(context?.budget.request.targetTokens).toBe(136_000);
		expect(context?.budget.messages.targetTokens).toBe(
			(context?.budget.request.targetTokens ?? 0) -
				(context?.budget.request.overheadTokens ?? 0),
		);
	});

	it("keeps the long-conversation target below the fixed trigger", async () => {
		const compact = vi.fn((_context: CoreCompactionContext) => ({
			messages: [
				{ role: "user" as const, content: "Compacted by low threshold" },
			],
		}));
		const prepareTurn = createContextCompactionPrepareTurn({
			providerId: "anthropic",
			modelId: "mock-model",
			providerConfig: {
				providerId: "anthropic",
				modelId: "mock-model",
			} as LlmsProviders.ProviderConfig,
			compaction: {
				enabled: true,
				strategy: "basic",
				compact,
			},
			logger: undefined,
		});
		const messages: MessageWithMetadata[] = [
			{ role: "user", content: "turn 1" },
			{ role: "assistant", content: "answer 1" },
			{ role: "user", content: "turn 2" },
			{ role: "assistant", content: "answer 2" },
			{ role: "user", content: "turn 3" },
			{ role: "assistant", content: "answer 3" },
			{ role: "user", content: "turn 4" },
			{ role: "assistant", content: "answer 4" },
			{ role: "user", content: "turn 5" },
			{ role: "assistant", content: "answer 5" },
			{ role: "user", content: "large prompt ".repeat(20) },
		];

		await prepareTurn?.({
			agentId: "agent-1",
			conversationId: "conv-1",
			parentAgentId: null,
			iteration: 1,
			abortSignal: new AbortController().signal,
			systemPrompt: "You are helpful.",
			tools: [],
			messages,
			apiMessages: messages,
			model: {
				id: "mock-model",
				provider: "anthropic",
				info: {
					id: "mock-model",
					maxInputTokens: 100,
					maxTokens: 20,
				},
			},
		});

		expect(compact).toHaveBeenCalledTimes(1);
		const context = compact.mock.calls[0]?.[0];
		expect(context?.budget.request.triggerTokens).toBe(90);
		expect(context?.budget.request.targetTokens).toBe(50);
		expect(context?.budget.messages.targetTokens).toBe(
			Math.max(
				1,
				(context?.budget.request.targetTokens ?? 0) -
					(context?.budget.request.overheadTokens ?? 0),
			),
		);
	});

	it("uses a conservative input budget when only contextWindow is reported", async () => {
		const compact = vi.fn((_context: CoreCompactionContext) => ({
			messages: [
				{ role: "user" as const, content: "Compacted by derived input budget" },
			],
		}));
		const prepareTurn = createContextCompactionPrepareTurn({
			providerId: "openai-codex",
			modelId: "gpt-5.5",
			providerConfig: {
				providerId: "openai-codex",
				modelId: "gpt-5.5",
			} as LlmsProviders.ProviderConfig,
			compaction: { enabled: true, compact },
			logger: undefined,
		});
		const messages: MessageWithMetadata[] = [
			{
				role: "user",
				content: "large prompt ".repeat(80_000),
			},
		];

		const result = await prepareTurn?.({
			agentId: "agent-1",
			conversationId: "conv-1",
			parentAgentId: null,
			iteration: 1,
			abortSignal: new AbortController().signal,
			systemPrompt: "You are helpful.",
			tools: [],
			messages,
			apiMessages: messages,
			model: {
				id: "gpt-5.5",
				provider: "openai-codex",
				info: {
					id: "gpt-5.5",
					contextWindow: 400_000,
					maxTokens: 128_000,
				},
			},
		});

		expect(compact).toHaveBeenCalledTimes(1);
		const context = compact.mock.calls[0]?.[0];
		expect(context?.budget.request.maxInputTokens).toBe(360_000);
		expect(context?.budget.request.triggerTokens).toBe(324_000);
		expect(context?.budget.request.thresholdRatio).toBe(0.9);
		expect(result?.messages).toEqual([
			{ role: "user", content: "Compacted by derived input budget" },
		]);
	});

	it("uses the lower split input budget when it is below context-derived input budget", async () => {
		const compact = vi.fn((_context: CoreCompactionContext) => ({
			messages: [
				{ role: "user" as const, content: "Compacted by split input" },
			],
		}));
		const prepareTurn = createContextCompactionPrepareTurn({
			providerId: "openai-codex",
			modelId: "gpt-5.5",
			providerConfig: {
				providerId: "openai-codex",
				modelId: "gpt-5.5",
			} as LlmsProviders.ProviderConfig,
			compaction: { enabled: true, compact },
			logger: undefined,
		});
		const messages: MessageWithMetadata[] = [
			{
				role: "user",
				content: "large prompt ".repeat(60_000),
			},
		];

		const result = await prepareTurn?.({
			agentId: "agent-1",
			conversationId: "conv-1",
			parentAgentId: null,
			iteration: 1,
			abortSignal: new AbortController().signal,
			systemPrompt: "You are helpful.",
			tools: [],
			messages,
			apiMessages: messages,
			model: {
				id: "gpt-5.5",
				provider: "openai-codex",
				info: {
					id: "gpt-5.5",
					contextWindow: 400_000,
					maxInputTokens: 200_000,
					maxTokens: 128_000,
				},
			},
		});

		expect(compact).toHaveBeenCalledTimes(1);
		const context = compact.mock.calls[0]?.[0];
		expect(context?.budget.request.maxInputTokens).toBe(200_000);
		expect(context?.budget.request.triggerTokens).toBe(180_000);
		expect(context?.budget.request.thresholdRatio).toBe(0.9);
		expect(result?.messages).toEqual([
			{ role: "user", content: "Compacted by split input" },
		]);
	});

	it("uses contextWindow when maxTokens leaves no input budget", async () => {
		const compact = vi.fn((_context: CoreCompactionContext) => ({
			messages: [{ role: "user" as const, content: "Compacted by fallback" }],
		}));
		const prepareTurn = createContextCompactionPrepareTurn({
			providerId: "openai-codex",
			modelId: "large-output-model",
			providerConfig: {
				providerId: "openai-codex",
				modelId: "large-output-model",
			} as LlmsProviders.ProviderConfig,
			compaction: { enabled: true, compact },
			logger: undefined,
		});

		const result = await prepareTurn?.({
			agentId: "agent-1",
			conversationId: "conv-1",
			parentAgentId: null,
			iteration: 1,
			abortSignal: new AbortController().signal,
			systemPrompt: "You are helpful.",
			tools: [],
			messages: [{ role: "user", content: "small prompt" }],
			apiMessages: [{ role: "user", content: "small prompt" }],
			model: {
				id: "large-output-model",
				provider: "openai-codex",
				info: {
					id: "large-output-model",
					maxInputTokens: 200_000,
					contextWindow: 200_000,
					maxTokens: 200_000,
				},
			},
		});

		expect(compact).not.toHaveBeenCalled();
		expect(result).toBeUndefined();
	});

	it("does not compact early when maxInputTokens equals contextWindow", async () => {
		const compact = vi.fn((_context: CoreCompactionContext) => ({
			messages: [{ role: "user" as const, content: "Compacted by fallback" }],
		}));
		const prepareTurn = createContextCompactionPrepareTurn({
			providerId: "openrouter",
			modelId: "minimax/minimax-m3",
			providerConfig: {
				providerId: "openrouter",
				modelId: "minimax/minimax-m3",
			} as LlmsProviders.ProviderConfig,
			compaction: { enabled: true, strategy: "basic", compact },
			logger: undefined,
		});
		const messages: MessageWithMetadata[] = [
			{
				role: "user",
				content: "regex prompt ".repeat(3_000),
			},
		];

		const result = await prepareTurn?.({
			agentId: "agent-1",
			conversationId: "conv-1",
			parentAgentId: null,
			iteration: 1,
			abortSignal: new AbortController().signal,
			systemPrompt: "You are helpful.",
			tools: [],
			messages,
			apiMessages: messages,
			model: {
				id: "minimax/minimax-m3",
				provider: "openrouter",
				info: {
					id: "minimax/minimax-m3",
					contextWindow: 524_288,
					maxInputTokens: 524_288,
					maxTokens: 512_000,
				},
			},
		});

		expect(compact).not.toHaveBeenCalled();
		expect(result).toBeUndefined();
	});

	it("triggers compaction from provider-sized tool result payloads", async () => {
		const compact = vi.fn((_context: CoreCompactionContext) => ({
			messages: [
				{ role: "user" as const, content: "Compacted provider payload" },
			],
		}));
		const prepareTurn = createContextCompactionPrepareTurn({
			providerId: "openai-codex",
			modelId: "gpt-5.4-mini",
			providerConfig: {
				providerId: "openai-codex",
				modelId: "gpt-5.4-mini",
			} as LlmsProviders.ProviderConfig,
			compaction: { enabled: true, compact },
			logger: undefined,
		});
		const largeToolResult = "x".repeat(800_000);
		const messages: LlmsProviders.Message[] = [
			{ role: "user", content: "Read a large file" },
			{
				role: "assistant",
				content: [
					{
						type: "tool_use",
						id: "tool-large",
						name: "read_files",
						input: { file_paths: ["/tmp/large.txt"] },
					},
				],
			},
			{
				role: "user",
				content: [
					{
						type: "tool_result",
						tool_use_id: "tool-large",
						name: "tool",
						content: [{ type: "text", text: largeToolResult }],
					},
				],
			},
		];

		const result = await prepareTurn?.({
			agentId: "agent-1",
			conversationId: "conv-1",
			parentAgentId: null,
			iteration: 1,
			abortSignal: new AbortController().signal,
			systemPrompt: "You are helpful.",
			tools: [],
			messages,
			apiMessages: messages,
			model: {
				id: "gpt-5.4-mini",
				provider: "openai-codex",
				info: { id: "gpt-5.4-mini", maxInputTokens: 272_000 },
			},
		});

		expect(createHandlerMock).not.toHaveBeenCalled();
		expect(compact).toHaveBeenCalledTimes(1);
		const context = compact.mock.calls[0]?.[0];
		expect(context?.budget.request.triggerTokens).toBe(244_800);
		expect(context?.budget.request.utilizationRatio).toBeGreaterThan(0.9);
		expect(result?.messages).toEqual([
			{ role: "user", content: "Compacted provider payload" },
		]);
	});

	it("does not compact below the fixed 90 percent threshold", async () => {
		const compact = vi.fn((_context: CoreCompactionContext) => ({
			messages: [{ role: "user" as const, content: "Compacted explicitly" }],
		}));
		const prepareTurn = createContextCompactionPrepareTurn({
			providerId: "anthropic",
			modelId: "mock-model",
			providerConfig: {
				providerId: "anthropic",
				modelId: "mock-model",
			} as LlmsProviders.ProviderConfig,
			compaction: { enabled: true, compact },
			logger: undefined,
		});

		const result = await prepareTurn?.({
			agentId: "agent-1",
			conversationId: "conv-1",
			parentAgentId: null,
			iteration: 1,
			abortSignal: new AbortController().signal,
			systemPrompt: "You are helpful.",
			tools: [],
			messages: [
				{ role: "user", content: "Short request" },
				{ role: "assistant", content: "Short reply" },
			],
			apiMessages: [
				{ role: "user", content: "Short request" },
				{ role: "assistant", content: "Short reply" },
			],
			model: {
				id: "mock-model",
				provider: "anthropic",
				info: { id: "mock-model", maxInputTokens: 100 },
			},
		});

		expect(createHandlerMock).not.toHaveBeenCalled();
		expect(compact).not.toHaveBeenCalled();
		expect(result).toBeUndefined();
	});

	it("manual mode forces compaction below the auto threshold", async () => {
		const compact = vi.fn((_context: CoreCompactionContext) => ({
			messages: [{ role: "user" as const, content: "Compacted manually" }],
		}));
		const prepareTurn = createContextCompactionPrepareTurn(
			{
				providerId: "anthropic",
				modelId: "mock-model",
				providerConfig: {
					providerId: "anthropic",
					modelId: "mock-model",
				} as LlmsProviders.ProviderConfig,
				compaction: {
					enabled: true,
					compact,
				},
				logger: undefined,
			},
			{ mode: "manual" },
		);

		const result = await prepareTurn?.({
			agentId: "agent-1",
			conversationId: "conv-1",
			parentAgentId: null,
			iteration: 1,
			abortSignal: new AbortController().signal,
			systemPrompt: "You are helpful.",
			tools: [],
			messages: [
				{ role: "user", content: "Short request" },
				{ role: "assistant", content: "Short reply" },
			],
			apiMessages: [
				{ role: "user", content: "Short request" },
				{ role: "assistant", content: "Short reply" },
			],
			model: {
				id: "mock-model",
				provider: "anthropic",
				info: { id: "mock-model", maxInputTokens: 100 },
			},
		});

		expect(compact).toHaveBeenCalledTimes(1);
		const context = compact.mock.calls[0]?.[0];
		expect(context?.budget.request.maxInputTokens).toBe(100);
		expect(context?.budget.request.triggerTokens).toBe(90);
		expect(context?.budget.messages.targetTokens).toBeLessThan(
			context?.budget.messages.triggerTokens ?? 0,
		);
		expect(result?.messages).toEqual([
			{ role: "user", content: "Compacted manually" },
		]);
	});

	it("manual mode lowers the agentic preserve budget below the default floor", async () => {
		createHandlerMock.mockReturnValue({
			createMessage: vi.fn(() =>
				streamChunks([
					{
						type: "text",
						id: "summary-manual",
						text: "## Goal\nManual compact\n\n## Next\nContinue",
					},
					{ type: "done", id: "summary-manual", success: true },
				]),
			),
		});
		const repeatedText = "manual compact content ".repeat(100);
		const prepareTurn = createContextCompactionPrepareTurn(
			{
				providerId: "anthropic",
				modelId: "mock-model",
				providerConfig: {
					providerId: "anthropic",
					modelId: "mock-model",
				} as LlmsProviders.ProviderConfig,
				compaction: {
					enabled: true,
					strategy: "agentic",
				},
				logger: undefined,
			},
			{ mode: "manual" },
		);

		const result = await prepareTurn?.({
			agentId: "agent-1",
			conversationId: "conv-1",
			parentAgentId: null,
			iteration: 1,
			abortSignal: new AbortController().signal,
			systemPrompt: "You are helpful.",
			tools: [],
			messages: [
				{ role: "user", content: `Old request ${repeatedText}` },
				{ role: "assistant", content: `Old reply ${repeatedText}` },
				{ role: "user", content: `Latest request ${repeatedText}` },
				{ role: "assistant", content: `Latest reply ${repeatedText}` },
			],
			apiMessages: [
				{ role: "user", content: `Old request ${repeatedText}` },
				{ role: "assistant", content: `Old reply ${repeatedText}` },
				{ role: "user", content: `Latest request ${repeatedText}` },
				{ role: "assistant", content: `Latest reply ${repeatedText}` },
			],
			model: {
				id: "mock-model",
				provider: "anthropic",
				info: { id: "mock-model", maxInputTokens: 10_000 },
			},
		});

		expect(createHandlerMock).toHaveBeenCalledTimes(1);
		expect(result?.messages[0]).toMatchObject({
			role: "user",
			metadata: expect.objectContaining({
				kind: "compaction_summary",
			}),
		});
		expect(result?.messages.length).toBeLessThan(4);
	});

	it("automatic agentic compaction clamps preservation to a small model budget", async () => {
		createHandlerMock.mockReturnValue({
			createMessage: vi.fn(() =>
				streamChunks([
					{
						type: "text",
						id: "summary-auto-small",
						text: "## Goal\nCompact a small context\n\n## Next\nContinue",
					},
					{ type: "done", id: "summary-auto-small", success: true },
				]),
			),
		});
		const repeatedText = "small model content ".repeat(100);
		const messages: MessageWithMetadata[] = [
			{ role: "user", content: `Old request ${repeatedText}` },
			{ role: "assistant", content: `Old reply ${repeatedText}` },
			{ role: "user", content: `Latest request ${repeatedText}` },
			{ role: "assistant", content: `Latest reply ${repeatedText}` },
		];
		const prepareTurn = createContextCompactionPrepareTurn({
			providerId: "anthropic",
			modelId: "small-model",
			providerConfig: {
				providerId: "anthropic",
				modelId: "small-model",
			} as LlmsProviders.ProviderConfig,
			compaction: { enabled: true, strategy: "agentic" },
			logger: undefined,
		});

		const result = await prepareTurn?.({
			agentId: "agent-1",
			conversationId: "conv-1",
			parentAgentId: null,
			iteration: 1,
			abortSignal: new AbortController().signal,
			systemPrompt: "You are helpful.",
			tools: [],
			messages,
			apiMessages: messages,
			model: {
				id: "small-model",
				provider: "anthropic",
				info: { id: "small-model", maxInputTokens: 2_000 },
			},
		});

		expect(createHandlerMock).toHaveBeenCalledTimes(1);
		expect(result?.messages[0]).toMatchObject({
			role: "user",
			metadata: expect.objectContaining({ kind: "compaction_summary" }),
		});
		expect(result?.messages.length).toBeLessThan(messages.length);
	});

	it("drops old user image blocks during basic compaction sanitization", () => {
		const messages: LlmsProviders.Message[] = [
			{
				role: "user",
				content: [
					{ type: "text", text: "  Older user turn  " },
					{ type: "image", data: "abc", mediaType: "image/png" },
				],
			},
			{ role: "assistant", content: "Older assistant response" },
			{ role: "user", content: "Latest user turn" },
		];

		const result = runBasicCompaction({
			context: {
				agentId: "agent-1",
				conversationId: "conv-1",
				parentAgentId: null,
				iteration: 1,
				messages,
				model: {
					id: "mock-model",
					provider: "anthropic",
					info: { id: "mock-model", maxInputTokens: 100 },
				},
				mode: "manual",
				budget: {
					request: {
						inputTokens: 10,
						maxInputTokens: 100,
						triggerTokens: 100,
						targetTokens: 100,
						overheadTokens: 0,
						thresholdRatio: 1,
						utilizationRatio: 0.1,
					},
					messages: {
						inputTokens: 10,
						triggerTokens: 100,
						targetTokens: 100,
					},
				},
			},
			estimateMessageTokens: createTokenEstimator(),
		});

		// The older turn's image is dropped, but its concluding assistant
		// answer is preserved as a real message.
		expect(result?.messages).toHaveLength(3);
		expect(result?.messages[0]?.content).toEqual([
			{ type: "text", text: "Older user turn" },
		]);
		expect(result?.messages[1]).toMatchObject({
			role: "assistant",
			content: "Older assistant response",
		});
		expect(result?.messages[2]?.content).toBe("Latest user turn");
	});

	it("does not compact when only pre-truncation messages exceed the threshold", async () => {
		const prepareTurn = createContextCompactionPrepareTurn({
			providerId: "anthropic",
			modelId: "mock-model",
			providerConfig: {
				providerId: "anthropic",
				modelId: "mock-model",
			} as LlmsProviders.ProviderConfig,
			compaction: {
				enabled: true,
			},
			logger: undefined,
		});
		expect(prepareTurn).toBeDefined();

		const result = await prepareTurn?.({
			agentId: "agent-1",
			conversationId: "conv-1",
			parentAgentId: null,
			iteration: 1,
			abortSignal: new AbortController().signal,
			systemPrompt: "You are helpful.",
			tools: [],
			messages: [
				{ role: "user", content: "Initial request" },
				{
					role: "user",
					content: [
						{
							type: "tool_result",
							tool_use_id: "tool-1",
							name: "tool",
							content: "x".repeat(1000),
						},
					],
				},
			],
			apiMessages: [
				{ role: "user", content: "Initial request" },
				{
					role: "user",
					content: [
						{
							type: "tool_result",
							tool_use_id: "tool-1",
							name: "tool",
							content: "x".repeat(100),
						},
					],
				},
			],
			model: {
				id: "mock-model",
				provider: "anthropic",
				info: { id: "mock-model", maxInputTokens: 100 },
			},
		});

		expect(createHandlerMock).not.toHaveBeenCalled();
		expect(result).toBeUndefined();
	});

	// ------------------------------------------------------------------
	// Telemetry coverage — task.compaction_executed / task.compaction_skipped
	// ------------------------------------------------------------------

	it("emits task.compaction_executed telemetry after a successful basic compaction", async () => {
		const captureCalls: Array<{
			event: string;
			properties?: Record<string, unknown>;
		}> = [];
		const telemetry = {
			capture: (call: {
				event: string;
				properties?: Record<string, unknown>;
			}) => captureCalls.push(call),
			captureRequired: () => {},
			setDistinctId: () => {},
			updateCommonProperties: () => {},
			identify: () => {},
		} as unknown as Parameters<
			typeof createContextCompactionPrepareTurn
		>[0]["telemetry"];

		const prepareTurn = createContextCompactionPrepareTurn({
			providerId: "anthropic",
			modelId: "mock-model",
			providerConfig: {
				providerId: "anthropic",
				modelId: "mock-model",
			} as LlmsProviders.ProviderConfig,
			compaction: {
				enabled: true,
				strategy: "basic",
			},
			telemetry,
			sessionId: "ulid-test-1",
		});

		const filler = "x".repeat(200);
		const messages: LlmsProviders.Message[] = [
			{ role: "user", content: "Original task" },
			{ role: "assistant", content: `Old answer ${filler}` },
			{ role: "user", content: `Older user followup ${filler}` },
			{ role: "assistant", content: `Older assistant ${filler}` },
			{ role: "user", content: "Latest user question" },
		];

		const result = await prepareTurn?.({
			agentId: "agent-1",
			conversationId: "conv-1",
			parentAgentId: null,
			iteration: 1,
			abortSignal: new AbortController().signal,
			systemPrompt: "",
			tools: [],
			messages,
			apiMessages: messages,
			model: {
				id: "mock-model",
				provider: "anthropic",
				info: { id: "mock-model", maxInputTokens: 100 },
			},
		});

		expect(result?.messages).toBeDefined();
		const executed = captureCalls.find(
			(call) => call.event === "task.compaction_executed",
		);
		expect(executed).toBeDefined();
		const props = executed?.properties as Record<string, unknown>;
		expect(props.strategy).toBe("basic");
		expect(props.mode).toBe("auto");
		expect(props.ulid).toBe("ulid-test-1");
		expect(props.provider).toBe("anthropic");
		expect(props.modelId).toBe("mock-model");
		expect(props.agentId).toBe("agent-1");
		expect(props.conversationId).toBe("conv-1");
		expect(typeof props.durationMs).toBe("number");
		expect(typeof props.tokensBefore).toBe("number");
		expect(typeof props.tokensAfter).toBe("number");
		expect(props.messagesBefore).toBe(messages.length);
		expect(typeof props.messagesAfter).toBe("number");
		expect(props.tokensSaved).toBe(
			(props.tokensBefore as number) - (props.tokensAfter as number),
		);
	});

	it("marks strategy as 'custom' when a user-supplied compact callback is used", async () => {
		const captureCalls: Array<{
			event: string;
			properties?: Record<string, unknown>;
		}> = [];
		const telemetry = {
			capture: (call: {
				event: string;
				properties?: Record<string, unknown>;
			}) => captureCalls.push(call),
			captureRequired: () => {},
			setDistinctId: () => {},
			updateCommonProperties: () => {},
			identify: () => {},
		} as unknown as Parameters<
			typeof createContextCompactionPrepareTurn
		>[0]["telemetry"];

		const customCompact = vi.fn(async () => ({
			messages: [
				{ role: "user", content: "trimmed" },
			] as LlmsProviders.Message[],
		}));

		const prepareTurn = createContextCompactionPrepareTurn({
			providerId: "anthropic",
			modelId: "mock-model",
			providerConfig: {
				providerId: "anthropic",
				modelId: "mock-model",
			} as LlmsProviders.ProviderConfig,
			compaction: {
				enabled: true,
				strategy: "basic", // ignored when `compact` is provided
				compact: customCompact,
			},
			telemetry,
		});

		const messages: LlmsProviders.Message[] = [
			{ role: "user", content: "Original task" },
			{ role: "assistant", content: "x".repeat(500) },
			{ role: "user", content: "Latest" },
		];

		await prepareTurn?.({
			agentId: "agent-1",
			conversationId: "conv-1",
			parentAgentId: null,
			iteration: 2,
			abortSignal: new AbortController().signal,
			systemPrompt: "",
			tools: [],
			messages,
			apiMessages: messages,
			model: {
				id: "mock-model",
				provider: "anthropic",
				info: { id: "mock-model", maxInputTokens: 100 },
			},
		});

		expect(customCompact).toHaveBeenCalledTimes(1);
		const executed = captureCalls.find(
			(call) => call.event === "task.compaction_executed",
		);
		expect(executed).toBeDefined();
		expect((executed?.properties as Record<string, unknown>).strategy).toBe(
			"custom",
		);
	});

	it("reports executed compaction telemetry in full-request token units", async () => {
		const captureCalls: Array<{
			event: string;
			properties?: Record<string, unknown>;
		}> = [];
		const telemetry = {
			capture: (call: {
				event: string;
				properties?: Record<string, unknown>;
			}) => captureCalls.push(call),
			captureRequired: () => {},
			setDistinctId: () => {},
			updateCommonProperties: () => {},
			identify: () => {},
		} as unknown as Parameters<
			typeof createContextCompactionPrepareTurn
		>[0]["telemetry"];

		const compact = vi.fn(async () => ({
			messages: [{ role: "user" as const, content: "trimmed" }],
		}));
		const prepareTurn = createContextCompactionPrepareTurn({
			providerId: "anthropic",
			modelId: "mock-model",
			providerConfig: {
				providerId: "anthropic",
				modelId: "mock-model",
			} as LlmsProviders.ProviderConfig,
			compaction: {
				enabled: true,
				strategy: "basic",
				compact,
			},
			telemetry,
		});
		const messages: LlmsProviders.Message[] = [
			{ role: "user", content: "Original task" },
			{ role: "assistant", content: "short answer" },
			{ role: "user", content: "Latest" },
		];
		const apiMessages: LlmsProviders.Message[] = [
			...messages,
			{ role: "assistant", content: "provider-only payload ".repeat(1_000) },
		];

		await prepareTurn?.({
			agentId: "agent-1",
			conversationId: "conv-1",
			parentAgentId: null,
			iteration: 3,
			abortSignal: new AbortController().signal,
			systemPrompt: "",
			tools: [],
			messages,
			apiMessages,
			model: {
				id: "mock-model",
				provider: "anthropic",
				info: { id: "mock-model", maxInputTokens: 100 },
			},
		});

		expect(compact).toHaveBeenCalledTimes(1);
		const executed = captureCalls.find(
			(call) => call.event === "task.compaction_executed",
		);
		const props = executed?.properties as Record<string, unknown>;
		expect(props.tokensBefore as number).toBeGreaterThanOrEqual(
			props.triggerTokens as number,
		);
		expect(props.tokensSaved).toBe(
			(props.tokensBefore as number) - (props.tokensAfter as number),
		);
		expect(props.tokensSaved as number).toBeGreaterThanOrEqual(0);
	});

	it("emits task.compaction_skipped when the strategy returns undefined", async () => {
		const emitStatusNotice = vi.fn();
		const captureCalls: Array<{
			event: string;
			properties?: Record<string, unknown>;
		}> = [];
		const telemetry = {
			capture: (call: {
				event: string;
				properties?: Record<string, unknown>;
			}) => captureCalls.push(call),
			captureRequired: () => {},
			setDistinctId: () => {},
			updateCommonProperties: () => {},
			identify: () => {},
		} as unknown as Parameters<
			typeof createContextCompactionPrepareTurn
		>[0]["telemetry"];

		// Force the trigger to fire (small budget vs large transcript) but
		// supply a `compact` callback that intentionally returns undefined
		// so the wrapper records a skip.
		const prepareTurn = createContextCompactionPrepareTurn({
			providerId: "anthropic",
			modelId: "mock-model",
			providerConfig: {
				providerId: "anthropic",
				modelId: "mock-model",
			} as LlmsProviders.ProviderConfig,
			compaction: {
				enabled: true,
				strategy: "basic",
				compact: async () => undefined,
			},
			telemetry,
			sessionId: "ulid-test-skip",
		});

		const messages: LlmsProviders.Message[] = [
			{ role: "user", content: "Original task" },
			{ role: "assistant", content: "x".repeat(500) },
			{ role: "user", content: "Latest" },
		];
		const apiMessages: LlmsProviders.Message[] = [
			{ role: "user", content: "api-shaped ".repeat(500) },
		];
		const estimateMessageTokens = createTokenEstimator();
		const sessionInputTokens = messages.reduce(
			(total, message) => total + estimateMessageTokens(message),
			0,
		);
		const apiInputTokens = apiMessages.reduce(
			(total, message) => total + estimateMessageTokens(message),
			0,
		);
		const requestInputTokens = estimateRequestInputTokens({
			systemPrompt: "",
			messages: apiMessages,
			tools: [],
		});
		expect(apiInputTokens).not.toBe(sessionInputTokens);

		const result = await prepareTurn?.({
			agentId: "agent-1",
			conversationId: "conv-1",
			parentAgentId: null,
			iteration: 3,
			emitStatusNotice,
			abortSignal: new AbortController().signal,
			systemPrompt: "",
			tools: [],
			messages,
			apiMessages,
			model: {
				id: "mock-model",
				provider: "anthropic",
				info: { id: "mock-model", maxInputTokens: 100 },
			},
		});

		expect(result).toBeUndefined();
		const skipped = captureCalls.find(
			(call) => call.event === "task.compaction_skipped",
		);
		expect(skipped).toBeDefined();
		const props = skipped?.properties as Record<string, unknown>;
		expect(props.strategy).toBe("custom");
		expect(props.mode).toBe("auto");
		expect(props.reason).toBe("no_result");
		expect(emitStatusNotice).toHaveBeenLastCalledWith(
			"auto-compaction-skipped",
			expect.objectContaining({
				kind: "auto_compaction",
				phase: "skipped",
			}),
		);
		expect(props.ulid).toBe("ulid-test-skip");
		expect(props.tokensBefore).toBe(requestInputTokens);
		expect(typeof props.durationMs).toBe("number");
		expect(
			captureCalls.find((call) => call.event === "task.compaction_executed"),
		).toBeUndefined();
	});

	it("tags telemetry mode as 'manual' when prepareTurn is run with mode: manual", async () => {
		const captureCalls: Array<{
			event: string;
			properties?: Record<string, unknown>;
		}> = [];
		const telemetry = {
			capture: (call: {
				event: string;
				properties?: Record<string, unknown>;
			}) => captureCalls.push(call),
			captureRequired: () => {},
			setDistinctId: () => {},
			updateCommonProperties: () => {},
			identify: () => {},
		} as unknown as Parameters<
			typeof createContextCompactionPrepareTurn
		>[0]["telemetry"];

		const prepareTurn = createContextCompactionPrepareTurn(
			{
				providerId: "anthropic",
				modelId: "mock-model",
				providerConfig: {
					providerId: "anthropic",
					modelId: "mock-model",
				} as LlmsProviders.ProviderConfig,
				compaction: {
					enabled: true,
					strategy: "basic",
				},
				telemetry,
			},
			{ mode: "manual" },
		);

		const messages: LlmsProviders.Message[] = [
			{ role: "user", content: "Original task" },
			{ role: "assistant", content: "x".repeat(500) },
			{ role: "user", content: "Older followup" },
			{ role: "assistant", content: "x".repeat(500) },
			{ role: "user", content: "Latest" },
		];

		await prepareTurn?.({
			agentId: "agent-1",
			conversationId: "conv-1",
			parentAgentId: null,
			iteration: 4,
			abortSignal: new AbortController().signal,
			systemPrompt: "",
			tools: [],
			messages,
			apiMessages: messages,
			model: {
				id: "mock-model",
				provider: "anthropic",
				info: { id: "mock-model", maxInputTokens: 100_000 },
			},
		});

		const compactionEvent = captureCalls.find(
			(call) =>
				call.event === "task.compaction_executed" ||
				call.event === "task.compaction_skipped",
		);
		expect(compactionEvent).toBeDefined();
		expect((compactionEvent?.properties as Record<string, unknown>).mode).toBe(
			"manual",
		);
	});

	it("does not immediately re-trigger basic compaction on the next turn after accounting for the protected tail", async () => {
		const prepareTurn = createContextCompactionPrepareTurn({
			providerId: "openai-codex",
			modelId: "mock-model",
			providerConfig: {
				providerId: "openai-codex",
				modelId: "mock-model",
			} as LlmsProviders.ProviderConfig,
			compaction: { enabled: true, strategy: "basic" },
			logger: undefined,
		});
		const estimateMessageTokens = createTokenEstimator();
		const model = {
			id: "mock-model",
			provider: "openai-codex",
			info: { id: "mock-model", maxInputTokens: 300 },
		};
		const messages: LlmsProviders.Message[] = [
			{ role: "user", content: "old user context ".repeat(80) },
			{ role: "assistant", content: "old assistant context ".repeat(80) },
			{ role: "user", content: "current request" },
		];
		const triggerTokens = 270;
		const firstResult = await prepareTurn?.({
			agentId: "agent-1",
			conversationId: "conv-1",
			parentAgentId: null,
			iteration: 1,
			abortSignal: new AbortController().signal,
			systemPrompt: "You are helpful.",
			tools: [],
			messages,
			apiMessages: messages,
			model,
		});

		expect(firstResult?.messages).toBeDefined();
		const firstAfterTokens = firstResult?.messages.reduce(
			(total, message) => total + estimateMessageTokens(message),
			0,
		);
		expect(firstAfterTokens).toBeLessThanOrEqual(triggerTokens);

		const nextTurnMessages: LlmsProviders.Message[] = [
			...(firstResult?.messages ?? []),
			{ role: "assistant", content: "short answer" },
			{ role: "user", content: "next request" },
		];
		const secondResult = await prepareTurn?.({
			agentId: "agent-1",
			conversationId: "conv-1",
			parentAgentId: null,
			iteration: 2,
			abortSignal: new AbortController().signal,
			systemPrompt: "You are helpful.",
			tools: [],
			messages: nextTurnMessages,
			apiMessages: nextTurnMessages,
			model,
		});

		expect(secondResult).toBeUndefined();
	});

	it("projects existing sidecar state without a compact fn (manual /compact with auto-compaction disabled)", async () => {
		const originalMessages: LlmsProviders.Message[] = [
			{ role: "user", content: "original request" },
			{ role: "assistant", content: "original answer" },
		];
		const compactedMessages: LlmsProviders.Message[] = [
			{ role: "user", content: "summary of the session so far" },
		];
		const existingState = createSessionCompactionState({
			sourceMessages: originalMessages,
			compactedMessages,
			updatedAt: "2026-01-01T00:00:00.000Z",
		});
		const saveState = vi.fn();
		const prepareTurn = createCompactionStateAwarePrepareTurn({
			compact: undefined,
			getState: () => existingState,
			prepareApiMessages: async (messages) => messages,
			saveState,
		});
		const currentMessages: LlmsProviders.Message[] = [
			...originalMessages,
			{ role: "user", content: "follow-up request" },
		];

		const result = await prepareTurn({
			agentId: "agent-1",
			conversationId: "conv-1",
			parentAgentId: null,
			iteration: 1,
			abortSignal: new AbortController().signal,
			systemPrompt: "",
			tools: [],
			messages: currentMessages,
			apiMessages: currentMessages,
			model: {
				id: "mock-model",
				provider: "anthropic",
				info: { id: "mock-model", maxInputTokens: 100_000 },
			},
		});

		expect(result?.messages).toEqual([
			...compactedMessages,
			{ role: "user", content: "follow-up request" },
		]);
		expect(saveState).not.toHaveBeenCalled();
	});

	it("runs the projected transcript through prepareApiMessages before re-compaction estimates it", async () => {
		const originalMessages: LlmsProviders.Message[] = [
			{ role: "user", content: "original request" },
			{ role: "assistant", content: "original answer" },
		];
		const existingState = createSessionCompactionState({
			sourceMessages: originalMessages,
			compactedMessages: [{ role: "user", content: "summary" }],
			updatedAt: "2026-01-01T00:00:00.000Z",
		});
		const compact = vi.fn().mockResolvedValue(undefined);
		const prepareApiMessages = vi.fn(
			async (messages: LlmsProviders.Message[]) =>
				messages.map((message) =>
					typeof message.content === "string"
						? { ...message, content: message.content.slice(0, 8_000) }
						: message,
				),
		);
		const prepareTurn = createCompactionStateAwarePrepareTurn({
			compact,
			getState: () => existingState,
			prepareApiMessages,
		});
		const tail: LlmsProviders.Message[] = [
			{ role: "user", content: "x".repeat(50_000) },
		];
		const currentMessages: LlmsProviders.Message[] = [
			...originalMessages,
			...tail,
		];

		await prepareTurn({
			agentId: "agent-1",
			conversationId: "conv-1",
			parentAgentId: null,
			iteration: 1,
			abortSignal: new AbortController().signal,
			systemPrompt: "",
			tools: [],
			messages: currentMessages,
			apiMessages: await prepareApiMessages(currentMessages),
			model: {
				id: "mock-model",
				provider: "anthropic",
				info: { id: "mock-model", maxInputTokens: 100_000 },
			},
		});

		const projected = [{ role: "user", content: "summary" }, ...tail];
		expect(prepareApiMessages).toHaveBeenLastCalledWith(projected);
		expect(compact).toHaveBeenCalledTimes(1);
		const compactContext = compact.mock.calls[0][0];
		expect(compactContext.messages).toEqual(projected);
		expect(compactContext.apiMessages).toEqual([
			{ role: "user", content: "summary" },
			{ role: "user", content: "x".repeat(8_000) },
		]);
	});

	it("keeps stale sidecar state when replacement compaction returns no result", async () => {
		const originalMessages: LlmsProviders.Message[] = [
			{ role: "user", content: "original" },
		];
		const existingState = createSessionCompactionState({
			sourceMessages: originalMessages,
			compactedMessages: [{ role: "user", content: "summary" }],
			updatedAt: "2026-01-01T00:00:00.000Z",
		});
		const compact = vi.fn().mockResolvedValue(undefined);
		const saveState = vi.fn();
		const prepareTurn = createCompactionStateAwarePrepareTurn({
			compact,
			getState: () => existingState,
			prepareApiMessages: async (messages) => messages,
			saveState,
		});
		const currentMessages: LlmsProviders.Message[] = [
			{ role: "user", content: "edited original" },
			{ role: "assistant", content: "tail" },
		];

		const result = await prepareTurn({
			agentId: "agent-1",
			conversationId: "conv-1",
			parentAgentId: null,
			iteration: 1,
			abortSignal: new AbortController().signal,
			systemPrompt: "",
			tools: [],
			messages: currentMessages,
			apiMessages: currentMessages,
			model: {
				id: "mock-model",
				provider: "anthropic",
				info: { id: "mock-model", maxInputTokens: 100_000 },
			},
		});

		expect(result).toBeUndefined();
		expect(compact).toHaveBeenCalledWith(
			expect.objectContaining({ messages: currentMessages }),
		);
		expect(saveState).not.toHaveBeenCalled();
	});

	it("passes the exact source messages to saveState so hosts can validate against them", async () => {
		// Regression: local-runtime-host validated the persist by projecting the
		// state against agent.getMessages(), which mid-turn can legally differ
		// from the transcript the prepareTurn context carries (the state's hash
		// input) — so auto-compaction persists were spuriously skipped as stale.
		// saveState must receive the same messages the hash was computed over.
		const compact = vi.fn().mockResolvedValue({
			messages: [{ role: "user", content: "summary" }],
		});
		const saveState = vi.fn();
		const prepareTurn = createCompactionStateAwarePrepareTurn({
			compact,
			getState: () => undefined,
			prepareApiMessages: async (messages) => messages,
			saveState,
		});
		const currentMessages: LlmsProviders.Message[] = [
			{ role: "user", content: "task" },
			{ role: "assistant", content: "answer" },
			{ role: "user", content: "follow-up" },
		];

		await prepareTurn({
			agentId: "agent-1",
			conversationId: "conv-1",
			parentAgentId: null,
			iteration: 1,
			abortSignal: new AbortController().signal,
			systemPrompt: "",
			tools: [],
			messages: currentMessages,
			apiMessages: currentMessages,
			model: {
				id: "mock-model",
				provider: "anthropic",
				info: { id: "mock-model", maxInputTokens: 100_000 },
			},
		});

		expect(saveState).toHaveBeenCalledTimes(1);
		const [savedState, sourceMessages] = saveState.mock.calls[0];
		expect(sourceMessages).toBe(currentMessages);
		expect(
			projectSessionCompactionState(savedState, currentMessages),
		).toBeDefined();
	});
});

describe("agentic compaction in-place summaries", () => {
	function messageText(message: { content: unknown }): string {
		if (typeof message.content === "string") {
			return message.content;
		}
		return (message.content as Array<{ type: string; text?: string }>)
			.map((block) => (block.type === "text" ? (block.text ?? "") : ""))
			.join("");
	}

	function mockSummaryHandler() {
		const createMessage = vi.fn(
			(
				_systemPrompt: string,
				_messages: Array<{ content: unknown }>,
				_tools: unknown,
			) =>
				streamChunks([
					{
						type: "text",
						id: "summary-1",
						text: "## Goal\nShip the feature\n\n## Next\n- Finish it",
					},
					{ type: "done", id: "summary-1", success: true },
				]),
		);
		createHandlerMock.mockReturnValue({ createMessage });
		return createMessage;
	}

	function baseTranscript(): MessageWithMetadata[] {
		return [
			{ role: "user", content: "Old turn to compact" },
			{ role: "assistant", content: "Old answer" },
			{ role: "user", content: "Implement the change" },
			{ role: "assistant", content: "Done" },
		];
	}

	async function runManualAgenticTurn(options: {
		messages: MessageWithMetadata[];
		apiMessages?: MessageWithMetadata[];
		summarizer?: CoreCompactionSummarizerConfig;
		maxInputTokens?: number;
	}) {
		const prepareTurn = createContextCompactionPrepareTurn(
			{
				providerId: "anthropic",
				modelId: "mock-model",
				providerConfig: {
					providerId: "anthropic",
					modelId: "mock-model",
				} as LlmsProviders.ProviderConfig,
				compaction: {
					enabled: true,
					strategy: "agentic",
					preserveRecentTokens: 1,
					...(options.summarizer ? { summarizer: options.summarizer } : {}),
				},
			},
			{ mode: "manual" },
		);
		return prepareTurn?.({
			agentId: "agent-1",
			conversationId: "conv-1",
			parentAgentId: null,
			iteration: 1,
			abortSignal: new AbortController().signal,
			systemPrompt: "You are helpful.",
			tools: [
				{
					name: "read_files",
					description: "Read files",
					inputSchema: { type: "object" },
				},
			],
			messages: options.messages,
			apiMessages: options.apiMessages ?? options.messages,
			model: {
				id: "mock-model",
				provider: "anthropic",
				info: {
					id: "mock-model",
					maxInputTokens: options.maxInputTokens ?? 100_000,
				},
			},
		});
	}

	it("replays the transcript verbatim when the summarizer is the active model", async () => {
		const createMessage = mockSummaryHandler();
		const messages = baseTranscript();
		const result = await runManualAgenticTurn({ messages });

		expect(result?.messages?.length).toBeGreaterThan(0);
		expect(createMessage).toHaveBeenCalledTimes(1);
		const [systemPrompt, sentMessages, sentTools] = createMessage.mock.calls[0];
		expect(systemPrompt).toBe("You are helpful.");
		expect(sentMessages.length).toBeGreaterThan(2);
		expect(messageText(sentMessages[sentMessages.length - 1])).toContain(
			"Summarize the conversation above this message",
		);
		for (const message of sentMessages) {
			expect(messageText(message)).not.toContain("Conversation:");
		}
		expect(sentTools).toEqual([
			{
				name: "read_files",
				description: "Read files",
				inputSchema: { type: "object" },
			},
		]);
	});

	it("falls back to the serialized request for a dedicated external summarizer", async () => {
		const createMessage = mockSummaryHandler();
		const messages = baseTranscript();
		const result = await runManualAgenticTurn({
			messages,
			summarizer: { providerId: "openai", modelId: "small-summary" },
		});

		expect(result?.messages?.length).toBeGreaterThan(0);
		expect(createMessage).toHaveBeenCalledTimes(1);
		const [systemPrompt, sentMessages] = createMessage.mock.calls[0];
		expect(systemPrompt).toBe(
			"Summarize the provided coding session into a concise continuation note with detailed next steps.",
		);
		expect(sentMessages.length).toBe(1);
		expect(messageText(sentMessages[0])).toContain("Conversation:");
	});

	it("falls back to the serialized request when the head exceeds the summarizer input budget", async () => {
		const createMessage = mockSummaryHandler();
		const messages: MessageWithMetadata[] = [
			{ role: "user", content: "x".repeat(4500) },
			{ role: "assistant", content: "y".repeat(4500) },
			{ role: "user", content: "Small follow-up" },
			{ role: "assistant", content: "ok" },
		];
		const result = await runManualAgenticTurn({
			messages,
			maxInputTokens: 2_000,
		});

		expect(result?.messages?.length).toBeGreaterThan(0);
		expect(createMessage).toHaveBeenCalledTimes(1);
		const [, sentMessages] = createMessage.mock.calls[0];
		expect(sentMessages.length).toBe(1);
		expect(messageText(sentMessages[0])).toContain("Conversation:");
	});

	it("re-cuts the API transcript when it is not 1:1 aligned with the canonical one", async () => {
		const createMessage = mockSummaryHandler();
		const messages = baseTranscript();
		const result = await runManualAgenticTurn({
			messages,
			apiMessages: messages.slice(0, 2),
		});

		expect(result?.messages?.length).toBeGreaterThan(0);
		expect(createMessage).toHaveBeenCalledTimes(1);
		const [systemPrompt, sentMessages] = createMessage.mock.calls[0];
		expect(systemPrompt).toBe("You are helpful.");
		expect(messageText(sentMessages[sentMessages.length - 1])).toContain(
			"Summarize the conversation above this message",
		);
		for (const message of sentMessages) {
			expect(messageText(message)).not.toContain("Conversation:");
		}
	});

	it("falls back to the serialized request when the re-cut on the API transcript is invalid", async () => {
		const createMessage = mockSummaryHandler();
		const messages = baseTranscript();
		const result = await runManualAgenticTurn({
			messages,
			apiMessages: [{ role: "user", content: "Only one message survived" }],
		});

		expect(result?.messages?.length).toBeGreaterThan(0);
		expect(createMessage).toHaveBeenCalledTimes(1);
		const [, sentMessages] = createMessage.mock.calls[0];
		expect(sentMessages.length).toBe(1);
		expect(messageText(sentMessages[0])).toContain("Conversation:");
	});

	it("replays tool-heavy transcripts verbatim, fusing consecutive tool results", async () => {
		const createMessage = mockSummaryHandler();
		const messages: MessageWithMetadata[] = [
			{
				role: "assistant",
				content: [
					{ type: "tool_use", id: "call-1", name: "read_files", input: {} },
					{ type: "tool_use", id: "call-2", name: "run_commands", input: {} },
				],
			},
			{
				role: "user",
				content: [
					{
						type: "tool_result",
						tool_use_id: "call-1",
						name: "read_files",
						content: "file contents",
					},
				],
			},
			{
				role: "user",
				content: [
					{
						type: "tool_result",
						tool_use_id: "call-2",
						name: "run_commands",
						content: "command output",
					},
				],
			},
			{ role: "assistant", content: "Done reading" },
			{ role: "user", content: "Now implement the change" },
			{ role: "assistant", content: "Implemented" },
		];
		const result = await runManualAgenticTurn({ messages });

		expect(result?.messages?.length).toBeGreaterThan(0);
		expect(createMessage).toHaveBeenCalledTimes(1);
		const [systemPrompt, sentMessages] = createMessage.mock.calls[0];
		expect(systemPrompt).toBe("You are helpful.");
		expect(messageText(sentMessages[sentMessages.length - 1])).toContain(
			"Summarize the conversation above this message",
		);
		for (const message of sentMessages) {
			expect(messageText(message)).not.toContain("Conversation:");
		}
		// Consecutive pure tool-result messages fuse into one wire message,
		// matching the live request's merged rendering (byte-stable prefix).
		const fused = sentMessages.find(
			(message) =>
				Array.isArray(message.content) &&
				message.content.filter((block) => block.type === "tool_result")
					.length === 2,
		);
		expect(fused).toBeDefined();
	});

	it("detects same-model versus external summarizers", () => {
		const active = {
			providerId: "openai-compatible",
			modelId: "local-qwen",
			baseUrl: "http://127.0.0.1:8080/v1",
		} as LlmsProviders.ProviderConfig;
		expect(isSameModelAsActiveSession({ activeProviderConfig: active })).toBe(
			true,
		);
		expect(
			isSameModelAsActiveSession({
				activeProviderConfig: active,
				summarizer: {
					providerId: "openai-compatible",
					modelId: "local-qwen",
					baseUrl: "http://127.0.0.1:8080/v1",
				},
			}),
		).toBe(true);
		expect(
			isSameModelAsActiveSession({
				activeProviderConfig: active,
				summarizer: { providerId: "openai", modelId: "gpt-small" },
			}),
		).toBe(false);
		expect(
			isSameModelAsActiveSession({
				activeProviderConfig: active,
				summarizer: {
					providerId: "openai-compatible",
					modelId: "other-model",
					baseUrl: "http://127.0.0.1:8080/v1",
				},
			}),
		).toBe(false);
	});
});
