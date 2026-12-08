import {
	type AiSdkFormatterMessage,
	formatMessagesForAiSdk,
	type Message,
	type ToolResultContent,
} from "@cline/shared";
import { describe, expect, it } from "vitest";
import { MAX_READ_OUTPUT_CHARS } from "../../extensions/tools/executors/output-limits";
import {
	agentMessagesToMessages,
	messagesToAgentMessages,
} from "../../runtime/config/agent-message-codec";
import {
	DEFAULT_MAX_FILE_CONTENT_CHARS,
	DEFAULT_MAX_TOOL_RESULT_CHARS,
	DEFAULT_MAX_TOTAL_TEXT_BYTES,
	getMessageBuilderOptionsFromEnv,
	MessageBuilder,
} from "./message-builder";

describe("MessageBuilder", () => {
	it("inserts an error tool result before a follow-up prompt when a prior tool call is missing a result", () => {
		const builder = new MessageBuilder();
		const messages: Message[] = [
			{
				role: "user",
				content: [{ type: "text", text: "inspect the repo" }],
			},
			{
				role: "assistant",
				content: [
					{
						type: "text",
						text: "I will inspect it.",
					},
					{
						type: "tool_use",
						id: "tool_1",
						name: "search_codebase",
						input: { queries: ["session resume"] },
					},
				],
			},
			{
				role: "user",
				content: [{ type: "text", text: "please continue" }],
			},
		];

		const result = builder.buildForApi(messages);

		expect(result).toHaveLength(3);
		expect(result[2]).toEqual({
			role: "user",
			content: [
				{
					type: "tool_result",
					tool_use_id: "tool_1",
					name: "search_codebase",
					content: [
						{
							type: "text",
							text: "Tool execution was interrupted before a result was produced. Tool: search_codebase.",
						},
					],
					is_error: true,
				},
				{ type: "text", text: "please continue" },
			],
		});
		expect(messages).toHaveLength(3);
	});

	it("fills only missing tool results after existing results for the same assistant turn", () => {
		const builder = new MessageBuilder();
		const messages: Message[] = [
			{
				role: "assistant",
				content: [
					{
						type: "tool_use",
						id: "tool_1",
						name: "read",
						input: { path: "/tmp/a.txt" },
					},
					{
						type: "tool_use",
						id: "tool_2",
						name: "bash",
						input: { command: "pwd" },
					},
				],
			},
			{
				role: "user",
				content: [
					{
						type: "tool_result",
						tool_use_id: "tool_1",
						name: "read",
						content: "contents",
					},
				],
			},
			{
				role: "user",
				content: [{ type: "text", text: "continue" }],
			},
		];

		const result = builder.buildForApi(messages);

		expect(result).toHaveLength(2);
		const toolResultMessage = result[1];
		expect(Array.isArray(toolResultMessage.content)).toBe(true);
		if (!Array.isArray(toolResultMessage.content)) {
			throw new Error("expected array content");
		}
		expect(toolResultMessage.content).toEqual([
			{
				type: "tool_result",
				tool_use_id: "tool_1",
				name: "read",
				content: "contents",
			},
			{
				type: "tool_result",
				tool_use_id: "tool_2",
				name: "bash",
				content: [
					{
						type: "text",
						text: "Tool execution was interrupted before a result was produced. Tool: bash.",
					},
				],
				is_error: true,
			},
			{ type: "text", text: "continue" },
		]);
	});

	it("does not rewrite synthetic read-tool error results as outdated file content", () => {
		const builder = new MessageBuilder();
		const messages: Message[] = [
			{
				role: "assistant",
				content: [
					{
						type: "tool_use",
						id: "tool_1",
						name: "read",
						input: { path: "/tmp/a.txt" },
					},
				],
			},
		];

		const result = builder.buildForApi(messages);
		const content = result[1]?.content;
		expect(Array.isArray(content)).toBe(true);
		const block = Array.isArray(content) ? content[0] : undefined;
		expect(block?.type).toBe("tool_result");
		if (block?.type !== "tool_result") {
			throw new Error("expected tool_result");
		}
		expect(block.content).toEqual([
			{
				type: "text",
				text: "Tool execution was interrupted before a result was produced. Tool: read.",
			},
		]);
		expect(block.is_error).toBe(true);
	});

	it("truncates search_codebase tool results before provider requests", () => {
		const builder = new MessageBuilder({ maxToolResultChars: 100 });
		const messages: Message[] = [
			{
				role: "assistant",
				content: [
					{
						type: "tool_use",
						id: "tool_1",
						name: "search_codebase",
						input: { queries: "needle" },
					},
				],
			},
			{
				role: "user",
				content: [
					{
						type: "tool_result",
						tool_use_id: "tool_1",
						name: "read",
						content: "a".repeat(250),
					},
				],
			},
		];

		const result = builder.buildForApi(messages);
		const content = result[1].content;
		expect(Array.isArray(content)).toBe(true);
		const block = Array.isArray(content) ? content[0] : undefined;
		expect(block?.type).toBe("tool_result");
		if (block?.type !== "tool_result") {
			throw new Error("expected tool_result");
		}
		expect(block.content.length).toBeLessThanOrEqual(100);
		expect(block.content).toContain("...[truncated");
	});

	it("uses an aggressive per-result cap and a loose aggregate budget", () => {
		expect(DEFAULT_MAX_TOOL_RESULT_CHARS).toBe(8_000);
		expect(DEFAULT_MAX_FILE_CONTENT_CHARS).toBe(50_000);
		// The aggregate budget stays loose on purpose: budget truncation
		// rewrites mid-transcript bytes and breaks provider prefix caching, so
		// it must stay a rare overflow valve while the per-result cap (which
		// is deterministic per content) does the routine work.
		expect(DEFAULT_MAX_TOTAL_TEXT_BYTES).toBe(6_000_000);
	});

	it("accepts named limit options for targeted provider payload tests", () => {
		const builder = new MessageBuilder({
			maxToolResultChars: 120,
			maxTotalTextBytes: 10_000,
		});
		const messages: Message[] = [
			{
				role: "assistant",
				content: [
					{
						type: "tool_use",
						id: "tool_1",
						name: "run_commands",
						input: { commands: ["cat big.log"] },
					},
				],
			},
			{
				role: "user",
				content: [
					{
						type: "tool_result",
						tool_use_id: "tool_1",
						name: "run_commands",
						content: "a".repeat(500),
					},
				],
			},
		];

		const result = builder.buildForApi(messages);
		const block = Array.isArray(result[1].content)
			? result[1].content[0]
			: undefined;

		expect(block?.type).toBe("tool_result");
		if (block?.type !== "tool_result") {
			throw new Error("expected tool_result");
		}
		expect(typeof block.content).toBe("string");
		if (typeof block.content !== "string") {
			throw new Error("expected string content");
		}
		expect(block.content.length).toBeLessThanOrEqual(120);
		expect(block.content).toContain("...[truncated");
	});

	it("parses message-builder limit environment overrides", () => {
		const builder = new MessageBuilder(
			getMessageBuilderOptionsFromEnv({
				CLINE_MESSAGE_BUILDER_MAX_TOOL_RESULT_CHARS: "96",
				CLINE_MESSAGE_BUILDER_MAX_TOTAL_TEXT_BYTES: "5000",
				CLINE_MESSAGE_BUILDER_MIN_OUTDATED_REWRITE_BYTES: "0",
			}),
		);
		const messages: Message[] = [
			{
				role: "assistant",
				content: [
					{
						type: "tool_use",
						id: "tool_1",
						name: "search_codebase",
						input: { queries: ["needle"] },
					},
				],
			},
			{
				role: "user",
				content: [
					{
						type: "tool_result",
						tool_use_id: "tool_1",
						name: "search_codebase",
						content: "b".repeat(500),
					},
				],
			},
		];

		const result = builder.buildForApi(messages);
		const block = Array.isArray(result[1].content)
			? result[1].content[0]
			: undefined;

		expect(block?.type).toBe("tool_result");
		if (block?.type !== "tool_result") {
			throw new Error("expected tool_result");
		}
		expect(typeof block.content).toBe("string");
		if (typeof block.content !== "string") {
			throw new Error("expected string content");
		}
		expect(block.content.length).toBeLessThanOrEqual(96);
		expect(block.content).toContain("...[truncated");

		const eagerBuilder = new MessageBuilder(
			getMessageBuilderOptionsFromEnv({
				CLINE_MESSAGE_BUILDER_MIN_OUTDATED_REWRITE_BYTES: "0",
			}),
		);
		const eager = eagerBuilder.buildForApi([
			{ role: "user", content: "task" },
			readToolUse("t1"),
			readToolResult("t1", SMALL_CONTENT(1)),
			readToolUse("t2"),
			readToolResult("t2", SMALL_CONTENT(2)),
		]);
		expect(JSON.stringify(eager[2])).toContain("outdated");
	});

	it("parses an env disable value for outdated-read rewrites", () => {
		const builder = new MessageBuilder(
			getMessageBuilderOptionsFromEnv({
				CLINE_MESSAGE_BUILDER_MIN_OUTDATED_REWRITE_BYTES: "disable",
			}),
		);
		const result = builder.buildForApi([
			{ role: "user", content: "task" },
			readToolUse("t1"),
			readToolResult("t1", LARGE_CONTENT(1)),
			readToolUse("t2"),
			readToolResult("t2", LARGE_CONTENT(2)),
		]);

		expect(JSON.stringify(result[2])).not.toContain("outdated");
		expect(JSON.stringify(result[2])).toContain("export const x = 1;");
	});

	it("ignores zero env overrides instead of disabling the limits", () => {
		const options = getMessageBuilderOptionsFromEnv({
			CLINE_MESSAGE_BUILDER_MAX_TOOL_RESULT_CHARS: "0",
			CLINE_MESSAGE_BUILDER_MAX_TOTAL_TEXT_BYTES: "0",
		});
		expect(options.maxToolResultChars).toBeUndefined();
		expect(options.maxTotalTextBytes).toBeUndefined();
	});

	it("applies an aggregate text budget across targeted tool results", () => {
		const builder = new MessageBuilder({
			maxToolResultChars: 50_000,
			maxTotalTextBytes: 20_000,
		});
		const messages: Message[] = [
			{
				role: "assistant",
				content: [
					{
						type: "tool_use",
						id: "tool_1",
						name: "search_codebase",
						input: { queries: "first" },
					},
					{
						type: "tool_use",
						id: "tool_2",
						name: "search_codebase",
						input: { queries: "second" },
					},
				],
			},
			{
				role: "user",
				content: [
					{
						type: "tool_result",
						tool_use_id: "tool_1",
						name: "read",
						content: "a".repeat(15_000),
					},
					{
						type: "tool_result",
						tool_use_id: "tool_2",
						name: "bash",
						content: "b".repeat(15_000),
					},
				],
			},
		];

		const result = builder.buildForApi(messages);
		const totalBytes = result.reduce((sum, message) => {
			if (typeof message.content === "string") {
				return sum + Buffer.byteLength(message.content, "utf8");
			}
			return (
				sum +
				message.content.reduce((inner, block) => {
					if (block.type !== "tool_result") {
						return inner;
					}
					return (
						inner +
						(typeof block.content === "string"
							? Buffer.byteLength(block.content, "utf8")
							: 0)
					);
				}, 0)
			);
		}, 0);

		expect(totalBytes).toBeLessThanOrEqual(20_000);
		expect(JSON.stringify(result)).toContain("provider request budget");
	});

	it("applies the aggregate budget using UTF-8 byte size", () => {
		const builder = new MessageBuilder({
			maxToolResultChars: 50_000,
			maxTotalTextBytes: 12_000,
		});
		const messages: Message[] = [
			{
				role: "assistant",
				content: [
					{
						type: "tool_use",
						id: "tool_1",
						name: "search_codebase",
						input: { queries: "emoji" },
					},
				],
			},
			{
				role: "user",
				content: [
					{
						type: "tool_result",
						tool_use_id: "tool_1",
						name: "tool",
						content: "🙂".repeat(5_000),
					},
				],
			},
		];

		const result = builder.buildForApi(messages);
		const block = Array.isArray(result[1].content)
			? result[1].content[0]
			: undefined;

		expect(block?.type).toBe("tool_result");
		if (block?.type !== "tool_result") {
			throw new Error("expected tool_result");
		}
		expect(typeof block.content).toBe("string");
		if (typeof block.content !== "string") {
			throw new Error("expected string content");
		}
		expect(Buffer.byteLength(block.content, "utf8")).toBeLessThanOrEqual(
			12_000,
		);
		expect(block.content).toContain("provider request budget");
	});

	it("does not mutate original nested tool result content when applying aggregate budget", () => {
		const builder = new MessageBuilder({
			maxToolResultChars: 50_000,
			maxTotalTextBytes: 10_000,
		});
		const originalText = "a".repeat(15_000);
		const messages: Message[] = [
			{
				role: "assistant",
				content: [
					{
						type: "tool_use",
						id: "tool_1",
						name: "search_codebase",
						input: { queries: "first" },
					},
				],
			},
			{
				role: "user",
				content: [
					{
						type: "tool_result",
						tool_use_id: "tool_1",
						name: "tool",
						content: [{ type: "text", text: originalText }],
					},
				],
			},
		];

		const result = builder.buildForApi(messages);
		const originalBlock = Array.isArray(messages[1].content)
			? messages[1].content[0]
			: undefined;
		const resultBlock = Array.isArray(result[1].content)
			? result[1].content[0]
			: undefined;

		expect(originalBlock?.type).toBe("tool_result");
		expect(resultBlock?.type).toBe("tool_result");
		if (originalBlock?.type !== "tool_result") {
			throw new Error("expected original tool_result");
		}
		if (resultBlock?.type !== "tool_result") {
			throw new Error("expected result tool_result");
		}
		expect(originalBlock.content).toEqual([
			{ type: "text", text: originalText },
		]);
		expect(resultBlock.content).not.toBe(originalBlock.content);
		expect(resultBlock.content).toEqual([
			expect.objectContaining({
				type: "text",
				text: expect.stringContaining("provider request budget"),
			}),
		]);
	});

	it("caps assistant text with repeated DSML tool-call fragments before provider requests", () => {
		const builder = new MessageBuilder();
		const dsmlFragment = [
			"<\uFF5CDSML\uFF5Ctool_calls>",
			'<\uFF5CDSML\uFF5Cinvoke name="read_file">',
			`{"path":"/tmp/circuit-fibsqrt.ts","payload":"${"x".repeat(1_200)}"}`,
			"</\uFF5CDSML\uFF5Cinvoke>",
			"</\uFF5CDSML\uFF5Ctool_calls>",
			"<tool_call>",
			"</tool_call>",
		].join("\n");
		const assistantText = `I will inspect the circuit.\n${dsmlFragment.repeat(437)}\nDone.`;
		const messages: Message[] = [
			{
				role: "assistant",
				content: [{ type: "text", text: assistantText }],
			},
			{
				role: "user",
				content: [{ type: "text", text: "continue" }],
			},
		];

		const result = builder.buildForApi(messages);
		const block = Array.isArray(result[0].content)
			? result[0].content[0]
			: undefined;

		expect(assistantText.length).toBeGreaterThan(500_000);
		expect(block?.type).toBe("text");
		if (block?.type !== "text") {
			throw new Error("expected assistant text block");
		}
		expect(block.text.length).toBeLessThanOrEqual(12_000);
		expect(block.text).toContain("assistant text truncated: omitted");
		expect(block.text).toContain("repeated tool-call markup");
		expect(block.text.match(/DSML/g)?.length ?? 0).toBeLessThan(40);
		expect(messages[0].content).toEqual([
			{ type: "text", text: assistantText },
		]);
	});

	it("keeps repeated assistant tool-call markup out of provider-formatted AI SDK payloads", () => {
		const builder = new MessageBuilder();
		const dsmlFragment = [
			"<\uFF5CDSML\uFF5Ctool_calls>",
			'<\uFF5CDSML\uFF5Cinvoke name="run_command">',
			`{"command":"${"printf x; ".repeat(150)}"}`,
			"</\uFF5CDSML\uFF5Cinvoke>",
			"</\uFF5CDSML\uFF5Ctool_calls>",
		].join("\n");
		const messages: Message[] = [
			{
				role: "assistant",
				content: [{ type: "text", text: dsmlFragment.repeat(500) }],
			},
			{
				role: "user",
				content: [{ type: "text", text: "next request" }],
			},
		];

		const built = builder.buildForApi(messages);
		const agentMessages = messagesToAgentMessages(built);
		const aiSdkMessages = formatMessagesForAiSdk(
			undefined,
			agentMessages.map(({ role, content }) => ({
				role,
				content,
			})) as unknown as AiSdkFormatterMessage[],
		);
		const serialized = JSON.stringify(aiSdkMessages);

		expect(JSON.stringify(messages).length).toBeGreaterThan(650_000);
		expect(serialized.length).toBeLessThan(25_000);
		expect(serialized).toContain("assistant text truncated: omitted");
		expect(serialized.match(/DSML/g)?.length ?? 0).toBeLessThan(40);
	});

	it("caps oversized top-level assistant string content with an omitted-char marker", () => {
		const builder = new MessageBuilder({ maxAssistantTextChars: 1_000 });
		const assistantText = `Lead\n${"normal assistant answer ".repeat(200)}\nTail`;
		const messages: Message[] = [
			{
				role: "assistant",
				content: assistantText,
			},
		];

		const result = builder.buildForApi(messages);

		expect(typeof result[0].content).toBe("string");
		expect(result[0].content.length).toBeLessThanOrEqual(1_000);
		expect(result[0].content).toContain("assistant text truncated: omitted");
		expect(messages[0].content).toBe(assistantText);
	});

	it("preserves normal long assistant answers below the assistant text cap", () => {
		const builder = new MessageBuilder();
		const answer = [
			"Summary:",
			"A".repeat(80_000),
			"Implementation notes:",
			"B".repeat(80_000),
			"Final answer.",
		].join("\n");
		const messages: Message[] = [
			{
				role: "assistant",
				content: [{ type: "text", text: answer }],
			},
		];

		const result = builder.buildForApi(messages);

		expect(result).toEqual(messages);
	});
});

/**
 * Regression coverage for the real `ToolOperationResult[]` shape emitted by
 * the default Cline tools (run_commands, read_files, search_codebase).
 *
 * The runtime stores these structured results directly as the tool_result
 * `content` array (see `agentPartToContentBlock` in
 * `runtime/config/agent-message-codec.ts`): the entries are plain
 * `{query, result, success, ...}` objects with no `type` discriminator, so
 * they bypass the text/file-entry truncation paths unless MessageBuilder
 * handles them explicitly.
 */
describe("MessageBuilder with structured ToolOperationResult content", () => {
	const MIDDLE_SENTINEL = "__MIDDLE_SENTINEL_MUST_BE_TRUNCATED__";
	const HEAD_MARKER = "__HEAD_MARKER__";
	const TAIL_MARKER = "__TAIL_MARKER__";

	interface ToolOperationResultLike {
		query: string;
		result: unknown;
		error?: string;
		success: boolean;
		duration?: number;
	}

	function hugeText(size = 400_000): string {
		const fillerLength = Math.floor(
			(size -
				MIDDLE_SENTINEL.length -
				HEAD_MARKER.length -
				TAIL_MARKER.length) /
				2,
		);
		const filler = "x".repeat(fillerLength);
		return `${HEAD_MARKER}${filler}${MIDDLE_SENTINEL}${filler}${TAIL_MARKER}`;
	}

	function imageData(byteLength: number, fill = 1): string {
		return Buffer.alloc(byteLength, fill).toString("base64");
	}

	function toolUseMessage(
		id: string,
		name: string,
		input: Record<string, unknown>,
	): Message {
		return {
			role: "assistant",
			content: [{ type: "tool_use", id, name, input }],
		};
	}

	function structuredToolResultMessage(
		toolUseId: string,
		name: string,
		operations: ToolOperationResultLike[],
	): Message {
		return {
			role: "user",
			content: [
				{
					type: "tool_result",
					tool_use_id: toolUseId,
					name,
					// The runtime casts ToolOperationResult[] straight into the
					// content array; mirror that here.
					content: operations as unknown as ToolResultContent["content"],
				},
			],
		};
	}

	function toolResultMessage(
		toolUseId: string,
		name: string,
		content: ToolResultContent["content"],
	): Message {
		return {
			role: "user",
			content: [
				{
					type: "tool_result",
					tool_use_id: toolUseId,
					name,
					content,
				},
			],
		};
	}

	function sumStringBytes(value: unknown): number {
		if (typeof value === "string") {
			return Buffer.byteLength(value, "utf8");
		}
		if (Array.isArray(value)) {
			return value.reduce<number>((sum, item) => sum + sumStringBytes(item), 0);
		}
		if (value !== null && typeof value === "object") {
			return Object.values(value).reduce<number>(
				(sum, item) => sum + sumStringBytes(item),
				0,
			);
		}
		return 0;
	}

	function formatForAiSdk(messages: Message[]) {
		const agentMessages = messagesToAgentMessages(messages);
		return formatMessagesForAiSdk(
			undefined,
			agentMessages.map(({ role, content }) => ({
				role,
				content,
			})) as unknown as AiSdkFormatterMessage[],
		);
	}

	function serializeForAiSdk(messages: Message[]): string {
		return JSON.stringify(formatForAiSdk(messages));
	}

	function firstToolOperationResult(
		result: Message[],
	): ToolOperationResultLike {
		const block = Array.isArray(result[1]?.content)
			? result[1].content[0]
			: undefined;
		expect(block?.type).toBe("tool_result");
		if (block?.type !== "tool_result" || typeof block.content === "string") {
			throw new Error("expected structured tool_result");
		}
		const operation = block.content[0] as unknown;
		expect(operation).toBeTruthy();
		return operation as ToolOperationResultLike;
	}

	it("reduces a real-shaped multi-MB run_commands result to the default cap", () => {
		const builder = new MessageBuilder();
		const messages: Message[] = [
			toolUseMessage("call_1", "run_commands", {
				commands: ["python emit_multi_mb_output.py"],
			}),
			structuredToolResultMessage("call_1", "run_commands", [
				{
					query: "python emit_multi_mb_output.py",
					result: hugeText(2_500_000),
					success: true,
					duration: 4321,
				},
			]),
		];

		const rawSerializedLength = JSON.stringify(messages).length;
		const result = builder.buildForApi(messages);
		const operation = firstToolOperationResult(result);
		const output = operation.result;

		expect(rawSerializedLength).toBeGreaterThan(2_400_000);
		expect(typeof output).toBe("string");
		if (typeof output !== "string") {
			throw new Error("expected string result");
		}
		expect(output.length).toBeLessThanOrEqual(DEFAULT_MAX_TOOL_RESULT_CHARS);
		expect(output).toContain("...[truncated");
		expect(output).not.toContain(MIDDLE_SENTINEL);
		expect(output).toContain(HEAD_MARKER);
		expect(output).toContain(TAIL_MARKER);
		expect(sumStringBytes(operation)).toBeLessThan(
			DEFAULT_MAX_TOOL_RESULT_CHARS + 512,
		);
	});

	it("materially shrinks provider-formatted payloads compared with previous defaults", () => {
		const messages: Message[] = [];
		for (let i = 0; i < 20; i++) {
			messages.push(
				toolUseMessage(`call_${i}`, "run_commands", {
					commands: [`python noisy_task_${i}.py`],
				}),
				structuredToolResultMessage(`call_${i}`, "run_commands", [
					{
						query: `python noisy_task_${i}.py`,
						result: hugeText(300_000),
						success: true,
						duration: 1000 + i,
					},
				]),
			);
		}
		const previousDefaults = new MessageBuilder({
			maxToolResultChars: 50_000,
			maxTotalTextBytes: 6_000_000,
		});
		const currentDefaults = new MessageBuilder();

		const previousPayload = serializeForAiSdk(
			previousDefaults.buildForApi(messages),
		);
		const currentPayload = serializeForAiSdk(
			currentDefaults.buildForApi(messages),
		);

		expect(previousPayload.length).toBeGreaterThan(900_000);
		expect(currentPayload.length).toBeLessThan(previousPayload.length * 0.25);
		expect(currentPayload.length).toBeLessThan(250_000);
		expect(currentPayload).not.toContain(MIDDLE_SENTINEL);
	});

	it("truncates a huge nested `result` string in run_commands structured output", () => {
		const builder = new MessageBuilder();
		const messages: Message[] = [
			toolUseMessage("call_1", "run_commands", {
				commands: ["cat big.log"],
			}),
			structuredToolResultMessage("call_1", "run_commands", [
				{
					query: "cat big.log",
					result: hugeText(),
					success: true,
					duration: 1234,
				},
			]),
		];

		const rawSerializedLength = JSON.stringify(messages).length;
		const result = builder.buildForApi(messages);
		const serialized = JSON.stringify(result);

		expect(rawSerializedLength).toBeGreaterThan(390_000);
		expect(serialized.length).toBeLessThan(120_000);
		expect(serialized).not.toContain(MIDDLE_SENTINEL);
		// Middle truncation must preserve the head and tail of the output.
		expect(serialized).toContain(HEAD_MARKER);
		expect(serialized).toContain(TAIL_MARKER);
	});

	it("truncates a huge nested `query` string in run_commands structured output", () => {
		const builder = new MessageBuilder();
		const messages: Message[] = [
			toolUseMessage("call_1", "run_commands", {
				commands: ["bash -c '...giant heredoc...'"],
			}),
			structuredToolResultMessage("call_1", "run_commands", [
				{
					query: hugeText(),
					result: "ok",
					success: true,
				},
			]),
		];

		const result = builder.buildForApi(messages);
		const serialized = JSON.stringify(result);

		expect(serialized.length).toBeLessThan(120_000);
		expect(serialized).not.toContain(MIDDLE_SENTINEL);
		expect(serialized).toContain(HEAD_MARKER);
		expect(serialized).toContain(TAIL_MARKER);
	});

	it("truncates a huge file payload in read_files structured output", () => {
		const builder = new MessageBuilder();
		const messages: Message[] = [
			toolUseMessage("call_1", "read_files", {
				files: [{ path: "/tmp/big.txt" }],
			}),
			structuredToolResultMessage("call_1", "read_files", [
				{
					query: "/tmp/big.txt",
					result: hugeText(),
					success: true,
				},
			]),
		];

		const result = builder.buildForApi(messages);
		const serialized = JSON.stringify(result);

		expect(serialized.length).toBeLessThan(120_000);
		expect(serialized).not.toContain(MIDDLE_SENTINEL);
		expect(serialized).toContain(HEAD_MARKER);
		expect(serialized).toContain(TAIL_MARKER);
		// The latest read of a file must not be rewritten as outdated.
		expect(serialized).not.toContain("[outdated");
	});

	it("omits an oversized read_files image result without corrupting base64", () => {
		const oversizedImage = imageData(96);
		const builder = new MessageBuilder({
			maxToolResultChars: 50_000,
			maxTotalTextBytes: 1_000_000,
			mediaBudget: {
				maxImageEncodedBytes: 48,
				maxImageDecodedBytes: 48,
				maxTotalMediaBytes: 512,
			},
		});
		const messages: Message[] = [
			toolUseMessage("call_1", "read_files", {
				files: [{ path: "/tmp/large.png" }],
			}),
			structuredToolResultMessage("call_1", "read_files", [
				{
					query: "/tmp/large.png",
					result: [
						"Successfully read image",
						{
							type: "image",
							data: oversizedImage,
							mediaType: "image/png",
						},
					],
					success: true,
				},
			]),
		];

		const result = builder.buildForApi(messages);
		const serialized = JSON.stringify(result);

		expect(serialized).toContain(
			"[media omitted: invalid or exceeds size limit]",
		);
		expect(serialized).not.toContain(oversizedImage);
		expect(serialized).not.toContain("...[truncated");
		expect(messages).toEqual([
			messages[0],
			structuredToolResultMessage("call_1", "read_files", [
				{
					query: "/tmp/large.png",
					result: [
						"Successfully read image",
						{
							type: "image",
							data: oversizedImage,
							mediaType: "image/png",
						},
					],
					success: true,
				},
			]),
		]);
	});

	it("omits oversized custom structured image results regardless of tool name", () => {
		const oversizedImage = imageData(96);
		const builder = new MessageBuilder({
			maxToolResultChars: 50_000,
			maxTotalTextBytes: 1_000_000,
			mediaBudget: {
				maxImageEncodedBytes: 48,
				maxImageDecodedBytes: 48,
				maxTotalMediaBytes: 512,
			},
		});
		const messages: Message[] = [
			toolUseMessage("call_1", "custom_mcp_tool", {
				path: "/tmp/large.png",
			}),
			structuredToolResultMessage("call_1", "custom_mcp_tool", [
				{
					query: "/tmp/large.png",
					result: {
						type: "image",
						data: oversizedImage,
						mediaType: "image/png",
					},
					success: true,
				},
			]),
		];

		const result = builder.buildForApi(messages);
		const serialized = JSON.stringify(result);

		expect(serialized).toContain(
			"[media omitted: invalid or exceeds size limit]",
		);
		expect(serialized).not.toContain(oversizedImage);
		expect(serialized).not.toContain("...[truncated");
	});

	it("omits malformed image-shaped objects instead of counting them as free text", () => {
		const hiddenPayload = imageData(4096);
		const builder = new MessageBuilder({
			maxToolResultChars: 50_000,
			maxTotalTextBytes: 1_000_000,
			mediaBudget: {
				maxImageEncodedBytes: 128,
				maxImageDecodedBytes: 128,
				maxTotalMediaBytes: 128,
			},
		});
		const messages: Message[] = [
			toolUseMessage("call_1", "custom_mcp_tool", {
				path: "/tmp/malformed.png",
			}),
			structuredToolResultMessage("call_1", "custom_mcp_tool", [
				{
					query: "/tmp/malformed.png",
					result: {
						type: "image",
						data: hiddenPayload,
					},
					success: true,
				},
			]),
		];

		const result = builder.buildForApi(messages);
		const serialized = JSON.stringify(result);

		expect(serialized).toContain(
			"[media omitted: invalid or exceeds size limit]",
		);
		expect(serialized).not.toContain(hiddenPayload);
		expect(serialized).not.toContain("...[truncated");
	});

	it("keeps valid small read_files images as native provider media", () => {
		const smallImage = imageData(16);
		const builder = new MessageBuilder({
			maxToolResultChars: 50_000,
			maxTotalTextBytes: 1_000_000,
			mediaBudget: {
				maxImageEncodedBytes: 128,
				maxImageDecodedBytes: 128,
				maxTotalMediaBytes: 128,
			},
		});
		const messages: Message[] = [
			toolUseMessage("call_1", "read_files", {
				files: [{ path: "/tmp/small.png" }],
			}),
			structuredToolResultMessage("call_1", "read_files", [
				{
					query: "/tmp/small.png",
					result: [
						"Successfully read image",
						{
							type: "image",
							data: smallImage,
							mediaType: "image/png",
						},
					],
					success: true,
				},
			]),
		];

		const built = builder.buildForApi(messages);
		const agentMessages = messagesToAgentMessages(built);
		const aiSdkMessages = formatMessagesForAiSdk(
			undefined,
			agentMessages.map(({ role, content }) => ({
				role,
				content,
			})) as unknown as AiSdkFormatterMessage[],
		);
		const serialized = JSON.stringify(aiSdkMessages);

		expect(serialized).toContain('"type":"file"');
		expect(serialized).toContain(smallImage);
		expect(serialized).not.toContain(
			"[media omitted: invalid or exceeds size limit]",
		);
	});

	it("applies the total media budget across otherwise valid images", () => {
		const firstImage = imageData(16);
		const secondImage = imageData(16, 2);
		const builder = new MessageBuilder({
			maxToolResultChars: 50_000,
			maxTotalTextBytes: 1_000_000,
			mediaBudget: {
				maxImageEncodedBytes: 128,
				maxImageDecodedBytes: 128,
				maxTotalMediaBytes: Buffer.byteLength(firstImage, "utf8"),
			},
		});
		const messages: Message[] = [
			toolUseMessage("call_1", "read_files", {
				files: [{ path: "/tmp/a.png" }, { path: "/tmp/b.png" }],
			}),
			structuredToolResultMessage("call_1", "read_files", [
				{
					query: "/tmp/a.png",
					result: [
						"Successfully read image",
						{
							type: "image",
							data: firstImage,
							mediaType: "image/png",
						},
					],
					success: true,
				},
				{
					query: "/tmp/b.png",
					result: [
						"Successfully read image",
						{
							type: "image",
							data: secondImage,
							mediaType: "image/png",
						},
					],
					success: true,
				},
			]),
		];

		const result = builder.buildForApi(messages);
		const serialized = JSON.stringify(result);

		expect(serialized).toContain(firstImage);
		expect(serialized).not.toContain(secondImage);
		expect(serialized).toContain(
			"[media omitted: invalid or exceeds size limit]",
		);
	});

	it("preserves the newest computer screenshot when older frames exhaust the media budget", () => {
		const olderScreen = imageData(16);
		const currentScreen = imageData(16, 2);
		const builder = new MessageBuilder({
			mediaBudget: {
				maxImageEncodedBytes: 128,
				maxImageDecodedBytes: 128,
				maxTotalMediaBytes: Buffer.byteLength(currentScreen, "utf8"),
			},
		});
		const messages: Message[] = [
			toolUseMessage("computer_1", "computer", { action: "screenshot" }),
			toolResultMessage("computer_1", "computer", [
				{ type: "text", text: "first screen" },
				{ type: "image", data: olderScreen, mediaType: "image/png" },
			]),
			toolUseMessage("computer_2", "computer", { action: "screenshot" }),
			toolResultMessage("computer_2", "computer", [
				{ type: "text", text: "current screen" },
				{ type: "image", data: currentScreen, mediaType: "image/png" },
			]),
		];
		const snapshot = structuredClone(messages);

		const first = builder.buildForApi(messages);
		const second = builder.buildForApi(messages);
		const serialized = JSON.stringify(first);

		expect(serialized).toContain(currentScreen);
		expect(serialized).not.toContain(olderScreen);
		expect(serialized).toContain(
			"[older computer screenshot omitted; superseded by the current screen]",
		);
		expect(serialized).not.toContain(
			"[media omitted: invalid or exceeds size limit]",
		);
		expect(second).toEqual(first);
		expect(messages).toEqual(snapshot);
	});

	it("projects a long computer session to one current screenshot", () => {
		const screenshots = Array.from({ length: 20 }, (_, index) =>
			imageData(420_000, index + 1),
		);
		const messages = screenshots.flatMap<Message>((data, index) => [
			toolUseMessage(`computer_${index}`, "computer", { action: "screenshot" }),
			toolResultMessage(`computer_${index}`, "computer", [
				{ type: "image", data, mediaType: "image/png" },
			]),
		]);
		const builder = new MessageBuilder();

		const built = builder.buildForApi(messages);
		const serialized = JSON.stringify(built);
		const aiSdkMessages = formatForAiSdk(built);
		const providerPayload = JSON.stringify(aiSdkMessages);
		const toolResults = aiSdkMessages
			.flatMap(({ content }) => (Array.isArray(content) ? content : []))
			.filter((part) => part.type === "tool-result");

		for (const older of screenshots.slice(0, -1)) {
			expect(serialized).not.toContain(older);
			expect(providerPayload).not.toContain(older);
		}
		expect(serialized).toContain(screenshots.at(-1));
		expect(serialized.match(/older computer screenshot omitted/g)).toHaveLength(
			19,
		);
		expect(serialized).not.toContain(
			"[media omitted: invalid or exceeds size limit]",
		);
		expect(toolResults).toEqual(
			screenshots.map((data, index) => ({
				type: "tool-result",
				toolCallId: `computer_${index}`,
				toolName: "computer",
				output: {
					type: "content",
					value:
						index === screenshots.length - 1
							? [
									{
										type: "file",
										data: { type: "data", data },
										mediaType: "image/png",
									},
								]
							: [
									{
										type: "text",
										text: "[older computer screenshot omitted; superseded by the current screen]",
									},
								],
				},
			})),
		);
		expect(providerPayload).toContain(screenshots.at(-1));
		expect(providerPayload).not.toContain(
			"[media omitted: invalid or exceeds size limit]",
		);
	});

	it("reserves the newest computer screenshot before unrelated historical media", () => {
		const attachment = imageData(16);
		const currentScreen = imageData(16, 2);
		const builder = new MessageBuilder({
			mediaBudget: {
				maxImageEncodedBytes: 128,
				maxImageDecodedBytes: 128,
				maxTotalMediaBytes: Buffer.byteLength(currentScreen, "utf8"),
			},
		});
		const messages: Message[] = [
			{
				role: "user",
				content: [{ type: "image", data: attachment, mediaType: "image/png" }],
			},
			toolUseMessage("computer_1", "computer", { action: "screenshot" }),
			toolResultMessage("computer_1", "computer", [
				{ type: "text", text: "current screen" },
				{ type: "image", data: currentScreen, mediaType: "image/png" },
			]),
		];

		const serialized = JSON.stringify(builder.buildForApi(messages));

		expect(serialized).toContain(currentScreen);
		expect(serialized).not.toContain(attachment);
		expect(serialized).toContain(
			"[media omitted: invalid or exceeds size limit]",
		);
	});

	it("uses a compacted computer result name to preserve its newest screenshot", () => {
		const olderScreen = imageData(16);
		const currentScreen = imageData(16, 2);
		const builder = new MessageBuilder({
			mediaBudget: {
				maxImageEncodedBytes: 128,
				maxImageDecodedBytes: 128,
				maxTotalMediaBytes: Buffer.byteLength(currentScreen, "utf8"),
			},
		});
		const messages: Message[] = [
			toolResultMessage("compacted_1", "computer", [
				{ type: "image", data: olderScreen, mediaType: "image/png" },
			]),
			structuredToolResultMessage("compacted_2", "computer", [
				{
					query: "current screen",
					result: {
						type: "image",
						data: currentScreen,
						mediaType: "image/png",
					},
					success: true,
				},
			]),
		];

		const serialized = JSON.stringify(builder.buildForApi(messages));

		expect(serialized).toContain(currentScreen);
		expect(serialized).not.toContain(olderScreen);
		expect(serialized).toContain(
			"[older computer screenshot omitted; superseded by the current screen]",
		);
	});

	it("does not collapse images returned by non-computer tools", () => {
		const firstImage = imageData(16);
		const secondImage = imageData(16, 2);
		const builder = new MessageBuilder({
			mediaBudget: {
				maxImageEncodedBytes: 128,
				maxImageDecodedBytes: 128,
				maxTotalMediaBytes: 256,
			},
		});
		const messages: Message[] = [
			toolUseMessage("read_1", "read_files", { files: ["/tmp/a.png"] }),
			toolResultMessage("read_1", "read_files", [
				{ type: "image", data: firstImage, mediaType: "image/png" },
			]),
			toolUseMessage("read_2", "read_files", { files: ["/tmp/b.png"] }),
			toolResultMessage("read_2", "read_files", [
				{ type: "image", data: secondImage, mediaType: "image/png" },
			]),
		];

		const serialized = JSON.stringify(builder.buildForApi(messages));

		expect(serialized).toContain(firstImage);
		expect(serialized).toContain(secondImage);
		expect(serialized).not.toContain("older computer screenshot omitted");
	});

	it("keeps the newest valid computer screenshot when a later image is invalid", () => {
		const validScreen = imageData(16);
		const builder = new MessageBuilder({
			mediaBudget: {
				maxImageEncodedBytes: 128,
				maxImageDecodedBytes: 128,
				maxTotalMediaBytes: Buffer.byteLength(validScreen, "utf8"),
			},
		});
		const messages: Message[] = [
			toolResultMessage("computer_1", "computer", [
				{ type: "image", data: validScreen, mediaType: "image/png" },
			]),
			toolResultMessage("computer_2", "computer", [
				{ type: "image", data: "not base64!", mediaType: "image/png" },
			]),
		];

		const serialized = JSON.stringify(builder.buildForApi(messages));

		expect(serialized).toContain(validScreen);
		expect(serialized).toContain(
			"[media omitted: invalid or exceeds size limit]",
		);
		expect(serialized).not.toContain("older computer screenshot omitted");
	});

	it("retains only one occurrence when computer results alias the same image object", () => {
		const data = imageData(16);
		const shared = { type: "image" as const, data, mediaType: "image/png" };
		const builder = new MessageBuilder({
			mediaBudget: {
				maxImageEncodedBytes: 128,
				maxImageDecodedBytes: 128,
				maxTotalMediaBytes: Buffer.byteLength(data, "utf8"),
			},
		});
		const messages: Message[] = [
			toolResultMessage("computer_1", "computer", [shared]),
			toolResultMessage("computer_2", "computer", [shared]),
		];

		const serialized = JSON.stringify(builder.buildForApi(messages));

		expect(serialized.match(new RegExp(data, "g"))).toHaveLength(1);
		expect(serialized).toContain(
			"[older computer screenshot omitted; superseded by the current screen]",
		);
	});

	it("truncates a huge fetch_web_content structured result", () => {
		// The web-fetch executor allows responses up to 5MB, so this tool must
		// be covered by the truncation targets like the other bulk-output tools.
		const builder = new MessageBuilder();
		const messages: Message[] = [
			toolUseMessage("call_1", "fetch_web_content", {
				requests: [{ url: "https://example.com/huge-page" }],
			}),
			structuredToolResultMessage("call_1", "fetch_web_content", [
				{
					query: "https://example.com/huge-page",
					result: hugeText(),
					success: true,
				},
			]),
		];

		const result = builder.buildForApi(messages);
		const serialized = JSON.stringify(result);

		expect(serialized.length).toBeLessThan(120_000);
		expect(serialized).not.toContain(MIDDLE_SENTINEL);
		expect(serialized).toContain(HEAD_MARKER);
		expect(serialized).toContain(TAIL_MARKER);
	});

	it("applies the aggregate text budget to nested structured strings", () => {
		const builder = new MessageBuilder({
			maxToolResultChars: 50_000,
			maxTotalTextBytes: 100_000,
		});
		// Five results of ~40k chars each: every nested string is below the
		// per-result limit, but the aggregate (~200k) exceeds the budget.
		const messages: Message[] = [];
		for (let i = 0; i < 5; i++) {
			const name = i % 2 === 0 ? "run_commands" : "read_files";
			messages.push(
				toolUseMessage(`call_${i}`, name, { commands: [`cmd ${i}`] }),
				structuredToolResultMessage(`call_${i}`, name, [
					{
						query: `cmd ${i}`,
						result: `chunk_${i}_`.repeat(4_000),
						success: true,
					},
				]),
			);
		}

		const result = builder.buildForApi(messages);

		let toolResultStringBytes = 0;
		for (const message of result) {
			if (!Array.isArray(message.content)) {
				continue;
			}
			for (const block of message.content) {
				if (block.type === "tool_result") {
					toolResultStringBytes += sumStringBytes(block.content);
				}
			}
		}

		expect(toolResultStringBytes).toBeLessThanOrEqual(100_000);
		expect(JSON.stringify(result)).toContain("provider request budget");
	});

	it("does not mutate the original structured tool results", () => {
		const builder = new MessageBuilder({
			maxToolResultChars: 10_000,
			maxTotalTextBytes: 20_000,
		});
		const messages: Message[] = [
			toolUseMessage("call_1", "run_commands", { commands: ["cat a.log"] }),
			structuredToolResultMessage("call_1", "run_commands", [
				{
					query: "cat a.log",
					result: hugeText(50_000),
					success: true,
				},
			]),
			toolUseMessage("call_2", "run_commands", { commands: ["cat b.log"] }),
			structuredToolResultMessage("call_2", "run_commands", [
				{
					query: "cat b.log",
					result: hugeText(50_000),
					success: true,
				},
			]),
		];
		const snapshot = structuredClone(messages);

		const result = builder.buildForApi(messages);

		expect(messages).toEqual(snapshot);
		expect(JSON.stringify(result)).not.toContain(MIDDLE_SENTINEL);
	});

	it("keeps huge nested strings out of provider-formatted AI SDK messages", () => {
		const builder = new MessageBuilder();
		const messages: Message[] = [
			toolUseMessage("call_1", "run_commands", {
				commands: ["cat big.log"],
			}),
			structuredToolResultMessage("call_1", "run_commands", [
				{
					query: "cat big.log",
					result: hugeText(),
					success: true,
				},
			]),
		];

		const built = builder.buildForApi(messages);
		const agentMessages = messagesToAgentMessages(built);
		const aiSdkMessages = formatMessagesForAiSdk(
			undefined,
			agentMessages.map(({ role, content }) => ({
				role,
				content,
			})) as unknown as AiSdkFormatterMessage[],
		);
		const serialized = JSON.stringify(aiSdkMessages);

		expect(serialized.length).toBeLessThan(130_000);
		expect(serialized).not.toContain(MIDDLE_SENTINEL);
		expect(serialized).toContain(HEAD_MARKER);
		expect(serialized).toContain(TAIL_MARKER);
	});
});

/**
 * Coverage for default-on truncation (no tool allowlist), tool_use input
 * budget accounting, tool_result.name fallback, and binary block protection.
 */
describe("MessageBuilder default-on truncation", () => {
	it("truncates huge results from MCP/custom tools that were never on the old allowlist", () => {
		const builder = new MessageBuilder({ maxToolResultChars: 100 });
		const messages: Message[] = [
			{
				role: "assistant",
				content: [
					{
						type: "tool_use",
						id: "tool_1",
						name: "mcp__github__get_pull_request_diff",
						input: { pull_number: 42 },
					},
				],
			},
			{
				role: "user",
				content: [
					{
						type: "tool_result",
						tool_use_id: "tool_1",
						name: "mcp__github__get_pull_request_diff",
						content: "d".repeat(5_000),
					},
				],
			},
		];

		const result = builder.buildForApi(messages);
		const block = Array.isArray(result[1].content)
			? result[1].content[0]
			: undefined;
		if (block?.type !== "tool_result" || typeof block.content !== "string") {
			throw new Error("expected tool_result with string content");
		}
		expect(block.content.length).toBeLessThanOrEqual(100);
		expect(block.content).toContain("...[truncated");
	});

	it("collects non-builtin tool results as aggregate budget candidates", () => {
		const builder = new MessageBuilder({
			maxToolResultChars: 50_000,
			maxTotalTextBytes: 20_000,
		});
		const messages: Message[] = [
			{
				role: "assistant",
				content: [
					{
						type: "tool_use",
						id: "tool_1",
						name: "my_custom_dump_tool",
						input: {},
					},
				],
			},
			{
				role: "user",
				content: [
					{
						type: "tool_result",
						tool_use_id: "tool_1",
						name: "my_custom_dump_tool",
						content: [{ type: "text", text: "e".repeat(30_000) }],
					},
				],
			},
		];

		const result = builder.buildForApi(messages);
		const block = Array.isArray(result[1].content)
			? result[1].content[0]
			: undefined;
		if (block?.type !== "tool_result" || !Array.isArray(block.content)) {
			throw new Error("expected tool_result with array content");
		}
		const entry = block.content[0];
		if (entry.type !== "text") {
			throw new Error("expected text entry");
		}
		expect(Buffer.byteLength(entry.text, "utf8")).toBeLessThanOrEqual(20_000);
		expect(entry.text).toContain("provider request budget");
	});

	it("counts tool_use input strings toward the aggregate budget", () => {
		const builder = new MessageBuilder({
			maxToolResultChars: 50_000,
			maxTotalTextBytes: 20_000,
		});
		const hugeInput = "f".repeat(15_000);
		const messages: Message[] = [
			{
				role: "assistant",
				content: [
					{
						type: "tool_use",
						id: "tool_1",
						name: "run_commands",
						input: { commands: [hugeInput] },
					},
				],
			},
			{
				role: "user",
				content: [
					{
						type: "tool_result",
						tool_use_id: "tool_1",
						name: "run_commands",
						content: "g".repeat(10_000),
					},
				],
			},
		];

		const result = builder.buildForApi(messages);
		// Result alone (10k) is under the 20k budget; only counting the 15k
		// tool_use input pushes the total over and forces budget truncation.
		const resultBlock = Array.isArray(result[1].content)
			? result[1].content[0]
			: undefined;
		if (
			resultBlock?.type !== "tool_result" ||
			typeof resultBlock.content !== "string"
		) {
			throw new Error("expected tool_result with string content");
		}
		expect(resultBlock.content).toContain("provider request budget");

		// Tool results absorb the overflow first, so the model-generated
		// arguments stay byte-identical whenever results alone can cover it.
		const useBlock = Array.isArray(result[0].content)
			? result[0].content[0]
			: undefined;
		if (useBlock?.type !== "tool_use") {
			throw new Error("expected tool_use");
		}
		expect(useBlock.input).toEqual({ commands: [hugeInput] });
	});

	it("truncates oversized tool_use inputs as a last resort when results cannot absorb the overflow", () => {
		const builder = new MessageBuilder({
			maxToolResultChars: 50_000,
			maxTotalTextBytes: 20_000,
		});
		const hugeInput = "f".repeat(40_000);
		const messages: Message[] = [
			{
				role: "assistant",
				content: [
					{
						type: "tool_use",
						id: "tool_1",
						name: "run_commands",
						input: { commands: [hugeInput] },
					},
				],
			},
			{
				role: "user",
				content: [
					{
						type: "tool_result",
						tool_use_id: "tool_1",
						name: "run_commands",
						content: "g".repeat(10_000),
					},
				],
			},
		];

		const result = builder.buildForApi(messages);

		// The result shrinks to the floor first, but that alone cannot bring
		// 50k total under the 20k budget, so the input is truncated too.
		const useBlock = Array.isArray(result[0].content)
			? result[0].content[0]
			: undefined;
		if (useBlock?.type !== "tool_use") {
			throw new Error("expected tool_use");
		}
		const builtInput = (useBlock.input as { commands: string[] }).commands[0];
		expect(builtInput).toContain("provider request budget");
		expect(Buffer.byteLength(builtInput, "utf8")).toBeLessThan(40_000);

		const totalBytes = JSON.stringify(result).length;
		expect(totalBytes).toBeLessThan(25_000);

		// Original history must stay untouched.
		const originalUse = Array.isArray(messages[0].content)
			? messages[0].content[0]
			: undefined;
		if (originalUse?.type !== "tool_use") {
			throw new Error("expected tool_use");
		}
		expect((originalUse.input as { commands: string[] }).commands[0]).toBe(
			hugeInput,
		);
	});

	it("rewrites outdated reads on orphaned tool results via the name fallback", () => {
		const builder = new MessageBuilder({ minOutdatedRewriteBytes: 0 });
		const oldRead = JSON.stringify([
			{ path: "/tmp/a.txt", result: "OLD CONTENT" },
		]);
		const messages: Message[] = [
			{
				role: "user",
				// Orphaned result: its tool_use was dropped (e.g. compaction), so
				// only the name field identifies it as a read tool.
				content: [
					{
						type: "tool_result",
						tool_use_id: "tool_orphan",
						name: "read_files",
						content: oldRead,
					},
				],
			},
			{
				role: "assistant",
				content: [
					{
						type: "tool_use",
						id: "tool_2",
						name: "read_files",
						input: { file_paths: ["/tmp/a.txt"] },
					},
				],
			},
			{
				role: "user",
				content: [
					{
						type: "tool_result",
						tool_use_id: "tool_2",
						name: "read_files",
						content: JSON.stringify([
							{ path: "/tmp/a.txt", result: "NEW CONTENT" },
						]),
					},
				],
			},
		];

		const result = builder.buildForApi(messages);
		const orphan = Array.isArray(result[0].content)
			? result[0].content[0]
			: undefined;
		if (orphan?.type !== "tool_result") {
			throw new Error("expected tool_result");
		}
		expect(JSON.stringify(orphan.content)).toContain(
			"[outdated - see the latest file content]",
		);
		expect(JSON.stringify(orphan.content)).not.toContain("OLD CONTENT");
		expect(JSON.stringify(result[2].content)).toContain("NEW CONTENT");
	});

	it("truncates unsupported document data blocks nested in structured results", () => {
		const builder = new MessageBuilder({
			maxToolResultChars: 100,
			maxTotalTextBytes: 1_000,
		});
		const pdfData = "p".repeat(5_000);
		const messages: Message[] = [
			{
				role: "assistant",
				content: [
					{
						type: "tool_use",
						id: "tool_1",
						name: "fetch_web_content",
						input: { url: "https://example.com/report.pdf" },
					},
				],
			},
			{
				role: "user",
				content: [
					{
						type: "tool_result",
						tool_use_id: "tool_1",
						name: "fetch_web_content",
						content: [
							{
								query: "https://example.com/report.pdf",
								result: [
									{
										type: "document",
										data: pdfData,
										mediaType: "application/pdf",
									},
									{ type: "text", text: "h".repeat(5_000) },
								],
								success: true,
							},
						] as unknown as ToolResultContent["content"],
					},
				],
			},
		];

		const result = builder.buildForApi(messages);
		const block = Array.isArray(result[1].content)
			? result[1].content[0]
			: undefined;
		if (block?.type !== "tool_result" || !Array.isArray(block.content)) {
			throw new Error("expected tool_result with array content");
		}
		const entry = block.content[0] as unknown as {
			result: Array<{ type: string; data?: string; text?: string }>;
		};
		const doc = entry.result.find((item) => item.type === "document");
		const text = entry.result.find((item) => item.type === "text");
		expect(doc?.data).not.toBe(pdfData);
		expect(doc?.data?.length).toBeLessThanOrEqual(100);
		expect(doc?.data).toContain("...[truncated");
		expect(text?.text).toContain("...[truncated");

		const formattedPayload = JSON.stringify(
			formatMessagesForAiSdk(
				undefined,
				messagesToAgentMessages(result).map(({ role, content }) => ({
					role,
					content,
				})) as unknown as AiSdkFormatterMessage[],
			),
		);
		expect(formattedPayload).not.toContain(pdfData);
		expect(formattedPayload.length).toBeLessThan(1_000);
	});

	it("preserves nested image data that the formatter hoists natively", () => {
		const builder = new MessageBuilder({ maxToolResultChars: 100 });
		const imageData = "i".repeat(5_000);
		const messages: Message[] = [
			{
				role: "assistant",
				content: [
					{
						type: "tool_use",
						id: "tool_1",
						name: "read_files",
						input: { file_paths: ["/tmp/image.png"] },
					},
				],
			},
			{
				role: "user",
				content: [
					{
						type: "tool_result",
						tool_use_id: "tool_1",
						name: "read_files",
						content: [
							{
								query: "/tmp/image.png",
								result: [
									{ type: "text", text: "Successfully read image" },
									{
										type: "image",
										data: imageData,
										mediaType: "image/png",
									},
									{ type: "text", text: "h".repeat(5_000) },
								],
								success: true,
							},
						] as unknown as ToolResultContent["content"],
					},
				],
			},
		];

		const result = builder.buildForApi(messages);
		const block = Array.isArray(result[1].content)
			? result[1].content[0]
			: undefined;
		if (block?.type !== "tool_result" || !Array.isArray(block.content)) {
			throw new Error("expected tool_result with array content");
		}
		const entry = block.content[0] as unknown as {
			result: Array<{ type: string; data?: string; text?: string }>;
		};
		const image = entry.result.find((item) => item.type === "image");
		const longText = entry.result.find(
			(item) => item.type === "text" && item.text?.startsWith("h"),
		);
		expect(image?.data).toBe(imageData);
		expect(longText?.text).toContain("...[truncated");

		const formattedPayload = JSON.stringify(
			formatMessagesForAiSdk(
				undefined,
				messagesToAgentMessages(result).map(({ role, content }) => ({
					role,
					content,
				})) as unknown as AiSdkFormatterMessage[],
			),
		);
		expect(formattedPayload).toContain('"type":"file"');
		expect(formattedPayload).toContain(imageData);
	});

	it("truncates textual {type, data} payloads that are not known binary blocks", () => {
		const builder = new MessageBuilder({ maxToolResultChars: 100 });
		const messages: Message[] = [
			{
				role: "assistant",
				content: [
					{
						type: "tool_use",
						id: "tool_1",
						name: "dump_server_logs",
						input: {},
					},
				],
			},
			{
				role: "user",
				content: [
					{
						type: "tool_result",
						tool_use_id: "tool_1",
						name: "dump_server_logs",
						content: [
							{
								query: "logs",
								result: [{ type: "log", data: "x".repeat(5_000) }],
								success: true,
							},
						] as unknown as ToolResultContent["content"],
					},
				],
			},
		];

		const result = builder.buildForApi(messages);
		const block = Array.isArray(result[1].content)
			? result[1].content[0]
			: undefined;
		if (block?.type !== "tool_result" || !Array.isArray(block.content)) {
			throw new Error("expected tool_result with array content");
		}
		const entry = block.content[0] as unknown as {
			result: Array<{ type: string; data: string }>;
		};
		const log = entry.result.find((item) => item.type === "log");
		if (!log) {
			throw new Error("expected log entry");
		}
		expect(log.data.length).toBeLessThanOrEqual(100);
		expect(log.data).toContain("...[truncated");
	});

	it("caps user file attachments separately from tool results", () => {
		const builder = new MessageBuilder();
		const underFileCap = "a".repeat(20_000);
		const overFileCap = "b".repeat(60_000);
		const messages: Message[] = [
			{
				role: "user",
				content: [
					{ type: "file", path: "/tmp/notes.md", content: underFileCap },
					{ type: "file", path: "/tmp/dump.log", content: overFileCap },
					{ type: "text", text: "summarize these" },
				],
			},
		];

		const result = builder.buildForApi(messages);
		const content = result[0].content;
		if (!Array.isArray(content)) {
			throw new Error("expected array content");
		}
		const [small, large] = content;
		if (small?.type !== "file" || large?.type !== "file") {
			throw new Error("expected file blocks");
		}
		// 20k would be mutilated under the 8k tool-result cap; attachments get
		// the dedicated file cap instead.
		expect(small.content).toBe(underFileCap);
		expect(large.content.length).toBeLessThanOrEqual(
			DEFAULT_MAX_FILE_CONTENT_CHARS,
		);
		expect(large.content).toContain("...[truncated");
	});
});

/** Mimics the runtime provider-request path, which rebuilds fresh Message
 * objects every request via the agent-message codec. */
function codecRoundTrip(messages: Message[]): Message[] {
	return agentMessagesToMessages(messagesToAgentMessages(messages));
}

const SMALL_CONTENT = (v: number) => `export const x = ${v};\n`.repeat(40); // ~1KB
const LARGE_CONTENT = (v: number) => `export const x = ${v};\n`.repeat(7_000); // ~140KB (> 64KB threshold)

function readToolUse(id: string, path = "src/a.ts"): Message {
	return {
		role: "assistant",
		content: [
			{ type: "text", text: `reading ${path} (${id})` },
			{
				type: "tool_use",
				id,
				name: "read_files",
				input: { files: [{ path }] },
			},
		],
	};
}

function readToolResult(
	id: string,
	content: string,
	path = "src/a.ts",
): Message {
	return {
		role: "user",
		content: [
			{
				type: "tool_result",
				tool_use_id: id,
				name: "read_files",
				content: JSON.stringify([{ path, result: content }]),
			},
		],
	};
}

function structuredReadToolResult(
	id: string,
	content: unknown,
	path = "src/a.ts",
): Message {
	return {
		role: "user",
		content: [
			{
				type: "tool_result",
				tool_use_id: id,
				name: "read_files",
				// Mirrors the real default-tool shape emitted by createReadFilesTool:
				// ToolOperationResult[] entries are stored directly, without a
				// text/image/file `type` discriminator.
				content: [
					{
						query: path,
						result: content,
						success: true,
					},
				] as unknown as ToolResultContent["content"],
			},
		],
	};
}

function serializedBlockAt(result: Message[], index: number): string {
	return JSON.stringify(result[index]);
}

describe("MessageBuilder outdated-read rewrite batching (prefix-cache stability)", () => {
	it("defers small outdated rewrites so request N stays a byte-stable prefix of request N+1", () => {
		const builder = new MessageBuilder();
		const base: Message[] = [
			{ role: "user", content: "task" },
			readToolUse("t1"),
			readToolResult("t1", SMALL_CONTENT(1)),
		];
		const reqA = builder.buildForApi(base);
		const firstResultA = serializedBlockAt(reqA, 2);
		expect(firstResultA).toContain("export const x = 1;");

		// Re-read the same file: ~1KB reclaimable, below the batch threshold.
		const withReread: Message[] = [
			...base,
			readToolUse("t2"),
			readToolResult("t2", SMALL_CONTENT(2)),
		];
		const reqB = builder.buildForApi(withReread);

		// The earlier read result must be byte-identical: no mid-transcript
		// mutation, so the provider prefix cache stays valid.
		expect(serializedBlockAt(reqB, 2)).toEqual(firstResultA);
		expect(serializedBlockAt(reqB, 2)).not.toContain("outdated");
	});

	it("commits batched rewrites once reclaimable bytes cross the threshold", () => {
		const builder = new MessageBuilder({ minOutdatedRewriteBytes: 7_000 });
		const base: Message[] = [
			{ role: "user", content: "task" },
			readToolUse("t1"),
			readToolResult("t1", LARGE_CONTENT(1)),
			readToolUse("t2"),
			readToolResult("t2", LARGE_CONTENT(2)),
		];
		// First build: t1 is outdated (~50KB provider-bound reclaimable),
		// so the rewrite commits immediately.
		const reqA = builder.buildForApi(base);
		expect(serializedBlockAt(reqA, 2)).toContain(
			"outdated - see the latest file content",
		);
		expect(serializedBlockAt(reqA, 2)).not.toContain("export const x = 1;");
		// Latest read is untouched.
		expect(serializedBlockAt(reqA, 4)).toContain("export const x = 2;");
	});

	it("keeps committed rewrites sticky across subsequent builds", () => {
		const builder = new MessageBuilder({ minOutdatedRewriteBytes: 7_000 });
		const base: Message[] = [
			{ role: "user", content: "task" },
			readToolUse("t1"),
			readToolResult("t1", LARGE_CONTENT(1)),
			readToolUse("t2"),
			readToolResult("t2", LARGE_CONTENT(2)),
		];
		const reqA = builder.buildForApi(base);
		const rewrittenA = serializedBlockAt(reqA, 2);
		expect(rewrittenA).toContain("outdated");

		// Append unrelated activity; the committed rewrite must reproduce
		// byte-identically so the prefix remains stable.
		const extended: Message[] = [
			...base,
			{
				role: "assistant",
				content: [
					{ type: "text", text: "running tests" },
					{
						type: "tool_use",
						id: "t3",
						name: "bash",
						input: { command: "npm test" },
					},
				],
			},
			{
				role: "user",
				content: [
					{
						type: "tool_result",
						tool_use_id: "t3",
						name: "bash",
						content: "tests passed",
					},
				],
			},
		];
		const reqB = builder.buildForApi(extended);
		expect(serializedBlockAt(reqB, 2)).toEqual(rewrittenA);
	});

	it("counts multi-file read results per outdated locator, not per whole block", () => {
		// One read_files call returns files A, B, C (~850 bytes each entry).
		// Only A is later re-read, so the reclaimable amount is ~850 bytes —
		// NOT the ~2.5KB whole-block size. With a 2KB threshold, a whole-block
		// (over)count would commit immediately; correct per-locator attribution
		// must defer.
		const builder = new MessageBuilder({ minOutdatedRewriteBytes: 2_000 });
		const multiReadUse: Message = {
			role: "assistant",
			content: [
				{ type: "text", text: "reading three files" },
				{
					type: "tool_use",
					id: "t1",
					name: "read_files",
					input: {
						files: [
							{ path: "src/a.ts" },
							{ path: "src/b.ts" },
							{ path: "src/c.ts" },
						],
					},
				},
			],
		};
		const multiReadResult: Message = {
			role: "user",
			content: [
				{
					type: "tool_result",
					tool_use_id: "t1",
					name: "read_files",
					content: JSON.stringify([
						{ path: "src/a.ts", result: SMALL_CONTENT(1) },
						{ path: "src/b.ts", result: SMALL_CONTENT(2) },
						{ path: "src/c.ts", result: SMALL_CONTENT(3) },
					]),
				},
			],
		};
		const messages: Message[] = [
			{ role: "user", content: "task" },
			multiReadUse,
			multiReadResult,
			readToolUse("t2", "src/a.ts"),
			readToolResult("t2", SMALL_CONTENT(4), "src/a.ts"),
		];
		const deferred = builder.buildForApi(messages);
		// Only ~850 bytes (entry A) is reclaimable: must stay below the 2KB
		// threshold and remain pending. Whole-block counting (~2.5KB) would
		// wrongly commit here.
		expect(JSON.stringify(deferred)).not.toContain("outdated");

		// Re-read B as well: reclaimable is now A+B (~1.7KB)... still below.
		const withB: Message[] = [
			...messages,
			readToolUse("t3", "src/b.ts"),
			readToolResult("t3", SMALL_CONTENT(5), "src/b.ts"),
		];
		expect(JSON.stringify(builder.buildForApi(withB))).not.toContain(
			"outdated",
		);

		// Re-read C too: A+B+C (~2.5KB) crosses the 2KB threshold; all three
		// stale entries in the multi-read result commit together.
		const withC: Message[] = [
			...withB,
			readToolUse("t4", "src/c.ts"),
			readToolResult("t4", SMALL_CONTENT(6), "src/c.ts"),
		];
		const committed = builder.buildForApi(withC);
		const multiBlock = JSON.stringify(committed[2]);
		expect(multiBlock).toContain("outdated - see the latest file content");
		expect(multiBlock).not.toContain("export const x = 1;");
		expect(multiBlock).not.toContain("export const x = 2;");
		expect(multiBlock).not.toContain("export const x = 3;");
	});

	it("uses provider-bound stale bytes after per-result truncation", () => {
		const builder = new MessageBuilder({ minOutdatedRewriteBytes: 60_000 });
		const messages: Message[] = [
			{ role: "user", content: "task" },
			readToolUse("t1"),
			readToolResult("t1", LARGE_CONTENT(1)),
			readToolUse("t2"),
			readToolResult("t2", LARGE_CONTENT(2)),
		];

		const result = builder.buildForApi(messages);

		// Raw t1 history is ~140KB, but the provider-bound stale entry is capped
		// near 50KB before threshold accounting. A 60KB threshold must defer.
		expect(JSON.stringify(result[2])).not.toContain("outdated");
		expect(JSON.stringify(result[2])).toContain("...[truncated");
	});

	it("clears committed rewrite state on explicit conversation reset", () => {
		const builder = new MessageBuilder({ minOutdatedRewriteBytes: 0 });
		const firstConversation: Message[] = [
			{ role: "user", content: "task one" },
			readToolUse("t1"),
			readToolResult("t1", SMALL_CONTENT(1)),
			readToolUse("t2"),
			readToolResult("t2", SMALL_CONTENT(2)),
		];
		expect(JSON.stringify(builder.buildForApi(firstConversation)[2])).toContain(
			"outdated",
		);

		builder.resetConversationState();
		const restoredConversationWithReusedId: Message[] = [
			{ role: "user", content: "task two" },
			readToolUse("t1"),
			readToolResult("t1", SMALL_CONTENT(3)),
		];
		const restored = builder.buildForApi(restoredConversationWithReusedId);

		expect(JSON.stringify(restored[2])).not.toContain("outdated");
		expect(JSON.stringify(restored[2])).toContain("export const x = 3;");
	});

	it("keeps batching state when the runtime rebuilds fresh message objects per request", () => {
		const builder = new MessageBuilder({ minOutdatedRewriteBytes: 7_000 });
		const history: Message[] = [
			{ role: "user", content: "task" },
			readToolUse("t1", "src/big.ts"),
			readToolResult("t1", LARGE_CONTENT(1), "src/big.ts"),
			readToolUse("t2", "src/big.ts"),
			readToolResult("t2", LARGE_CONTENT(2), "src/big.ts"),
		];
		// Request A: t1 (~50KB provider-bound stale) crosses the test threshold and commits.
		const reqA = builder.buildForApi(codecRoundTrip(history));
		expect(JSON.stringify(reqA[2])).toContain("outdated");

		// Request B: a ~1KB re-read makes t3 newly stale. The committed big read
		// must NOT be recounted as pending, so t3 stays deferred.
		history.push(
			readToolUse("t3", "src/small.ts"),
			readToolResult("t3", SMALL_CONTENT(1), "src/small.ts"),
			readToolUse("t4", "src/small.ts"),
			readToolResult("t4", SMALL_CONTENT(2), "src/small.ts"),
		);
		const reqB = builder.buildForApi(codecRoundTrip(history));
		expect(JSON.stringify(reqB[2])).toContain("outdated"); // t1 sticky
		expect(JSON.stringify(reqB[6])).not.toContain("outdated"); // t3 deferred
		expect(JSON.stringify(reqB[6])).toContain("export const x = 1;");
	});

	it("restores full content after rollback even with fresh message objects", () => {
		const builder = new MessageBuilder({ minOutdatedRewriteBytes: 7_000 });
		const t1Only: Message[] = [
			{ role: "user", content: "task" },
			readToolUse("t1"),
			readToolResult("t1", LARGE_CONTENT(1)),
		];
		const withReread: Message[] = [
			...t1Only,
			readToolUse("t2"),
			readToolResult("t2", LARGE_CONTENT(2)),
		];
		const reqA = builder.buildForApi(codecRoundTrip(withReread));
		expect(JSON.stringify(reqA[2])).toContain("outdated");

		const reqB = builder.buildForApi(codecRoundTrip(t1Only));
		expect(JSON.stringify(reqB[2])).not.toContain("outdated");
		expect(JSON.stringify(reqB[2])).toContain("export const x = 1;");
	});

	it("keeps committed rewrites applied when compaction drops the paired tool_use", () => {
		const builder = new MessageBuilder({ minOutdatedRewriteBytes: 7_000 });
		const withReread: Message[] = [
			{ role: "user", content: "task" },
			readToolUse("t1"),
			readToolResult("t1", LARGE_CONTENT(1)),
			readToolUse("t2"),
			readToolResult("t2", LARGE_CONTENT(2)),
		];
		const reqA = builder.buildForApi(codecRoundTrip(withReread));
		const rewrittenA = JSON.stringify(reqA[2]);
		expect(rewrittenA).toContain("outdated");

		// Compaction drops t1's tool_use but keeps the stale result, and the
		// runtime delivers fresh objects so the name index rebuilds without
		// t1. The rewrite must stay applied (via tool_result.name) so the
		// suffix after the orphaned block is not mutated back to full content.
		const compacted: Message[] = [
			withReread[0],
			{
				role: "assistant",
				content: [{ type: "text", text: "reading src/a.ts (t1)" }],
			},
			...withReread.slice(2),
		];
		const reqB = builder.buildForApi(codecRoundTrip(compacted));
		expect(JSON.stringify(reqB[2])).toContain("outdated");
		expect(JSON.stringify(reqB[2])).not.toContain("export const x = 1;");
	});

	it("counts stale image payload bytes toward the batch threshold", () => {
		const builder = new MessageBuilder({ minOutdatedRewriteBytes: 2_000 });
		const imageReadResult: Message = {
			role: "user",
			content: [
				{
					type: "tool_result",
					tool_use_id: "t1",
					name: "read_files",
					content: [
						{
							type: "text",
							text: JSON.stringify([
								{ path: "img/shot.png", result: "Successfully read image" },
							]),
						},
						{ type: "image", data: "A".repeat(4_000), mediaType: "image/png" },
					],
				},
			],
		};
		const messages: Message[] = [
			{ role: "user", content: "task" },
			readToolUse("t1", "img/shot.png"),
			imageReadResult,
			readToolUse("t2", "img/shot.png"),
			readToolResult("t2", SMALL_CONTENT(1), "img/shot.png"),
		];
		// Text marker alone is ~70 bytes — below the 2KB threshold. The 4KB
		// base64 payload must count, committing the batch.
		const result = builder.buildForApi(messages);
		const block = JSON.stringify(result[2]);
		expect(block).toContain("outdated");
		expect(block).not.toContain("AAAA");
	});

	it("batches and rewrites structured ToolOperationResult read_files entries", () => {
		const builder = new MessageBuilder({ minOutdatedRewriteBytes: 7_000 });
		const messages: Message[] = [
			{ role: "user", content: "task" },
			readToolUse("t1"),
			structuredReadToolResult("t1", LARGE_CONTENT(1)),
			readToolUse("t2"),
			structuredReadToolResult("t2", LARGE_CONTENT(2)),
		];

		const result = builder.buildForApi(messages);
		const firstRead = JSON.stringify(result[2]);
		const latestRead = JSON.stringify(result[4]);

		expect(firstRead).toContain("outdated - see the latest file content");
		expect(firstRead).toContain('"query":"src/a.ts"');
		expect(firstRead).toContain('"success":true');
		expect(firstRead).not.toContain("export const x = 1;");
		expect(latestRead).toContain("export const x = 2;");
	});

	it("keeps structured ToolOperationResult batching stable across codec round-trips", () => {
		const builder = new MessageBuilder({ minOutdatedRewriteBytes: 7_000 });
		const history: Message[] = [
			{ role: "user", content: "task" },
			readToolUse("t1", "src/big.ts"),
			structuredReadToolResult("t1", LARGE_CONTENT(1), "src/big.ts"),
			readToolUse("t2", "src/big.ts"),
			structuredReadToolResult("t2", LARGE_CONTENT(2), "src/big.ts"),
		];

		const reqA = builder.buildForApi(codecRoundTrip(history));
		expect(JSON.stringify(reqA[2])).toContain("outdated");

		history.push(
			readToolUse("t3", "src/small.ts"),
			structuredReadToolResult("t3", SMALL_CONTENT(1), "src/small.ts"),
			readToolUse("t4", "src/small.ts"),
			structuredReadToolResult("t4", SMALL_CONTENT(2), "src/small.ts"),
		);
		const reqB = builder.buildForApi(codecRoundTrip(history));

		expect(JSON.stringify(reqB[2])).toContain("outdated");
		expect(JSON.stringify(reqB[6])).not.toContain("outdated");
		expect(JSON.stringify(reqB[6])).toContain("export const x = 1;");
	});

	it("rewrites eagerly when threshold is 0 (legacy behavior)", () => {
		const builder = new MessageBuilder({ minOutdatedRewriteBytes: 0 });
		const messages: Message[] = [
			{ role: "user", content: "task" },
			readToolUse("t1"),
			readToolResult("t1", SMALL_CONTENT(1)),
			readToolUse("t2"),
			readToolResult("t2", SMALL_CONTENT(2)),
		];
		const result = builder.buildForApi(messages);
		expect(serializedBlockAt(result, 2)).toContain("outdated");
	});

	it("does not rewrite outdated reads when threshold is Infinity", () => {
		const builder = new MessageBuilder({
			minOutdatedRewriteBytes: Number.POSITIVE_INFINITY,
		});
		const messages: Message[] = [
			{ role: "user", content: "task" },
			readToolUse("t1"),
			readToolResult("t1", LARGE_CONTENT(1)),
			readToolUse("t2"),
			readToolResult("t2", LARGE_CONTENT(2)),
		];

		const result = builder.buildForApi(messages);
		expect(serializedBlockAt(result, 2)).not.toContain("outdated");
		expect(serializedBlockAt(result, 2)).toContain("export const x = 1;");
	});
});

describe("MessageBuilder read-result cap", () => {
	const READ_PATH = "/repo/README.md";
	const READ_FOOTER =
		"\n\n[Showing lines 1-900 of 2400. Use start_line/end_line to read other sections.]";
	// Exactly what the file-read executor hands back for a capped window: a
	// body that fills its character cap, plus the paging footer.
	const TOOL_CAPPED_READ = `${"r".repeat(MAX_READ_OUTPUT_CHARS - READ_FOOTER.length)}${READ_FOOTER}`;
	// Twice the file-content cap around a sentinel that only survives when
	// nothing cuts the middle.
	const MIDDLE_SENTINEL = "__MIDDLE__";
	const OVERSIZED_READ = `${"a".repeat(DEFAULT_MAX_FILE_CONTENT_CHARS)}${MIDDLE_SENTINEL}${"b".repeat(DEFAULT_MAX_FILE_CONTENT_CHARS)}`;
	// Below the default tool-result cap, so an override that is ignored
	// cannot pass by accident.
	const EXPLICIT_CAP = DEFAULT_MAX_TOOL_RESULT_CHARS / 2;
	const TRUNCATION_MARKER = "...[truncated";

	function toolMessages(
		name: string,
		input: Record<string, unknown>,
		content: ToolResultContent["content"],
	): Message[] {
		return [
			{ role: "user", content: "task" },
			{
				role: "assistant",
				content: [{ type: "tool_use", id: "call_1", name, input }],
			},
			{
				role: "user",
				content: [
					{ type: "tool_result", tool_use_id: "call_1", name, content },
				],
			},
		];
	}

	function structured(result: string): ToolResultContent["content"] {
		return [
			{ query: READ_PATH, result, success: true },
		] as unknown as ToolResultContent["content"];
	}

	/** The read payload as the provider request carries it. */
	function sentResult(result: Message[]): string {
		const block = (result[2].content as ToolResultContent[])[0];
		if (typeof block.content === "string") {
			return block.content;
		}
		return (block.content[0] as unknown as { result: string }).result;
	}

	function sendRead(
		builder: MessageBuilder,
		content: ToolResultContent["content"],
		name = "read_files",
	): string {
		return sentResult(
			builder.buildForApi(
				toolMessages(name, { files: [{ path: READ_PATH }] }, content),
			),
		);
	}

	it.each([
		[
			"structured read_files output",
			"read_files",
			structured(TOOL_CAPPED_READ),
		],
		["string output of the read tool", "read", TOOL_CAPPED_READ],
	])("sends %s that the tool already capped without cutting it again", (_label, name, content) => {
		expect(sendRead(new MessageBuilder(), content, name)).toBe(
			TOOL_CAPPED_READ,
		);
	});

	it("still cuts a read result that exceeds the file-content cap", () => {
		const sent = sendRead(new MessageBuilder(), structured(OVERSIZED_READ));

		expect(sent.length).toBeLessThanOrEqual(DEFAULT_MAX_FILE_CONTENT_CHARS);
		expect(sent).toContain(TRUNCATION_MARKER);
		expect(sent).not.toContain(MIDDLE_SENTINEL);
	});

	it("keeps the tool-result cap for tools that do not bound their own output", () => {
		const sent = sentResult(
			new MessageBuilder().buildForApi(
				toolMessages(
					"run_commands",
					{ commands: ["cat big.log"] },
					structured(TOOL_CAPPED_READ),
				),
			),
		);

		expect(sent.length).toBeLessThanOrEqual(DEFAULT_MAX_TOOL_RESULT_CHARS);
		expect(sent).toContain(TRUNCATION_MARKER);
	});

	it.each([
		["the maxToolResultChars option", { maxToolResultChars: EXPLICIT_CAP }],
		[
			"the environment override",
			getMessageBuilderOptionsFromEnv({
				CLINE_MESSAGE_BUILDER_MAX_TOOL_RESULT_CHARS: String(EXPLICIT_CAP),
			}),
		],
	])("lets a tool-result cap set through %s bound reads too", (_label, options) => {
		const sent = sendRead(
			new MessageBuilder(options),
			structured(TOOL_CAPPED_READ),
		);

		expect(sent.length).toBeLessThanOrEqual(EXPLICIT_CAP);
		expect(sent).toContain(TRUNCATION_MARKER);
	});

	it("keeps the file-content cap for reads when the environment sets no override", () => {
		const sent = sendRead(
			new MessageBuilder(getMessageBuilderOptionsFromEnv({})),
			structured(TOOL_CAPPED_READ),
		);

		expect(sent).toBe(TOOL_CAPPED_READ);
	});
});
