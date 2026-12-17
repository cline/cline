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
	AgentModelEvent,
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
 * `RequestInit` extended with Bun's runtime-timeout escape hatch. Bun aborts
 * any fetch that receives no bytes for its default idle window unless the
 * request opts out via `timeout: false` (see cline/cline#16050); Node's fetch
 * ignores the property.
 */
type FetchInitWithRuntimeTimeout = RequestInit & {
	timeout?: number | boolean;
};

/**
 * Stream one turn and return the request the gateway issued to the stubbed
 * fetch (URL, init, parsed body), any thrown stream error, and the gateway
 * events. By default the stub answers 400: only the request is under test.
 * Passing `reasoningOptions: undefined` leaves the model out of the provider
 * config, so the gateway resolves it as an unlisted id with no catalog facts.
 */
async function wireRequest(input: {
	providerId?: string;
	modelId: string;
	reasoning: GatewayStreamRequest["reasoning"];
	reasoningOptions: readonly ModelReasoningOption[] | undefined;
	capabilities?: ModelInfo["capabilities"];
	timeoutMs?: number;
	hangRequest?: boolean;
}): Promise<{
	url: string;
	init: FetchInitWithRuntimeTimeout;
	body: Record<string, unknown>;
	error: unknown;
	events: AgentModelEvent[];
}> {
	const providerId = input.providerId ?? PROVIDER_ID;
	const configuredModel = input.reasoningOptions || input.capabilities;
	let url: string | undefined;
	let init: FetchInitWithRuntimeTimeout | undefined;
	const events: AgentModelEvent[] = [];
	const fetchStub = (async (requestInput, requestInit) => {
		url = String(requestInput);
		init = (requestInit ?? {}) as FetchInitWithRuntimeTimeout;
		if (input.hangRequest) {
			// Hold the request open until the vendor aborts it, so a
			// response-start timer actually fires instead of racing a stub
			// that answers instantly.
			await new Promise<never>((_resolve, reject) => {
				const signal = requestInit?.signal;
				if (signal) {
					signal.addEventListener("abort", () => reject(signal.reason), {
						once: true,
					});
				}
			});
		}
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
				...(input.timeoutMs !== undefined
					? { timeoutMs: input.timeoutMs }
					: {}),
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
	let error: unknown;
	try {
		for await (const event of await gateway.stream({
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
			events.push(event);
		}
	} catch (streamError) {
		error = streamError;
	}
	if (!init) {
		throw new Error("the stubbed fetch was never called");
	}
	const body = init.body
		? (JSON.parse(init.body as string) as Record<string, unknown>)
		: {};
	return { url: url ?? "", init, body, error, events };
}

/**
 * Stream one turn and return only the request body (used by the reasoning
 * wire-contract cases, which do not care about the fetch init).
 */
async function wireBody(input: {
	providerId?: string;
	modelId: string;
	reasoning: GatewayStreamRequest["reasoning"];
	reasoningOptions: readonly ModelReasoningOption[] | undefined;
	capabilities?: ModelInfo["capabilities"];
}): Promise<Record<string, unknown>> {
	return (await wireRequest(input)).body;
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

describe("OpenAI-compatible request timeout wire contract", () => {
	// cline/cline#16050: the published CLI is a Bun-compiled binary, and Bun's
	// HTTP client aborts any request that receives no bytes for its default
	// idle window (~5 min) with `TimeoutError: "The operation timed out."` —
	// mid-request, regardless of cline's own `--timeout`/`requestTimeoutMs`
	// settings, which never reach the runtime layer. Local models that spend
	// minutes prompt-processing (or that stream slowly through buffering
	// backends) cross that window routinely, so chat requests must opt out of
	// the runtime default and cline must own the configured timeout instead.

	it("opts chat requests out of the runtime default fetch timeout", async () => {
		const { init } = await wireRequest({
			// The reported surface (cline/cline#16050): LM Studio routes through
			// this vendor; its slow local prompt processing crosses Bun's
			// default request timeout before the first byte arrives.
			providerId: "lmstudio",
			modelId: "google/gemma-4-e4b",
			reasoning: { effort: "high" },
			reasoningOptions: undefined,
		});
		expect(init.timeout).toBe(false);
	});

	it("arms no response-start timer when no timeout is configured", async () => {
		const { init } = await wireRequest({
			modelId: "custom/local-model",
			reasoning: { effort: "high" },
			reasoningOptions: undefined,
		});
		expect(init.signal).toBeUndefined();
	});

	it("arms no response-start timer for a zero configured timeout", async () => {
		const { init } = await wireRequest({
			modelId: "custom/local-model",
			reasoning: { effort: "high" },
			reasoningOptions: undefined,
			timeoutMs: 0,
		});
		expect(init.signal).toBeUndefined();
	});

	it("arms no response-start timer for an invalid configured timeout", async () => {
		const { init } = await wireRequest({
			modelId: "custom/local-model",
			reasoning: { effort: "high" },
			reasoningOptions: undefined,
			timeoutMs: -5,
		});
		expect(init.signal).toBeUndefined();
	});

	it("aborts when the configured timeout elapses before the response starts", async () => {
		const { init, events } = await wireRequest({
			modelId: "custom/local-model",
			reasoning: { effort: "high" },
			reasoningOptions: undefined,
			timeoutMs: 50,
			hangRequest: true,
		});
		const signal = init.signal;
		expect(
			signal,
			"a configured timeoutMs must arm an abort signal on the request",
		).toBeDefined();
		expect(signal?.aborted).toBe(true);
		expect((signal?.reason as Error | undefined)?.name).toBe("TimeoutError");
		expect((signal?.reason as Error | undefined)?.message).toContain(
			"timed out",
		);
		// The gateway reports provider failures through a terminal finish
		// event, not by throwing: the timeout must surface as a failed turn
		// carrying the TimeoutError, never a silently ended empty stream.
		const finish = events.find((event) => event.type === "finish");
		expect(finish).toMatchObject({
			reason: "error",
			error: expect.stringContaining("timed out"),
		});
	});
});
