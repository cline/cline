import { describe, expect, it, vi } from "vitest";
import {
	getGeneratedModelsForProvider,
	getGeneratedProviderModels,
} from "./catalog.generated-access";
import { normalizeClineRecommendedProviderModels } from "./catalog-cline-recommended";
import {
	fetchLiveProviderModels,
	fetchModelsDevProviderModels,
	type ModelsDevPayload,
	normalizeModelsDevProviderModels,
	normalizeModelsDevProviderSpecs,
	resolveMaxInputTokens,
	withInterleavedReasoningOverlay,
} from "./catalog-live";

describe("models-dev-catalog", () => {
	it("normalizes the Step 5 context and cache capability on official routes only", () => {
		const model = {
			tool_call: true,
			limit: { context: 1_000_000, input: 1_000_000, output: 65_536 },
		};
		const models = { "step-5": model, "step-5-preview": model };
		const provider = { npm: "@ai-sdk/openai-compatible", models };
		const result = normalizeModelsDevProviderModels({
			"stepfun-ai-step-plan": provider,
			"other-gateway": provider,
		});

		const planModels = result["stepfun-ai-step-plan"];
		expect(planModels["step-5"]).toMatchObject({
			contextWindow: 1_048_576,
			maxInputTokens: 1_000_000,
			maxTokens: 65_536,
			capabilities: expect.arrayContaining(["prompt-cache"]),
		});
		expect(planModels["step-5-preview"].contextWindow).toBe(1_000_000);
		expect(result["other-gateway"]["step-5"].contextWindow).toBe(1_000_000);
		expect(result["other-gateway"]["step-5"].capabilities).not.toContain(
			"prompt-cache",
		);
	});

	it.each([
		"stepfun",
		"stepfun-ai",
		"stepfun-ai-step-plan",
		"stepfun-step-plan",
	])("bundles Step 5 for %s", (providerId) => {
		const models = getGeneratedModelsForProvider(providerId);
		expect(models["step-5"]).toMatchObject({
			contextWindow: 1_048_576,
			maxInputTokens: 1_000_000,
			maxTokens: 65_536,
			capabilities: expect.arrayContaining(["images", "prompt-cache"]),
			reasoningOptions: [
				{ type: "effort", values: ["low", "medium", "high", "xhigh", "max"] },
			],
		});
		expect(models["step-5-preview"]).toBeDefined();
	});

	it("bundles official Step 5 Global prices in USD per million tokens", () => {
		const models = getGeneratedModelsForProvider("stepfun-ai");
		expect(models["step-5"].pricing).toMatchObject({
			input: 1,
			cacheRead: 0.1,
			output: 2.7,
		});
	});

	it("preserves model adapters and narrowly fills missing Go Qwen declarations", () => {
		const models = {
			muse: { tool_call: true, provider: { npm: "@ai-sdk/openai" } },
			minimax: { tool_call: true, provider: { npm: "@ai-sdk/anthropic" } },
			google: { tool_call: true, provider: { npm: "@ai-sdk/google" } },
			qwen: { tool_call: true, family: "qwen3.7-plus" },
			explicitQwen: {
				tool_call: true,
				family: "qwen",
				provider: { npm: "@ai-sdk/openai-compatible" },
			},
			unknownQwen: {
				tool_call: true,
				family: "qwen",
				provider: { npm: "unknown-sdk" },
			},
			glm: { tool_call: true, family: "glm" },
		};
		const result = normalizeModelsDevProviderModels({
			"opencode-go": { npm: "@ai-sdk/openai-compatible", models },
			"other-gateway": { npm: "@ai-sdk/openai-compatible", models },
		});
		expect(result["opencode-go"].muse.metadata?.apiProtocol).toBe(
			"openai-responses",
		);
		expect(result["opencode-go"].minimax.metadata?.apiProtocol).toBe(
			"anthropic",
		);
		expect(result["opencode-go"].google.metadata?.apiProtocol).toBe("gemini");
		expect(result["opencode-go"].qwen.metadata?.apiProtocol).toBe("anthropic");
		expect(result["opencode-go"].explicitQwen.metadata?.apiProtocol).toBe(
			"openai-chat",
		);
		expect(result["opencode-go"].unknownQwen.metadata).toBeUndefined();
		expect(result["opencode-go"].glm.metadata).toBeUndefined();
		expect(result["other-gateway"].qwen.metadata).toBeUndefined();
	});

	it("keeps models.dev interleaved fields", () => {
		const result = normalizeModelsDevProviderModels({
			"opencode-go": {
				npm: "@ai-sdk/openai-compatible",
				models: {
					deepseek: {
						tool_call: true,
						interleaved: { field: "reasoning_content" },
					},
					anthropicStyle: { tool_call: true, interleaved: true },
				},
			},
		});
		expect(
			result["opencode-go"].deepseek.metadata?.interleavedReasoningField,
		).toBe("reasoning_content");
		expect(
			result["opencode-go"].anthropicStyle.metadata?.interleavedReasoningField,
		).toBeUndefined();
	});

	it("overlays Cline routing facts and lets upstream data win", () => {
		const beam = { id: "reflection/beam-free" };
		expect(
			withInterleavedReasoningOverlay("cline", beam.id, beam).metadata
				?.interleavedReasoningField,
		).toBe("reasoning_content");
		expect(
			withInterleavedReasoningOverlay("cline", beam.id, {
				...beam,
				metadata: { interleavedReasoningField: "reasoning_details" },
			}).metadata?.interleavedReasoningField,
		).toBe("reasoning_details");
		expect(
			withInterleavedReasoningOverlay("vercel-ai-gateway", beam.id, beam),
		).toBe(beam);
	});

	it("bundles zero prices for every Cline Pass model without a live refresh", () => {
		const models = Object.values(getGeneratedModelsForProvider("cline-pass"));
		expect(models.length).toBeGreaterThan(0);
		for (const model of models) {
			expect(model.pricing, model.id).toEqual({
				input: 0,
				output: 0,
				cacheRead: 0,
				cacheWrite: 0,
			});
		}
	});

	it("normalizes current built-ins and providers using supported AI SDK packages", () => {
		const payload: ModelsDevPayload = {
			openai: {
				id: "openai",
				name: "OpenAI",
				npm: "@ai-sdk/openai",
				env: ["OPENAI_API_KEY"],
				doc: "https://platform.openai.com/docs/models",
				models: {
					"gpt-test": {
						tool_call: true,
						reasoning: true,
						reasoning_options: [{ type: "effort", values: ["medium", "high"] }],
						cost: { cache_read: 1 },
						modalities: {
							input: ["text", "audio"],
							output: ["text"],
						},
					},
				},
			},
			poolside: {
				id: "poolside",
				name: "Poolside",
				npm: "@ai-sdk/openai-compatible",
				api: "https://inference.poolside.ai/v1/",
				env: ["POOLSIDE_API_KEY"],
				doc: "https://platform.poolside.ai",
				models: {
					"poolside/laguna-m.1": {
						tool_call: true,
						reasoning: true,
					},
				},
			},
			"extra-router": {
				id: "extra-router",
				name: "Extra Router",
				npm: "@ai-sdk/openai-compatible",
				api: "https://extra.example/v1",
				env: ["EXTRA_ROUTER_API_KEY"],
				doc: "https://extra.example/docs",
				models: {
					"extra-model": {
						tool_call: true,
					},
				},
			},
			"extra-anthropic": {
				id: "extra-anthropic",
				name: "Extra Anthropic",
				npm: "@ai-sdk/anthropic",
				models: {
					"claude-extra": {
						tool_call: true,
					},
				},
			},
			cohere: {
				id: "cohere",
				name: "Cohere",
				npm: "@ai-sdk/cohere",
				env: ["COHERE_API_KEY"],
				models: {
					command: {
						tool_call: true,
					},
				},
			},
		};

		const providerModels = normalizeModelsDevProviderModels(payload);
		const providerSpecs = normalizeModelsDevProviderSpecs(
			payload,
			providerModels,
		);

		expect(providerSpecs["openai-native"]).toMatchObject({
			id: "openai-native",
			name: "OpenAI",
			family: "openai",
			modelsProviderId: "openai-native",
			defaultModelId: "gpt-test",
			apiKeyEnv: ["OPENAI_API_KEY"],
			docsUrl: "https://platform.openai.com/docs/models",
			capabilities: ["tools", "reasoning", "prompt-cache"],
		});
		expect(providerModels["openai-native"]["gpt-test"].modalities).toEqual({
			input: ["text", "audio"],
			output: ["text"],
		});
		expect(providerSpecs.poolside).toMatchObject({
			id: "poolside",
			family: "openai-compatible",
			modelsProviderId: "poolside",
			defaultModelId: "poolside/laguna-m.1",
			defaults: { baseUrl: "https://inference.poolside.ai/v1" },
		});
		expect(providerSpecs["extra-router"]).toMatchObject({
			id: "extra-router",
			family: "openai-compatible",
			modelsProviderId: "extra-router",
			defaultModelId: "extra-model",
		});
		expect(providerSpecs["extra-anthropic"]).toMatchObject({
			id: "extra-anthropic",
			family: "anthropic",
			modelsProviderId: "extra-anthropic",
			defaultModelId: "claude-extra",
		});
		expect(providerSpecs.cohere).toBeUndefined();
		expect(providerModels.cohere).toBeUndefined();
		expect(
			providerModels["openai-native"]?.["gpt-test"]?.reasoningOptions,
		).toEqual([{ type: "effort", values: ["medium", "high"] }]);
	});

	it("keeps dedicated image models without tool calling", () => {
		const providerModels = normalizeModelsDevProviderModels({
			openai: {
				id: "openai",
				name: "OpenAI",
				npm: "@ai-sdk/openai",
				models: {
					"chat-model": {
						tool_call: true,
						modalities: { input: ["text"], output: ["text"] },
					},
					"image-model": {
						tool_call: false,
						modalities: { input: ["text"], output: ["image"] },
					},
					"gpt-image-with-text-output": {
						tool_call: false,
						family: "gpt-image",
						modalities: {
							input: ["text", "image"],
							output: ["text", "image"],
						},
					},
					"embedding-model": {
						tool_call: false,
						modalities: { input: ["text"], output: ["text"] },
					},
				},
			},
		});

		expect(providerModels["openai-native"]).toMatchObject({
			"chat-model": expect.any(Object),
			"image-model": {
				modalities: { input: ["text"], output: ["image"] },
			},
			"gpt-image-with-text-output": {
				family: "gpt-image",
				modalities: { input: ["text", "image"], output: ["image"] },
			},
		});
		expect(providerModels["openai-native"]).not.toHaveProperty(
			"embedding-model",
		);
	});

	it("only admits media models for providers with an explicit operation transport", () => {
		const providerModels = normalizeModelsDevProviderModels({
			"extra-router": {
				id: "extra-router",
				name: "Extra Router",
				npm: "@ai-sdk/openai-compatible",
				models: {
					"compatible-image": {
						tool_call: false,
						modalities: { input: ["text"], output: ["image"] },
					},
					"mixed-model": {
						tool_call: false,
						modalities: {
							input: ["text"],
							output: ["text", "image"],
						},
					},
					"chat-model": {
						tool_call: true,
						modalities: { input: ["text"], output: ["text"] },
					},
				},
			},
			xai: {
				id: "xai",
				name: "xAI",
				npm: "@ai-sdk/openai-compatible",
				models: {
					"supported-image": {
						tool_call: false,
						modalities: {
							input: ["text", "image", "pdf"],
							output: ["image", "pdf"],
						},
					},
				},
			},
			"extra-anthropic": {
				id: "extra-anthropic",
				name: "Extra Anthropic",
				npm: "@ai-sdk/anthropic",
				models: {
					"unsupported-image": {
						// Tool metadata must not make an image-only model usable via
						// a language-model-only provider factory.
						tool_call: true,
						modalities: { input: ["text"], output: ["image"] },
					},
					"mixed-model": {
						tool_call: false,
						modalities: {
							input: ["text"],
							output: ["text", "image"],
						},
					},
					"chat-model": { tool_call: true },
				},
			},
			"extra-mistral": {
				id: "extra-mistral",
				name: "Extra Mistral",
				npm: "@ai-sdk/mistral",
				models: {
					"unsupported-image": {
						tool_call: false,
						modalities: { input: ["text"], output: ["image"] },
					},
					"chat-model": { tool_call: true },
				},
			},
			google: {
				id: "google",
				name: "Google",
				npm: "@ai-sdk/google",
				models: {
					"supported-image": {
						tool_call: false,
						modalities: { input: ["text"], output: ["image"] },
					},
				},
			},
			poe: {
				id: "poe",
				name: "Poe",
				npm: "@ai-sdk/openai-compatible",
				models: {
					"unsupported-image": {
						tool_call: false,
						modalities: { input: ["text"], output: ["image"] },
					},
					"chat-model": { tool_call: true },
				},
			},
		});

		expect(providerModels["extra-router"]).not.toHaveProperty(
			"compatible-image",
		);
		expect(providerModels["extra-router"]).not.toHaveProperty("mixed-model");
		expect(providerModels["extra-router"]).toHaveProperty("chat-model");
		expect(providerModels.xai?.["supported-image"]?.modalities).toEqual({
			input: ["text", "image"],
			output: ["image"],
		});
		expect(providerModels["extra-anthropic"]).not.toHaveProperty(
			"unsupported-image",
		);
		expect(providerModels["extra-anthropic"]).not.toHaveProperty("mixed-model");
		expect(providerModels["extra-mistral"]).not.toHaveProperty(
			"unsupported-image",
		);
		expect(providerModels.gemini).toHaveProperty("supported-image");
		expect(providerModels.poe).toHaveProperty("chat-model");
		expect(providerModels.poe).not.toHaveProperty("unsupported-image");
	});

	it("prefers a text-output model over a newer dedicated image default", () => {
		const payload: ModelsDevPayload = {
			openai: {
				id: "openai",
				name: "OpenAI",
				npm: "@ai-sdk/openai",
				models: {
					"chat-model": {
						tool_call: true,
						release_date: "2026-01-01",
						modalities: { input: ["text"], output: ["text"] },
					},
					"new-image-model": {
						tool_call: false,
						release_date: "2026-02-01",
						modalities: { input: ["text"], output: ["image"] },
					},
				},
			},
		};
		const providerModels = normalizeModelsDevProviderModels(payload);

		expect(Object.keys(providerModels["openai-native"] ?? {})[0]).toBe(
			"new-image-model",
		);
		expect(
			normalizeModelsDevProviderSpecs(payload, providerModels)["openai-native"]
				?.defaultModelId,
		).toBe("chat-model");
	});

	it("classifies transcription models with explicit batch and streaming modes", () => {
		const providerModels = normalizeModelsDevProviderModels({
			groq: {
				id: "groq",
				name: "Groq",
				models: {
					"chat-model": {
						tool_call: true,
						modalities: { input: ["text"], output: ["text"] },
					},
					"whisper-large-v3": {
						tool_call: false,
						modalities: { input: ["audio"], output: ["text"] },
					},
					"gpt-realtime-whisper": {
						name: "GPT Realtime Whisper",
						tool_call: false,
						modalities: { input: ["audio"], output: ["text"] },
					},
					"speech-model": {
						tool_call: false,
						modalities: { input: ["text"], output: ["audio"] },
					},
				},
			},
			vercel: {
				id: "vercel",
				name: "Vercel AI Gateway",
				models: {
					"openai/whisper-1": {
						tool_call: false,
						modalities: { input: ["audio"], output: ["text"] },
					},
					"openai/gpt-realtime-whisper": {
						tool_call: false,
						modalities: { input: ["audio"], output: ["text"] },
					},
				},
			},
		});

		expect(providerModels.groq?.["whisper-large-v3"]).toMatchObject({
			operation: "transcription",
			operationModes: ["batch"],
			modalities: { input: ["audio"], output: ["text"] },
		});
		expect(providerModels.groq).not.toHaveProperty("gpt-realtime-whisper");
		expect(providerModels.groq).not.toHaveProperty("speech-model");
		expect(providerModels["vercel-ai-gateway"]).toMatchObject({
			"openai/whisper-1": {
				operation: "transcription",
				operationModes: ["batch"],
			},
			"openai/gpt-realtime-whisper": {
				operation: "transcription",
				operationModes: ["streaming"],
			},
		});
	});

	it("excludes multimodal realtime sessions from executable catalog models", () => {
		const models = normalizeModelsDevProviderModels({
			vercel: {
				id: "vercel",
				name: "Vercel",
				models: {
					"openai/gpt-realtime-2.1": {
						tool_call: true,
						modalities: { input: ["audio", "text", "image"], output: ["text"] },
					},
					"openai/gpt-realtime-whisper": {
						tool_call: false,
						modalities: { input: ["audio"], output: ["text"] },
					},
				},
			},
		});
		expect(models["vercel-ai-gateway"]).not.toHaveProperty(
			"openai/gpt-realtime-2.1",
		);
		expect(
			models["vercel-ai-gateway"]?.["openai/gpt-realtime-whisper"]?.operation,
		).toBe("transcription");
	});

	it("admits transcription only through an explicit provider operation", () => {
		const providerModels = normalizeModelsDevProviderModels({
			groq: {
				id: "groq",
				name: "Groq",
				models: {
					"whisper-large-v3": {
						tool_call: false,
						modalities: { input: ["audio"], output: ["text"] },
					},
				},
			},
			greenpt: {
				id: "greenpt",
				name: "GreenPT",
				npm: "@ai-sdk/openai-compatible",
				models: {
					"chat-model": {
						tool_call: true,
						modalities: { input: ["text"], output: ["text"] },
					},
					"green-s": {
						tool_call: false,
						modalities: { input: ["audio"], output: ["text"] },
					},
				},
			},
		});

		expect(providerModels.groq).toHaveProperty("whisper-large-v3");
		expect(providerModels.greenpt).toHaveProperty("chat-model");
		expect(providerModels.greenpt).not.toHaveProperty("green-s");
	});

	it("normalizes Cline recommended clinePass models as a generated provider source", () => {
		const result = normalizeClineRecommendedProviderModels(
			{
				clinePass: [
					{
						id: "base-model",
						name: "ClinePass Base Model",
						description: "Included in ClinePass",
					},
					{
						id: "custom-model",
						name: "Custom Model",
					},
				],
			},
			{
				openrouter: {
					"base-model": {
						id: "base-model",
						name: "OpenRouter Base Model",
						description: "OpenRouter description",
						contextWindow: 200_000,
						maxInputTokens: 180_000,
						maxTokens: 16_384,
						capabilities: ["tools", "reasoning", "images"],
						reasoningOptions: [
							{ type: "effort", values: ["low", "medium", "high"] },
						],
						pricing: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
						releaseDate: "2026-01-01",
						family: "base-family",
					},
				},
			},
		);

		expect(result["cline-pass"]).toEqual({
			"base-model": {
				id: "base-model",
				name: "OpenRouter Base Model",
				description: "Included in ClinePass",
				contextWindow: 200_000,
				maxInputTokens: 180_000,
				maxTokens: 16_384,
				capabilities: ["tools", "reasoning", "images"],
				reasoningOptions: [
					{ type: "effort", values: ["low", "medium", "high"] },
				],
				pricing: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				releaseDate: "2026-01-01",
				family: "base-family",
			},
			"custom-model": {
				id: "custom-model",
				name: "Custom Model",
				description: undefined,
				contextWindow: 128_000,
				maxInputTokens: 128_000,
				maxTokens: 8_192,
				capabilities: ["tools", "reasoning", "temperature"],
				pricing: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			},
		});
	});

	it("matches Cline recommended clinePass models against OpenRouter model slugs", () => {
		const result = normalizeClineRecommendedProviderModels(
			{
				clinePass: [
					{
						id: "cline-pass/glm-5.2",
					},
				],
			},
			{
				openrouter: {
					"z-ai/glm-5.2": {
						id: "z-ai/glm-5.2",
						name: "GLM 5.2",
						contextWindow: 256_000,
						maxInputTokens: 200_000,
						maxTokens: 32_000,
						capabilities: ["tools", "reasoning", "temperature"],
						pricing: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
					},
				},
			},
		);

		expect(result["cline-pass"]?.["cline-pass/glm-5.2"]).toMatchObject({
			id: "cline-pass/glm-5.2",
			name: "GLM 5.2",
			contextWindow: 256_000,
			maxInputTokens: 200_000,
			maxTokens: 32_000,
			pricing: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		});
	});

	it("returns no ClinePass models when clinePass is empty or missing", () => {
		expect(normalizeClineRecommendedProviderModels({}, {})).toEqual({});
		expect(
			normalizeClineRecommendedProviderModels({ clinePass: [] }, {}),
		).toEqual({});
	});

	it("falls back to Vercel only for Cline recommended models OpenRouter doesn't list", () => {
		const result = normalizeClineRecommendedProviderModels(
			{
				clinePass: [
					{ id: "cline-pass/vercel-only" },
					{ id: "cline-pass/glm-5.2" },
				],
				free: [{ id: "cline-free/vercel-only" }, { id: "cline-free/glm-5.2" }],
			},
			{
				openrouter: {
					"z-ai/glm-5.2": {
						id: "z-ai/glm-5.2",
						name: "GLM 5.2",
						contextWindow: 200_000,
					},
				},
				"vercel-ai-gateway": {
					"acme/vercel-only": {
						id: "acme/vercel-only",
						name: "Acme Vercel Only",
						contextWindow: 1_000_000,
						maxTokens: 64_000,
						capabilities: ["images", "tools", "reasoning"],
					},
					// Same exact id as OpenRouter, then a second alias visited later.
					"z-ai/glm-5.2": {
						id: "z-ai/glm-5.2",
						name: "GLM 5.2 (Vercel)",
						contextWindow: 100_000,
					},
					"zai/glm-5.2": {
						id: "zai/glm-5.2",
						name: "GLM 5.2 (Vercel alias)",
						contextWindow: 100_000,
					},
				},
			},
		);

		for (const id of ["cline-free/vercel-only", "cline-pass/vercel-only"]) {
			expect(result["cline-pass"]?.[id]).toMatchObject({
				contextWindow: 1_000_000,
				maxTokens: 64_000,
				capabilities: ["images", "tools", "reasoning"],
				pricing: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			});
		}
		expect(result.cline?.["cline-free/vercel-only"]).toMatchObject({
			name: "Acme Vercel Only (free)",
			contextWindow: 1_000_000,
		});
		// Any OpenRouter match wins over every Vercel alias
		for (const id of ["cline-free/glm-5.2", "cline-pass/glm-5.2"]) {
			expect(result["cline-pass"]?.[id]).toMatchObject({
				contextWindow: 200_000,
			});
		}
		expect(result.cline?.["cline-free/glm-5.2"]).toMatchObject({
			name: "GLM 5.2 (free)",
			contextWindow: 200_000,
		});
	});

	it("includes Cline free models alongside ClinePass models", () => {
		const result = normalizeClineRecommendedProviderModels(
			{
				clinePass: [{ id: "cline-pass/glm-5.1", name: "glm-5.1" }],
				free: [{ id: "cline-free/kat-coder-pro", name: "kat-coder-pro" }],
			},
			{
				openrouter: {
					"kwaipilot/kat-coder-pro": {
						id: "kwaipilot/kat-coder-pro",
						name: "KAT Coder Pro",
						contextWindow: 256_000,
						maxInputTokens: 200_000,
						maxTokens: 32_000,
						capabilities: ["tools", "temperature"],
						pricing: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0 },
					},
				},
			},
		);

		const models = result["cline-pass"] ?? {};
		// ClinePass models stay first so the provider default remains a pass model
		expect(Object.keys(models)).toEqual([
			"cline-pass/glm-5.1",
			"cline-free/kat-coder-pro",
		]);
		expect(models["cline-free/kat-coder-pro"]).toMatchObject({
			id: "cline-free/kat-coder-pro",
			name: "KAT Coder Pro (free)",
			contextWindow: 256_000,
			maxInputTokens: 200_000,
			// free models are billed at $0 regardless of catalog pricing
			pricing: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		});
		expect(result.cline?.["cline-free/kat-coder-pro"]).toMatchObject({
			id: "cline-free/kat-coder-pro",
			name: "KAT Coder Pro (free)",
			pricing: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		});
		expect(models["cline-free/kat-coder-pro"]).not.toBe(
			result.cline?.["cline-free/kat-coder-pro"],
		);
	});

	it("includes Cline Cloud models only when explicitly requested", () => {
		const payload = {
			clinePass: [{ id: "cline-pass/glm-5.2", name: "glm-5.2" }],
			clineCloud: [
				{
					id: "cline-cloud/claude-sonnet-4.6",
					name: "Claude Sonnet 4.6",
				},
			],
		};
		expect(
			normalizeClineRecommendedProviderModels(payload, {}).cline ?? {},
		).not.toHaveProperty("cline-cloud/claude-sonnet-4.6");

		const result = normalizeClineRecommendedProviderModels(
			payload,
			{},
			{
				includeClineCloudModels: true,
			},
		);

		expect(result.cline?.["cline-cloud/claude-sonnet-4.6"]).toMatchObject({
			id: "cline-cloud/claude-sonnet-4.6",
			name: "Claude Sonnet 4.6",
			pricing: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		});
		expect(result["cline-pass"]).not.toHaveProperty(
			"cline-cloud/claude-sonnet-4.6",
		);
	});

	it.each([
		"cline-free/deepseek-v4-flash",
		"deepseek/deepseek-v4-flash",
	])("labels a free model with ID %s when its name matches a ClinePass model", (freeId) => {
		const result = normalizeClineRecommendedProviderModels(
			{
				clinePass: [
					{
						id: "cline-pass/deepseek-v4-flash",
						name: "DeepSeek V4 Flash",
					},
				],
				free: [
					{
						id: freeId,
						name: "DeepSeek V4 Flash",
					},
				],
			},
			{},
		);

		expect(result["cline-pass"]?.["cline-pass/deepseek-v4-flash"]?.name).toBe(
			"DeepSeek V4 Flash",
		);
		expect(result["cline-pass"]?.[freeId]?.name).toBe(
			"DeepSeek V4 Flash (free)",
		);
		expect(result.cline?.[freeId]?.name).toBe("DeepSeek V4 Flash (free)");
	});

	it("resolves free-model capabilities by slug and preserves free-only Cline catalog payloads", () => {
		const suffixed = normalizeClineRecommendedProviderModels(
			{
				clinePass: [{ id: "cline-pass/glm-5.1" }],
				free: [{ id: "cline-free/trinity-large-preview:free" }],
			},
			{
				openrouter: {
					"arcee-ai/trinity-large-preview:free": {
						id: "arcee-ai/trinity-large-preview:free",
						name: "Trinity Large Preview",
						contextWindow: 512_000,
						maxInputTokens: 400_000,
						maxTokens: 64_000,
						capabilities: ["tools"],
						pricing: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
					},
				},
			},
		);
		expect(
			suffixed["cline-pass"]?.["cline-free/trinity-large-preview:free"],
		).toMatchObject({
			name: "Trinity Large Preview (free)",
			contextWindow: 512_000,
		});
		expect(
			suffixed.cline?.["cline-free/trinity-large-preview:free"],
		).toMatchObject({
			name: "Trinity Large Preview (free)",
			contextWindow: 512_000,
		});

		// free bucket alone updates the Cline provider catalog but does not rotate
		// ClinePass away from its bundled subscription list/default.
		const freeOnly = normalizeClineRecommendedProviderModels(
			{ free: [{ id: "cline-free/kat-coder-pro" }] },
			{},
		);
		expect(freeOnly.cline?.["cline-free/kat-coder-pro"]).toBeDefined();
		expect(freeOnly["cline-pass"]).toBeUndefined();
	});

	it("normalizes cline-free ids from the free endpoint bucket", () => {
		const result = normalizeClineRecommendedProviderModels(
			{ free: [{ id: "cline-free/k2-think" }] },
			{
				openrouter: {
					"moonshotai/k2-think": {
						id: "moonshotai/k2-think",
						name: "K2 Think",
						contextWindow: 1_000_000,
						maxInputTokens: 800_000,
						maxTokens: 128_000,
						capabilities: ["tools", "reasoning"],
						pricing: { input: 3, output: 15, cacheRead: 0, cacheWrite: 0 },
					},
				},
			},
		);

		expect(result).toEqual({
			cline: {
				"cline-free/k2-think": expect.objectContaining({
					id: "cline-free/k2-think",
					name: "K2 Think (free)",
					contextWindow: 1_000_000,
					pricing: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				}),
			},
		});
	});

	it("resolves OpenRouter display names for free models with full catalog ids", () => {
		// The recommended-models endpoint sends slug-like names (e.g.
		// "deepseek-v4-flash"); the overlay must keep the OpenRouter display
		// name so merged cline/cline-pass catalogs don't show raw ids.
		const result = normalizeClineRecommendedProviderModels(
			{
				free: [
					{ id: "deepseek/deepseek-v4-flash", name: "deepseek-v4-flash" },
					{ id: "poolside/laguna-s-2.1:free", name: "laguna-s-2.1:free" },
					{ id: "unknown/mystery-model", name: "mystery-model" },
				],
			},
			{
				openrouter: {
					"deepseek/deepseek-v4-flash": {
						id: "deepseek/deepseek-v4-flash",
						name: "DeepSeek V4 Flash",
						contextWindow: 1_000_000,
						maxInputTokens: 800_000,
						maxTokens: 128_000,
						capabilities: ["tools", "reasoning"],
						pricing: { input: 3, output: 15, cacheRead: 0, cacheWrite: 0 },
					},
					"poolside/laguna-s-2.1:free": {
						id: "poolside/laguna-s-2.1:free",
						name: "Laguna S 2.1 (free)",
						contextWindow: 262_144,
						maxInputTokens: 262_144,
						maxTokens: 32_768,
						capabilities: ["tools"],
						pricing: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
					},
				},
			},
		);

		expect(result.cline?.["deepseek/deepseek-v4-flash"]).toMatchObject({
			id: "deepseek/deepseek-v4-flash",
			name: "DeepSeek V4 Flash (free)",
			pricing: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		});
		expect(result.cline?.["poolside/laguna-s-2.1:free"]?.name).toBe(
			"Laguna S 2.1 (free)",
		);
		// Without a catalog match, fall back to the endpoint-provided name.
		expect(result.cline?.["unknown/mystery-model"]?.name).toBe(
			"mystery-model (free)",
		);
	});

	it("uses input limits as the model request context window", () => {
		expect(resolveMaxInputTokens(undefined)).toBe(128_000);
		expect(
			resolveMaxInputTokens({
				context: 400_000,
				input: 272_000,
				output: 128_000,
			}),
		).toBe(272_000);
		expect(
			resolveMaxInputTokens({
				context: 400_000,
				output: 128_000,
			}),
		).toBe(400_000);
		expect(
			resolveMaxInputTokens({
				context: 400_000,
				input: 128_000,
				output: 272_000,
			}),
		).toBe(128_000);
	});

	it("preserves reported output limits even when context matches output", () => {
		const providerModels = normalizeModelsDevProviderModels({
			openai: {
				models: {
					"input-output-equal": {
						tool_call: true,
						limit: {
							context: 400_000,
							input: 272_000,
							output: 272_000,
						},
					},
					"context-output-equal": {
						tool_call: true,
						limit: {
							context: 4096,
							output: 4096,
						},
					},
				},
			},
		});

		expect(
			providerModels["openai-native"]?.["input-output-equal"]?.maxTokens,
		).toBe(272_000);
		expect(
			providerModels["openai-native"]?.["context-output-equal"]?.maxTokens,
		).toBe(4096);
	});

	it("normalizes payload with model filtering and defaults", () => {
		const payload: ModelsDevPayload = {
			openai: {
				models: {
					"gpt-live": {
						name: "GPT Live",
						tool_call: true,
						reasoning: true,
						structured_output: true,
						temperature: true,
						release_date: "2026-01-01",
						modalities: { input: ["text", "image", "video"] },
						limit: { context: 1_000_000 },
						cost: { input: 1, output: 2, cache_write: 0.8 },
						status: "preview",
						family: "gpt",
					},
					"gpt-no-tools": {
						name: "GPT No Tools",
						tool_call: false,
						family: "gpt",
					},
					"gpt-split-limit": {
						name: "GPT Split Limit",
						tool_call: true,
						limit: {
							context: 400_000,
							input: 272_000,
							output: 128_000,
						},
						family: "gpt",
					},
					"gpt-deprecated": {
						name: "GPT Deprecated",
						tool_call: true,
						status: "deprecated",
						family: "gpt",
					},
				},
			},
			anthropic: {
				models: {
					"claude-defaults": {
						tool_call: true,
						status: "experimental",
						release_date: "2025-02-01",
						family: "claude",
					},
					"claude-older": {
						tool_call: true,
						release_date: "2024-02-01",
						family: "claude",
					},
				},
			},
		};

		const providerModels = normalizeModelsDevProviderModels(payload);

		expect(providerModels).toEqual({
			"openai-native": {
				"gpt-live": {
					id: "gpt-live",
					name: "GPT Live",
					contextWindow: 1_000_000,
					maxInputTokens: 1_000_000,
					maxTokens: 4096,
					capabilities: [
						"images",
						"video",
						"tools",
						"reasoning",
						"structured_output",
						"temperature",
						"prompt-cache",
					],
					pricing: {
						input: 1,
						output: 2,
						cacheRead: 0,
						cacheWrite: 0.8,
					},
					status: "preview",
					releaseDate: "2026-01-01",
					family: "gpt",
				},
				"gpt-split-limit": {
					id: "gpt-split-limit",
					name: "GPT Split Limit",
					contextWindow: 400_000,
					maxInputTokens: 272_000,
					maxTokens: 128_000,
					capabilities: ["tools"],
					pricing: {
						input: 0,
						output: 0,
						cacheRead: 0,
						cacheWrite: 0,
					},
					status: undefined,
					releaseDate: undefined,
					family: "gpt",
				},
			},
			anthropic: {
				"claude-defaults": {
					id: "claude-defaults",
					name: "claude-defaults",
					contextWindow: undefined,
					maxInputTokens: 128_000,
					maxTokens: 4096,
					capabilities: ["tools"],
					pricing: {
						input: 0,
						output: 0,
						cacheRead: 0,
						cacheWrite: 0,
					},
					status: undefined,
					releaseDate: "2025-02-01",
					family: "claude",
				},
				"claude-older": {
					id: "claude-older",
					name: "claude-older",
					contextWindow: undefined,
					maxInputTokens: 128_000,
					maxTokens: 4096,
					capabilities: ["tools"],
					pricing: {
						input: 0,
						output: 0,
						cacheRead: 0,
						cacheWrite: 0,
					},
					status: undefined,
					releaseDate: "2024-02-01",
					family: "claude",
				},
			},
		});
		expect(Object.keys(providerModels.anthropic ?? {})).toEqual([
			"claude-defaults",
			"claude-older",
		]);
		expect(providerModels["openai-native"]).not.toHaveProperty(
			"gpt-deprecated",
		);
	});

	it("regenerates Codex catalog entries with input request limits", () => {
		expect(
			getGeneratedModelsForProvider("openai-native")["gpt-5.2"]?.maxInputTokens,
		).toBe(272_000);
		expect(
			getGeneratedModelsForProvider("openai-native")["gpt-5.2"]?.contextWindow,
		).toBe(400_000);
		expect(
			getGeneratedProviderModels()["vercel-ai-gateway"]?.[
				"openai/gpt-5.3-codex"
			]?.maxInputTokens,
		).toBe(272_000);
		expect(
			getGeneratedProviderModels()["vercel-ai-gateway"]?.[
				"openai/gpt-5.3-codex"
			]?.contextWindow,
		).toBe(400_000);
	});

	it("includes video input for direct MiniMax M3 catalog entries", () => {
		for (const providerId of ["minimax", "minimax-cn"]) {
			expect(
				getGeneratedModelsForProvider(providerId)["MiniMax-M3"]?.capabilities,
			).toEqual(expect.arrayContaining(["images", "video"]));
		}
	});

	it("regenerates transcription models through explicit operation routes", () => {
		expect(
			getGeneratedModelsForProvider("groq")["whisper-large-v3"],
		).toMatchObject({
			operation: "transcription",
			operationModes: ["batch"],
			modalities: { input: ["audio"], output: ["text"] },
		});
		expect(
			getGeneratedModelsForProvider("vercel-ai-gateway")[
				"openai/gpt-realtime-whisper"
			],
		).toMatchObject({
			operation: "transcription",
			operationModes: ["streaming"],
		});
		expect(
			getGeneratedModelsForProvider("groq")["canopylabs/orpheus-v1-english"],
		).toBeUndefined();
		expect(getGeneratedModelsForProvider("greenpt")["green-s"]).toBeUndefined();
		expect(
			getGeneratedModelsForProvider("alibaba")["qwen3-asr-flash"],
		).toBeUndefined();
	});

	it("fetches and normalizes models.dev payload", async () => {
		const fetcher = vi.fn(async () => ({
			ok: true,
			json: async () =>
				({
					openai: {
						models: {
							"gpt-live": { tool_call: true },
						},
					},
				}) satisfies ModelsDevPayload,
		}));

		const result = await fetchModelsDevProviderModels(
			"https://models.dev/api.json",
			fetcher as unknown as typeof fetch,
		);

		expect(fetcher).toHaveBeenCalledWith("https://models.dev/api.json");
		expect(result["openai-native"]).toHaveProperty("gpt-live");
	});

	it("fetches live models from models.dev and Cline recommended clinePass models", async () => {
		const fetcher = vi.fn(async (url: string) => {
			if (url === "https://models.dev/api.json") {
				return {
					ok: true,
					json: async () =>
						({
							openrouter: {
								models: {
									"vendor/live-base-model": {
										name: "Live Base Model",
										tool_call: true,
										reasoning: true,
										limit: { context: 256_000, input: 200_000, output: 32_000 },
										cost: { input: 1, output: 2 },
									},
								},
							},
						}) satisfies ModelsDevPayload,
				};
			}

			return {
				ok: true,
				json: async () => ({
					clinePass: [
						{
							id: "cline-pass/live-base-model",
							name: "vendor/live-base-model",
						},
					],
				}),
			};
		});

		const result = await fetchLiveProviderModels(
			"https://models.dev/api.json",
			fetcher as unknown as typeof fetch,
		);

		expect(fetcher).toHaveBeenCalledWith("https://models.dev/api.json");
		expect(fetcher).toHaveBeenCalledWith(
			"https://api.cline.bot/api/v1/ai/cline/recommended-models",
			expect.objectContaining({
				headers: expect.objectContaining({ "X-CLIENT-TYPE": "cline-sdk" }),
			}),
		);
		expect(result.openrouter).toHaveProperty("vendor/live-base-model");
		expect(result["cline-pass"]?.["cline-pass/live-base-model"]).toMatchObject({
			id: "cline-pass/live-base-model",
			name: "Live Base Model",
			contextWindow: 256_000,
			maxInputTokens: 200_000,
			maxTokens: 32_000,
			pricing: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		});
	});

	it("marks live Cline Beam models as needing interleaved reasoning", async () => {
		const fetcher = vi.fn(async (url: string) => ({
			ok: true,
			json: async () =>
				url === "https://models.dev/api.json"
					? ({
							openrouter: {
								models: {
									"reflection/beam-1.0-501b-a23b": { tool_call: true },
								},
							},
						} satisfies ModelsDevPayload)
					: {
							free: [{ id: "reflection/beam-1.0-501b-a23b" }],
							clinePass: [{ id: "reflection/beam-1.0-501b-a23b" }],
						},
		}));

		const result = await fetchLiveProviderModels(
			"https://models.dev/api.json",
			fetcher as unknown as typeof fetch,
		);

		for (const providerId of ["cline", "cline-pass"]) {
			expect(
				result[providerId]?.["reflection/beam-1.0-501b-a23b"]?.metadata
					?.interleavedReasoningField,
				providerId,
			).toBe("reasoning_content");
		}
		// The overlay is Cline routing data; OpenRouter itself is untouched.
		expect(
			result.openrouter?.["reflection/beam-1.0-501b-a23b"]?.metadata,
		).toBeUndefined();
	});

	it("keeps models.dev live models when Cline recommended models fail", async () => {
		const fetcher = vi.fn(async (url: string) => {
			if (url === "https://models.dev/api.json") {
				return {
					ok: true,
					json: async () =>
						({
							openai: {
								models: {
									"gpt-live": { name: "GPT Live", tool_call: true },
								},
							},
						}) satisfies ModelsDevPayload,
				};
			}

			return { ok: false, status: 503 };
		});

		const result = await fetchLiveProviderModels(
			"https://models.dev/api.json",
			fetcher as unknown as typeof fetch,
		);

		expect(result["openai-native"]?.["gpt-live"]?.name).toBe("GPT Live");
		expect(result["cline-pass"]).toBeUndefined();
	});

	it("keeps Cline recommended clinePass models when models.dev fails", async () => {
		const fetcher = vi.fn(async (url: string) => {
			if (url === "https://models.dev/api.json") {
				return { ok: false, status: 503 };
			}

			return {
				ok: true,
				json: async () => ({
					clinePass: [
						{
							id: "cline-pass/live-default-model",
							name: "Live Default Model",
						},
					],
				}),
			};
		});

		const result = await fetchLiveProviderModels(
			"https://models.dev/api.json",
			fetcher as unknown as typeof fetch,
		);

		expect(result["openai-native"]).toBeUndefined();
		expect(
			result["cline-pass"]?.["cline-pass/live-default-model"],
		).toMatchObject({
			id: "cline-pass/live-default-model",
			name: "Live Default Model",
			contextWindow: 128_000,
			maxInputTokens: 128_000,
			maxTokens: 8_192,
			pricing: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		});
	});

	it("throws when models.dev request fails", async () => {
		const fetcher = vi.fn(async () => ({
			ok: false,
			status: 503,
		}));

		await expect(
			fetchModelsDevProviderModels(
				"https://models.dev/api.json",
				fetcher as unknown as typeof fetch,
			),
		).rejects.toThrow(
			"Failed to load model catalog from https://models.dev/api.json: HTTP 503",
		);
	});
});
