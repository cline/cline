// Wire-contract tests for reasoning effort on OpenAI-compatible providers,
// exercised through the *real* `@ai-sdk/openai-compatible` adapter. That
// adapter writes the AI SDK's top-level `reasoning` value to the request as
// `reasoning_effort` unchanged, so whatever level the gateway picks is exactly
// what the endpoint receives. Each case streams one turn through the gateway
// with a stubbed fetch and asserts on the request body. Together they pin:
//
//   1. a level the model does not advertise is snapped to the nearest level
//      it does advertise, so endpoints with a short ladder (Kimi K3 accepts
//      only low, high and max) are not sent values they reject;
//   2. `max` reaches the wire, both for models that advertise it and as the
//      nearest advertised level for `xhigh`;
//   3. models the catalog does not describe get the requested level as-is;
//   4. disabling reasoning sends `none`, since default-on reasoning models
//      otherwise keep thinking, except to models known not to reason and
//      models whose catalog advertises no off option.
import type {
	GatewayStreamRequest,
	ModelInfo,
	ModelReasoningOption,
} from "@cline/shared";
import { describe, expect, it } from "vitest";
import { createGateway } from "../gateway";

const PROVIDER_ID = "nvidia";
const KIMI_K3_ID = "moonshotai/kimi-k3";
const KIMI_K3_EFFORTS: readonly ModelReasoningOption[] = [
	{ type: "effort", values: ["low", "high", "max"] },
];

/**
 * Stream one turn and return the request body that reached the stubbed fetch.
 * The stub answers 400: only the request is under test. Passing
 * `reasoningOptions: undefined` leaves the model out of the provider config,
 * so the gateway resolves it as an unlisted id with no catalog facts.
 */
async function wireBody(input: {
	providerId?: string;
	modelId: string;
	reasoning: GatewayStreamRequest["reasoning"];
	reasoningOptions: readonly ModelReasoningOption[] | undefined;
	capabilities?: ModelInfo["capabilities"];
}): Promise<Record<string, unknown>> {
	const providerId = input.providerId ?? PROVIDER_ID;
	const configuredModel = input.reasoningOptions || input.capabilities;
	let body: Record<string, unknown> | undefined;
	const fetchStub = (async (_input, init) => {
		body = JSON.parse((init?.body as string) ?? "{}");
		return new Response(JSON.stringify({ error: { message: "stub" } }), {
			status: 400,
			headers: { "content-type": "application/json" },
		});
	}) as typeof fetch;
	const gateway = createGateway({
		providerConfigs: [
			{
				providerId,
				apiKey: "test-key",
				fetch: fetchStub,
				// A config model overrides a builtin of the same id, so these
				// definitions decide what the gateway sees regardless of the catalog.
				...(configuredModel
					? {
							models: [
								{
									id: input.modelId,
									name: input.modelId,
									capabilities: input.capabilities ?? ["text", "reasoning"],
									...(input.reasoningOptions
										? { reasoningOptions: input.reasoningOptions }
										: {}),
								},
							],
						}
					: {}),
			},
		],
	});
	if (!configuredModel) {
		expect(
			gateway.listModels(providerId).map((model) => model.id),
		).not.toContain(input.modelId);
	}
	for await (const _event of await gateway.stream({
		providerId,
		modelId: input.modelId,
		reasoning: input.reasoning,
		maxTokens: 16,
		messages: [
			{
				id: "m1",
				role: "user",
				content: [{ type: "text", text: "hi" }],
				createdAt: 0,
			},
		],
	})) {
		// drain
	}
	if (!body) {
		throw new Error("the stubbed fetch was never called");
	}
	return body;
}

describe("OpenAI-compatible reasoning effort wire contract", () => {
	it.each([
		[{ effort: "minimal" }, "low"],
		[{ effort: "low" }, "low"],
		[{ effort: "medium" }, "high"],
		[{ effort: "high" }, "high"],
		[{ enabled: true }, "high"],
	] as const)("sends Kimi K3 an advertised level for %o", async (reasoning, expected) => {
		const body = await wireBody({
			modelId: KIMI_K3_ID,
			reasoning,
			reasoningOptions: KIMI_K3_EFFORTS,
		});
		expect(body.reasoning_effort).toBe(expected);
	});

	it.each([
		"xhigh",
		"max",
	] as const)("sends Kimi K3 max for %s", async (effort) => {
		const body = await wireBody({
			modelId: KIMI_K3_ID,
			reasoning: { effort },
			reasoningOptions: KIMI_K3_EFFORTS,
		});
		expect(body.reasoning_effort).toBe("max");
	});

	it.each([
		"medium",
		"xhigh",
		"max",
	] as const)("sends %s unchanged for a model the catalog does not list", async (effort) => {
		const body = await wireBody({
			modelId: "custom/kimi-k3-finetune",
			reasoning: { effort },
			reasoningOptions: undefined,
		});
		expect(body.reasoning_effort).toBe(effort);
	});
});

describe("OpenAI-compatible reasoning disable wire contract", () => {
	it("sends none for a model the catalog does not list", async () => {
		const body = await wireBody({
			modelId: "example/reasoning-model",
			reasoning: { enabled: false },
			reasoningOptions: undefined,
		});
		expect(body.reasoning_effort).toBe("none");
	});

	it("sends none for a model that advertises it", async () => {
		const body = await wireBody({
			modelId: "example/reasoning-model",
			reasoning: { enabled: false },
			reasoningOptions: [{ type: "effort", values: ["none", "low", "high"] }],
		});
		expect(body.reasoning_effort).toBe("none");
	});

	it("sends nothing to a model whose catalog has no off option", async () => {
		const body = await wireBody({
			modelId: KIMI_K3_ID,
			reasoning: { enabled: false },
			reasoningOptions: KIMI_K3_EFFORTS,
		});
		expect(body).not.toHaveProperty("reasoning_effort");
	});

	it("sends nothing to a model known not to reason", async () => {
		const body = await wireBody({
			modelId: "example/non-reasoning-model",
			reasoning: { enabled: false },
			reasoningOptions: undefined,
			capabilities: ["text"],
		});
		expect(body).not.toHaveProperty("reasoning_effort");
	});

	describe("OpenAI-compatible reasoning-off preference wire contract", () => {
		it("sends nothing about reasoning to a model the catalog does not list", async () => {
			const body = await wireBody({
				modelId: "gpt-6-astra",
				reasoning: { preferOff: true },
				reasoningOptions: undefined,
			});
			expect(body).not.toHaveProperty("reasoning_effort");
		});

		it("keeps the caller's level for a model the catalog does not list", async () => {
			const body = await wireBody({
				modelId: "gpt-6-astra",
				reasoning: { effort: "high", preferOff: true },
				reasoningOptions: undefined,
			});
			expect(body.reasoning_effort).toBe("high");
		});

		it("sends none to a model that advertises it", async () => {
			const body = await wireBody({
				modelId: "gpt-6-astra",
				reasoning: { effort: "high", preferOff: true },
				reasoningOptions: [{ type: "effort", values: ["none", "low", "high"] }],
			});
			expect(body.reasoning_effort).toBe("none");
		});

		it("sends nothing about reasoning to a model with no off option", async () => {
			const body = await wireBody({
				modelId: KIMI_K3_ID,
				reasoning: { preferOff: true },
				reasoningOptions: KIMI_K3_EFFORTS,
			});
			expect(body).not.toHaveProperty("reasoning_effort");
		});

		it("still sends an explicit disable to a model the catalog does not list", async () => {
			const body = await wireBody({
				modelId: "gpt-6-astra",
				reasoning: { enabled: false, preferOff: true },
				reasoningOptions: undefined,
			});
			expect(body.reasoning_effort).toBe("none");
		});
	});

	it("keeps the caller's level for a model with no off option", async () => {
		const body = await wireBody({
			modelId: KIMI_K3_ID,
			reasoning: { effort: "high", preferOff: true },
			reasoningOptions: KIMI_K3_EFFORTS,
		});
		expect(body.reasoning_effort).toBe("high");
	});
});

describe("Fluence OpenAI-compatible wire contract", () => {
	it("targets https://api.fluence.cloud/v1/chat/completions with streaming usage, reasoning effort, and cached token reporting", async () => {
		let requestedUrl = "";
		let requestBody: Record<string, unknown> | undefined;
		const sseBody = [
			`data: ${JSON.stringify({
				id: "chatcmpl-fluence-1",
				object: "chat.completion.chunk",
				model: "openai/gpt-5",
				choices: [
					{
						index: 0,
						delta: { role: "assistant", reasoning_content: "Thinking..." },
						finish_reason: null,
					},
				],
			})}\n\n`,
			`data: ${JSON.stringify({
				id: "chatcmpl-fluence-1",
				object: "chat.completion.chunk",
				model: "openai/gpt-5",
				choices: [
					{
						index: 0,
						delta: { content: "Done." },
						finish_reason: "stop",
					},
				],
			})}\n\n`,
			`data: ${JSON.stringify({
				id: "chatcmpl-fluence-1",
				object: "chat.completion.chunk",
				model: "openai/gpt-5",
				choices: [],
				usage: {
					prompt_tokens: 1000,
					completion_tokens: 50,
					total_tokens: 1050,
					prompt_tokens_details: {
						cached_tokens: 400,
					},
				},
			})}\n\n`,
			"data: [DONE]\n\n",
		].join("");

		const fetchStub = (async (input, init) => {
			requestedUrl = input instanceof Request ? input.url : input.toString();
			requestBody = JSON.parse((init?.body as string) ?? "{}");
			return new Response(sseBody, {
				status: 200,
				headers: { "content-type": "text/event-stream" },
			});
		}) as typeof fetch;

		const gateway = createGateway({
			providerConfigs: [
				{
					providerId: "fluence",
					apiKey: "fl-test-key",
					fetch: fetchStub,
					models: [
						{
							id: "openai/gpt-5",
							name: "OpenAI: GPT-5",
							capabilities: ["streaming", "tools", "reasoning", "prompt-cache"],
						},
					],
				},
			],
		});

		const events: Array<{ type: string; [key: string]: unknown }> = [];
		for await (const event of await gateway.stream({
			providerId: "fluence",
			modelId: "openai/gpt-5",
			reasoning: { effort: "high" },
			maxTokens: 128,
			messages: [
				{
					id: "m1",
					role: "user",
					content: [{ type: "text", text: "hi" }],
					createdAt: 0,
				},
			],
		})) {
			events.push(event as unknown as { type: string; [key: string]: unknown });
		}

		expect(requestedUrl).toBe("https://api.fluence.cloud/v1/chat/completions");
		expect(requestBody?.stream).toBe(true);
		expect(requestBody?.stream_options).toEqual({ include_usage: true });
		expect(requestBody?.reasoning_effort).toBe("high");
		expect(events).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					type: "reasoning-delta",
					text: "Thinking...",
				}),
				expect.objectContaining({ type: "text-delta", text: "Done." }),
				expect.objectContaining({
					type: "usage",
					usage: expect.objectContaining({
						inputTokens: 1000,
						outputTokens: 50,
						cacheReadTokens: 400,
					}),
				}),
			]),
		);
	});
});
