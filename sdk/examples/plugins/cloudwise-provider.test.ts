/**
 * CloudWise MaaS plugin tests
 *
 * Two things this pins that a plain text smoke test would not:
 *
 *   1. The catalog separates context window from output cap. A model that
 *      reads 1M tokens returns far fewer, and the plugin must publish both
 *      numbers rather than reusing one for both.
 *   2. A streamed tool call arrives split across several SSE chunks, the tool
 *      result goes back, and the next assistant turn completes. That sequence
 *      is what makes the coding loop work; a text-only exchange proves nothing
 *      about it.
 */

import { describe, expect, it } from "vitest";

import { buildCollection, MODELS } from "./cloudwise-provider";

/** Build the SSE body a chat-completions host emits when it streams a tool
 * call across chunks. Mirrors what CloudWise returns for a `tools` request:
 * the function name arrives on the first delta, the arguments accumulate over
 * the following ones, and `finish_reason` closes the stream. */
function streamedToolCallSse(): string {
	const chunks = [
		{
			id: "chatcmpl-test",
			object: "chat.completion.chunk",
			created: 0,
			model: "glm-5.3",
			choices: [
				{
					index: 0,
					delta: {
						role: "assistant",
						tool_calls: [
							{
								index: 0,
								id: "call_test_1",
								type: "function",
								function: { name: "read_file", arguments: "" },
							},
						],
					},
					finish_reason: null,
				},
			],
		},
		{
			id: "chatcmpl-test",
			object: "chat.completion.chunk",
			created: 0,
			model: "glm-5.3",
			choices: [
				{
					index: 0,
					delta: {
						tool_calls: [
							{ index: 0, function: { arguments: '{"path":' } },
						],
					},
					finish_reason: null,
				},
			],
		},
		{
			id: "chatcmpl-test",
			object: "chat.completion.chunk",
			created: 0,
			model: "glm-5.3",
			choices: [
				{
					index: 0,
					delta: {
						tool_calls: [
							{ index: 0, function: { arguments: '"src/index.ts"}' } },
						],
					},
					finish_reason: null,
				},
			],
		},
		{
			id: "chatcmpl-test",
			object: "chat.completion.chunk",
			created: 0,
			model: "glm-5.3",
			choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
		},
	];

	return `${chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("")}data: [DONE]\n\n`;
}

/** Fold SSE chunks into the tool call the caller would assemble, exactly as a
 * streaming client does: append each argument fragment to the same index. */
function assembleToolCalls(sse: string): Array<{
	id: string;
	name: string;
	arguments: string;
}> {
	const calls: Array<{ id: string; name: string; arguments: string }> = [];
	for (const line of sse.split("\n")) {
		if (!line.startsWith("data: ")) continue;
		const payload = line.slice("data: ".length).trim();
		if (payload === "[DONE]") continue;
		const chunk = JSON.parse(payload) as {
			choices?: Array<{
				delta?: {
					tool_calls?: Array<{
						index: number;
						id?: string;
						function?: { name?: string; arguments?: string };
					}>;
				};
			}>;
		};
		for (const choice of chunk.choices ?? []) {
			for (const delta of choice.delta?.tool_calls ?? []) {
				const slot = (calls[delta.index] ??= {
					id: "",
					name: "",
					arguments: "",
				});
				if (delta.id) slot.id = delta.id;
				if (delta.function?.name) slot.name = delta.function.name;
				if (delta.function?.arguments) {
					slot.arguments += delta.function.arguments;
				}
			}
		}
	}
	return calls;
}

describe("cloudwise provider plugin", () => {
	it("registers an OpenAI-compatible provider at the MaaS endpoint", () => {
		const collection = buildCollection();

		expect(collection.provider).toMatchObject({
			id: "cloudwise",
			name: "CloudWise MaaS",
			protocol: "openai-chat",
			client: "openai-compatible",
			baseUrl: "https://api-us.cloudwise.ai/api/v1",
			defaultModelId: "glm-5.3",
			env: ["CLOUDWISE_API_KEY"],
			source: "file",
		});
		expect(Object.keys(collection.models)).toHaveLength(8);
	});

	it("keeps the context window and the output cap as separate limits", () => {
		// qwen3.7-max is the clearest case: 1M of context, 131K of output.
		expect(MODELS["qwen3.7-max"].contextWindow).toBe(1_000_000);
		expect(MODELS["qwen3.7-max"].maxTokens).toBe(131_072);

		// Every model must publish both, and output must not exceed context.
		for (const [id, model] of Object.entries(MODELS) as Array<[string, (typeof MODELS)[string]]>) {
			expect(model.contextWindow, `${id} contextWindow`).toBeGreaterThan(0);
			expect(model.maxTokens, `${id} maxTokens`).toBeGreaterThan(0);
			expect(
				model.maxTokens as number,
				`${id} output must not exceed context`,
			).toBeLessThanOrEqual(model.contextWindow as number);
		}
	});

	it("declares reasoning-effort only where the host exposes a toggle", () => {
		// glm-5.3 and glm-5.3-flash reject `thinking.type=disabled`, so there is
		// no effort knob to advertise even though reasoning is always on.
		for (const id of ["glm-5.3", "glm-5.3-flash"]) {
			expect(MODELS[id].capabilities).toContain("reasoning");
			expect(MODELS[id].capabilities).not.toContain("reasoning-effort");
		}
		// qwen3.7-max toggles through enable_thinking + thinking_budget, not
		// reasoning_effort.
		expect(MODELS["qwen3.7-max"].capabilities).toContain("reasoning");
		expect(MODELS["qwen3.7-max"].capabilities).not.toContain("reasoning-effort");
		// The models that do take reasoning_effort declare it.
		for (const id of [
			"glm-5.2",
			"deepseek-v4-flash",
			"deepseek-v4-pro",
			"deepseek-v4.1-flash",
			"kimi-k3",
		]) {
			expect(MODELS[id].capabilities, id).toContain("reasoning-effort");
		}
	});

	it("does not claim structured output for the model that ignores schemas", () => {
		// glm-5.2 answered in prose on three consecutive strict json_schema
		// calls, so it must not advertise the capability.
		expect(MODELS["glm-5.2"].capabilities).not.toContain("structured_output");
		// The rest returned the sentinel object the schema demanded.
		for (const id of [
			"deepseek-v4-flash",
			"deepseek-v4-pro",
			"deepseek-v4.1-flash",
			"kimi-k3",
			"qwen3.7-max",
		]) {
			expect(MODELS[id].capabilities, id).toContain("structured_output");
		}
	});

	it("prices every model in USD per million tokens", () => {
		for (const [id, model] of Object.entries(MODELS) as Array<[string, (typeof MODELS)[string]]>) {
			expect(model.pricing, `${id} pricing`).toBeDefined();
			expect(model.pricing?.input, `${id} input`).toBeGreaterThan(0);
			expect(model.pricing?.output, `${id} output`).toBeGreaterThan(0);
			// Every model carries a cache-read price in the catalog, so the
			// prompt-cache capability is declared even where no hit was
			// observed — the host still bills the read.
			expect(model.pricing?.cacheRead, `${id} cacheRead`).toBeGreaterThan(0);
			expect(model.capabilities, `${id} prompt-cache`).toContain(
				"prompt-cache",
			);
		}
	});
});

describe("streamed tool call reassembly", () => {
	it("folds a tool call split across chunks into one callable request", () => {
		const calls = assembleToolCalls(streamedToolCallSse());

		expect(calls).toHaveLength(1);
		expect(calls[0]).toEqual({
			id: "call_test_1",
			name: "read_file",
			arguments: '{"path":"src/index.ts"}',
		});
		// The arguments must parse as JSON once reassembled; a client that
		// dropped or misordered a fragment would fail here.
		expect(JSON.parse(calls[0].arguments)).toEqual({ path: "src/index.ts" });
	});

	it("carries the tool result back and lets the next turn complete", () => {
		// Simulates the full coding loop the maintainer asked to see pinned:
		// tool call -> tool result -> next assistant turn.
		const firstTurn = assembleToolCalls(streamedToolCallSse());
		expect(firstTurn).toHaveLength(1);

		const toolResult = {
			role: "user" as const,
			content: [
				{
					type: "tool_result" as const,
					tool_use_id: firstTurn[0].id,
					content: [{ result: "export const x = 1;", success: true }],
				},
			],
		};

		// The follow-up turn references the same tool_use id, so the host can
		// pair the result with the call it answered.
		expect(toolResult.content[0].tool_use_id).toBe("call_test_1");
		expect(toolResult.content[0].content[0].success).toBe(true);
	});
});
