import {
	getGeneratedModelsForProvider,
	getModelsForProvider,
} from "@cline/llms";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	clearLiveModelsCatalogCache,
	clearPrivateModelsCatalogCache,
	clearPublicModelsCatalogCache,
	getLiveModelsCatalog,
	hasPublicProviderModelFetcher,
	isPrivateModelCatalogProvider,
	resolveProviderConfig,
} from "./provider-defaults";

afterEach(() => {
	clearLiveModelsCatalogCache();
	clearPrivateModelsCatalogCache();
	clearPublicModelsCatalogCache();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe("isPrivateModelCatalogProvider", () => {
	it.each([
		"baseten",
		"hicap",
		"litellm",
		"poolside",
	])("recognizes %s as an endpoint-specific catalog provider", (providerId) => {
		expect(isPrivateModelCatalogProvider(providerId)).toBe(true);
	});

	it.each([
		"openrouter",
		"requesty",
		"anthropic",
	])("does not classify %s as endpoint-specific", (providerId) => {
		expect(isPrivateModelCatalogProvider(providerId)).toBe(false);
	});
});

describe("live catalog request bounds", () => {
	it("aborts stalled sources and returns a fallback catalog", async () => {
		const controllers: AbortController[] = [];
		const timeout = vi.spyOn(AbortSignal, "timeout").mockImplementation(() => {
			const controller = new AbortController();
			controllers.push(controller);
			return controller.signal;
		});
		vi.stubGlobal(
			"fetch",
			vi.fn(
				(_input, init: RequestInit) =>
					new Promise((_resolve, reject) => {
						init.signal?.addEventListener(
							"abort",
							() => reject(init.signal?.reason),
							{ once: true },
						);
					}),
			),
		);
		const pending = getLiveModelsCatalog();
		expect(controllers.length).toBeGreaterThan(0);
		expect(timeout).toHaveBeenCalledWith(5_000);
		for (const controller of controllers) controller.abort();
		await expect(pending).resolves.toEqual({});
	});

	it("refreshes the shared feed after its cache expires", async () => {
		const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
		const fetchMock = vi.fn(async () => Response.json({}));
		vi.stubGlobal("fetch", fetchMock);
		await getLiveModelsCatalog({ cacheTtlMs: 100 });
		await getLiveModelsCatalog({ cacheTtlMs: 100 });
		expect(fetchMock).toHaveBeenCalledTimes(2);
		now.mockReturnValue(1_101);
		await getLiveModelsCatalog({ cacheTtlMs: 100 });
		expect(fetchMock).toHaveBeenCalledTimes(4);
	});
});

describe("resolveProviderConfig", () => {
	it("returns bundled models for built-in providers without a base URL", async () => {
		const resolved = await resolveProviderConfig("bedrock");

		expect(resolved?.baseUrl).toBeUndefined();
		expect(resolved?.modelId).toBe("minimax.minimax-m2.5");
		expect(resolved?.knownModels?.["amazon.nova-2-lite-v1:0"]?.name).toBe(
			"Nova 2 Lite",
		);
		expect(Object.keys(resolved?.knownModels ?? {}).length).toBeGreaterThan(0);
	});

	it("uses catalog aliases when loading live models", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => {
				return new Response(
					JSON.stringify({
						openrouter: {
							models: {
								"vendor/live-only-model": {
									name: "Live Only Model",
									tool_call: true,
								},
							},
						},
					}),
					{
						status: 200,
						headers: { "content-type": "application/json" },
					},
				);
			}),
		);

		const resolved = await resolveProviderConfig("cline", {
			loadLatestOnInit: true,
			failOnError: false,
			cacheTtlMs: 0,
		});

		expect(resolved?.knownModels?.["vendor/live-only-model"]?.name).toBe(
			"Live Only Model",
		);
	});

	it("includes Cline Cloud models only for explicit cloud callers", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: string | URL | Request) => {
				if (String(input) === "https://models.dev/api.json") {
					return new Response(JSON.stringify({}), { status: 200 });
				}
				return new Response(
					JSON.stringify({
						clineCloud: [
							{
								id: "cline-cloud/cloud-only",
								name: "Cloud Only",
							},
						],
					}),
					{ status: 200 },
				);
			}),
		);

		const local = await resolveProviderConfig("cline", {
			loadLatestOnInit: true,
			failOnError: false,
		});
		const cloud = await resolveProviderConfig("cline", {
			loadLatestOnInit: true,
			includeClineCloudModels: true,
			failOnError: false,
		});

		expect(local?.knownModels).not.toHaveProperty("cline-cloud/cloud-only");
		expect(cloud?.knownModels).toHaveProperty("cline-cloud/cloud-only");
	});

	it("filters image-output models from the merged Cline catalog", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => {
				return new Response(
					JSON.stringify({
						openrouter: {
							models: {
								"vendor/live-chat-model": {
									name: "Live Chat Model",
									tool_call: true,
								},
								"vendor/live-image-model": {
									name: "Live Image Model",
									tool_call: true,
									modalities: {
										input: ["text", "image"],
										output: ["text", "image"],
									},
								},
							},
						},
					}),
					{
						status: 200,
						headers: { "content-type": "application/json" },
					},
				);
			}),
		);

		const resolved = await resolveProviderConfig(
			"cline",
			{
				loadLatestOnInit: true,
				failOnError: false,
				cacheTtlMs: 0,
			},
			{
				providerId: "cline",
				modelId: "vendor/live-chat-model",
				knownModels: {
					"vendor/custom-image-model": {
						id: "vendor/custom-image-model",
						name: "Custom Image Model",
						modalities: {
							input: ["text"],
							output: ["image"],
						},
					},
					"vendor/custom-image-operation-model": {
						id: "vendor/custom-image-operation-model",
						name: "Custom Image Operation Model",
						operation: "image-generation",
					},
				},
			},
		);

		expect(resolved?.knownModels?.["vendor/live-chat-model"]?.name).toBe(
			"Live Chat Model",
		);
		expect(resolved?.knownModels?.["vendor/live-image-model"]).toBeUndefined();
		expect(
			resolved?.knownModels?.["vendor/custom-image-model"],
		).toBeUndefined();
		expect(
			resolved?.knownModels?.["vendor/custom-image-operation-model"],
		).toBeUndefined();
	});

	it("uses only live Cline recommended models for ClinePass when live models are found", async () => {
		const fetchMock = vi.fn(async (url: string) => {
			if (url === "https://models.test/api.json") {
				return new Response(
					JSON.stringify({
						openrouter: {
							models: {
								"vendor/live-pass-model": {
									name: "Live Pass Model",
									tool_call: true,
									reasoning: true,
									limit: { context: 256_000, input: 200_000, output: 32_000 },
								},
							},
						},
					}),
					{
						status: 200,
						headers: { "content-type": "application/json" },
					},
				);
			}

			return new Response(
				JSON.stringify({
					clinePass: [
						{
							id: "cline-pass/live-pass-model",
							name: "vendor/live-pass-model",
						},
					],
				}),
				{
					status: 200,
					headers: { "content-type": "application/json" },
				},
			);
		});
		vi.stubGlobal("fetch", fetchMock);

		const resolved = await resolveProviderConfig("cline-pass", {
			loadLatestOnInit: true,
			failOnError: false,
			cacheTtlMs: 0,
			url: "https://models.test/api.json",
		});

		expect(fetchMock).toHaveBeenCalledTimes(2);
		expect(resolved?.knownModels?.["cline-pass/live-pass-model"]).toMatchObject(
			{
				id: "cline-pass/live-pass-model",
				name: "Live Pass Model",
				contextWindow: 256_000,
				maxInputTokens: 200_000,
				maxTokens: 32_000,
			},
		);
		expect(resolved?.knownModels?.["cline-pass/mimo-v2.5-pro"]).toBeUndefined();
	});

	it("keeps ClinePass models ahead of newer free models in the served catalog", async () => {
		const fetchMock = vi.fn(async (url: string) => {
			if (url === "https://models.test/api.json") {
				return new Response(
					JSON.stringify({
						openrouter: {
							models: {
								"vendor/live-pass-model": {
									name: "Live Pass Model",
									tool_call: true,
									release_date: "2024-01-01",
								},
								"vendor/live-free-model": {
									name: "Live Free Model",
									tool_call: true,
									release_date: "2026-01-01",
									cost: {
										input: 1,
										output: 2,
										cache_read: 0.1,
										cache_write: 0.2,
									},
								},
							},
						},
					}),
					{
						status: 200,
						headers: { "content-type": "application/json" },
					},
				);
			}

			return new Response(
				JSON.stringify({
					clinePass: [
						{
							id: "cline-pass/live-pass-model",
							name: "vendor/live-pass-model",
						},
					],
					free: [{ id: "cline-free/live-free-model" }],
				}),
				{
					status: 200,
					headers: { "content-type": "application/json" },
				},
			);
		});
		vi.stubGlobal("fetch", fetchMock);

		const resolved = await resolveProviderConfig("cline-pass", {
			loadLatestOnInit: true,
			failOnError: false,
			cacheTtlMs: 0,
			url: "https://models.test/api.json",
		});

		// The first live model is the fallback default when the bundled default
		// id is not in the live list, so a subscription model must stay first
		// even when a free model has a newer release date.
		expect(Object.keys(resolved?.knownModels ?? {})).toEqual([
			"cline-pass/live-pass-model",
			"cline-free/live-free-model",
		]);
		expect(resolved?.knownModels?.["cline-free/live-free-model"]).toMatchObject(
			{
				id: "cline-free/live-free-model",
				name: "Live Free Model (free)",
			},
		);
		expect(
			resolved?.knownModels?.["cline-free/live-free-model"]?.pricing,
		).toEqual({
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
		});
	});

	it("adds cline-free models from the recommended endpoint to the Cline catalog", async () => {
		const fetchMock = vi.fn(async (url: string) => {
			if (url === "https://models.test/api.json") {
				return new Response(
					JSON.stringify({
						openrouter: {
							models: {
								"vendor/live-free-model": {
									name: "Live Free Model",
									tool_call: true,
									reasoning: true,
									limit: { context: 300_000, input: 250_000, output: 64_000 },
									cost: {
										input: 1,
										output: 2,
										cache_read: 0.1,
										cache_write: 0.2,
									},
								},
							},
						},
					}),
					{
						status: 200,
						headers: { "content-type": "application/json" },
					},
				);
			}

			return new Response(
				JSON.stringify({
					free: [
						{
							id: "cline-free/live-free-model",
						},
					],
				}),
				{
					status: 200,
					headers: { "content-type": "application/json" },
				},
			);
		});
		vi.stubGlobal("fetch", fetchMock);

		const resolved = await resolveProviderConfig("cline", {
			loadLatestOnInit: true,
			failOnError: false,
			cacheTtlMs: 0,
			url: "https://models.test/api.json",
		});

		expect(fetchMock).toHaveBeenCalledTimes(2);
		expect(resolved?.knownModels?.["cline-free/live-free-model"]).toMatchObject(
			{
				id: "cline-free/live-free-model",
				name: "Live Free Model (free)",
				contextWindow: 300_000,
				maxInputTokens: 250_000,
				maxTokens: 64_000,
				pricing: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			},
		);
	});

	it("falls back to generated ClinePass models when no live ClinePass models are found", async () => {
		const fetchMock = vi.fn(async (url: string) => {
			if (url === "https://models.test/api.json") {
				return new Response(
					JSON.stringify({
						openrouter: {
							models: {
								"vendor/live-openrouter-model": {
									name: "Live OpenRouter Model",
									tool_call: true,
								},
							},
						},
					}),
					{
						status: 200,
						headers: { "content-type": "application/json" },
					},
				);
			}

			return new Response(JSON.stringify({ clinePass: [] }), {
				status: 200,
				headers: { "content-type": "application/json" },
			});
		});
		vi.stubGlobal("fetch", fetchMock);

		const resolved = await resolveProviderConfig("cline-pass", {
			loadLatestOnInit: true,
			failOnError: false,
			cacheTtlMs: 0,
			url: "https://models.test/api.json",
		});

		const [generatedId, generatedModel] =
			Object.entries(getGeneratedModelsForProvider("cline-pass")).find(([id]) =>
				id.startsWith("cline-pass/"),
			) ?? [];
		expect(fetchMock).toHaveBeenCalledTimes(2);
		expect(generatedId).toBeDefined();
		expect(resolved?.knownModels?.[generatedId ?? ""]?.name).toBe(
			generatedModel?.name,
		);
		expect(
			resolved?.knownModels?.["vendor/live-openrouter-model"],
		).toBeUndefined();
	});

	it("prefers Vercel-style Z.ai ids in Cline known models", async () => {
		const resolved = await resolveProviderConfig("cline");

		expect(resolved?.knownModels?.["zai/glm-5.2"]).toMatchObject({
			id: "zai/glm-5.2",
			name: "GLM 5.2",
			contextWindow: 1_000_000,
			maxInputTokens: 1_000_000,
		});
		expect(resolved?.knownModels?.["z-ai/glm-5.2"]).toBeUndefined();
	});

	it("preserves explicit Cline known model overrides for alias ids", async () => {
		const resolved = await resolveProviderConfig("cline", undefined, {
			providerId: "cline",
			modelId: "z-ai/glm-5.2",
			knownModels: {
				"z-ai/glm-5.2": {
					id: "z-ai/glm-5.2",
					name: "Custom GLM 5.2",
					contextWindow: 123_456,
					maxInputTokens: 123_456,
				},
			},
		});

		expect(resolved?.knownModels?.["z-ai/glm-5.2"]).toMatchObject({
			id: "z-ai/glm-5.2",
			name: "Custom GLM 5.2",
			contextWindow: 123_456,
			maxInputTokens: 123_456,
		});
		expect(resolved?.knownModels?.["zai/glm-5.2"]).toMatchObject({
			id: "zai/glm-5.2",
			contextWindow: 1_000_000,
			maxInputTokens: 1_000_000,
		});
	});

	it("uses the live OpenAI catalog for ChatGPT subscription models", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => {
				return new Response(
					JSON.stringify({
						openai: {
							models: {
								"gpt-5.6-live": {
									name: "GPT-5.6 Live",
									tool_call: true,
									reasoning: true,
									family: "gpt",
									release_date: "2027-01-01",
								},
								"gpt-5.3-live": {
									name: "GPT-5.3 Live",
									tool_call: true,
									reasoning: true,
									family: "gpt",
									release_date: "2027-01-02",
								},
								"gpt-5.4-nano": {
									name: "GPT-5.4 nano",
									tool_call: true,
									reasoning: true,
									family: "gpt-nano",
									release_date: "2027-01-03",
								},
								"o-live": {
									name: "o live",
									tool_call: true,
									reasoning: true,
									family: "o",
									release_date: "2027-01-04",
								},
							},
						},
					}),
					{
						status: 200,
						headers: { "content-type": "application/json" },
					},
				);
			}),
		);

		const resolved = await resolveProviderConfig("openai-codex", {
			loadLatestOnInit: true,
			failOnError: false,
			cacheTtlMs: 0,
			url: "https://models.test/api.json",
		});

		expect(resolved?.knownModels?.["gpt-5.6-live"]?.name).toBe("GPT-5.6 Live");
		expect(resolved?.knownModels?.["gpt-5.3-live"]).toBeUndefined();
		expect(resolved?.knownModels?.["gpt-5.4-nano"]).toBeUndefined();
		expect(resolved?.knownModels?.["o-live"]).toBeUndefined();
	});

	it("authenticates live model sources and isolates cached catalogs by credentials", async () => {
		const fetchMock = vi.fn(async (_url: unknown, init: RequestInit) => {
			const headers = new Headers(init.headers);
			return new Response(
				JSON.stringify({
					models: [
						{
							name: `${headers.get("authorization")}:${headers.get("x-tenant")}`,
						},
					],
				}),
			);
		});
		vi.stubGlobal("fetch", fetchMock);
		for (const [apiKey, tenant] of [
			["first", "a"],
			["second", "a"],
			["second", "b"],
		]) {
			const resolved = await resolveProviderConfig(
				"ollama",
				{ cacheTtlMs: 60_000 },
				{
					providerId: "ollama",
					modelId: "",
					baseUrl: "https://local.example/v1",
					apiKey,
					headers: { "X-Tenant": tenant },
				},
			);
			expect(Object.keys(resolved?.knownModels ?? {})).toEqual([
				`Bearer ${apiKey}:${tenant}`,
			]);
		}
		expect(fetchMock).toHaveBeenCalledTimes(3);
	});

	it("uses built-in modelsSourceUrl for keyless local provider models", async () => {
		const fetchMock = vi.fn(async () => {
			return new Response(
				JSON.stringify({ models: [{ name: "local-llama" }] }),
				{
					status: 200,
					headers: { "content-type": "application/json" },
				},
			);
		});
		vi.stubGlobal("fetch", fetchMock);

		const resolved = await resolveProviderConfig(
			"ollama",
			{ failOnError: false, cacheTtlMs: 0 },
			{
				providerId: "ollama",
				modelId: "",
				baseUrl: "http://tailscale-host:11434/v1",
			},
		);

		expect(fetchMock).toHaveBeenCalledWith(
			"http://tailscale-host:11434/api/tags",
			{ method: "GET", signal: expect.any(AbortSignal) },
		);
		expect(Object.keys(resolved?.knownModels ?? {})).toEqual(["local-llama"]);
	});

	it("loads Fluence models keyless from https://api.fluence.cloud/v1/models and maps protocol limits, pricing, and capabilities", async () => {
		expect(hasPublicProviderModelFetcher("fluence")).toBe(true);
		const fetchMock = vi.fn(async () => {
			return new Response(
				JSON.stringify({
					object: "list",
					data: [
						{
							id: "anthropic/claude-sonnet-4.6",
							name: "Anthropic: Claude Sonnet 4.6",
							created: 1790618686,
							context_length: 200_000,
							max_output_tokens: 16_384,
							protocol_limits: {
								"chat/completions": {
									context_length: 1_000_000,
									max_output_tokens: 64_000,
								},
							},
							pricing: {
								input: "3.000000000",
								output: "15.000000000",
								cache_read: "0.300000000",
								cache_write: "3.750000000",
							},
							protocol_pricing: {
								"chat/completions": {
									pricing: {
										input: "2.500000000",
										output: "12.500000000",
										cache_read: "0.250000000",
										cache_write: "3.125000000",
									},
								},
							},
							protocols: ["chat/completions", "messages"],
							tools: true,
							reasoning: true,
							structured_output: true,
						},
						{
							id: "deepseek/deepseek-chat",
							name: "DeepSeek: DeepSeek V3",
							created: 1797250980,
							context_length: 163_840,
							max_output_tokens: 16_000,
							pricing: {
								input: "0.355584000",
								output: "0.988968000",
								cache_read: "0.355584000",
								cache_write: "0.355584000",
							},
							protocols: ["chat/completions"],
							tools: true,
							reasoning: false,
						},
						{
							id: "~anthropic/claude-fable-latest",
							name: "Anthropic: Claude Fable Latest",
							created: 1799999999,
							context_length: 1_000_000,
							max_output_tokens: 128_000,
							pricing: {
								input: "8.89",
								output: "44.45",
								cache_read: "0.889",
								cache_write: "11.11",
							},
							protocols: ["chat/completions"],
							tools: true,
							reasoning: true,
						},
						{
							id: "text-only/model",
							name: "Text Only Model",
							created: 1780000000,
							context_length: 131_072,
							max_output_tokens: 8192,
							pricing: {
								input: "0.5",
								output: "1.0",
							},
							protocols: ["chat/completions"],
							tools: false,
							reasoning: false,
							input_modalities: ["text"],
						},
						{
							id: "non-chat/systemone-only",
							name: "SystemOne Only",
							context_length: 64_000,
							max_output_tokens: 4096,
							protocols: ["systemone"],
						},
					],
				}),
				{
					status: 200,
					headers: { "content-type": "application/json" },
				},
			);
		});
		vi.stubGlobal("fetch", fetchMock);

		const resolved = await resolveProviderConfig("fluence", {
			loadLatestOnInit: true,
			failOnError: true,
			cacheTtlMs: 0,
		});

		expect(fetchMock).toHaveBeenCalledTimes(1);
		const [calledUrl, init] = fetchMock.mock.calls[0] as unknown as [
			string,
			RequestInit,
		];
		expect(calledUrl).toBe("https://api.fluence.cloud/v1/models");
		expect(new Headers(init.headers).get("authorization")).toBeNull();
		expect(resolved?.knownModels?.["non-chat/systemone-only"]).toBeUndefined();
		// Concrete dated models sort newest first, and rolling "~" aliases never
		// sort ahead of concrete dated releases even with newer created timestamps.
		expect(Object.keys(resolved?.knownModels ?? {})).toEqual([
			"deepseek/deepseek-chat",
			"anthropic/claude-sonnet-4.6",
			"text-only/model",
			"~anthropic/claude-fable-latest",
		]);
		expect(resolved?.knownModels?.["anthropic/claude-sonnet-4.6"]).toEqual(
			expect.objectContaining({
				id: "anthropic/claude-sonnet-4.6",
				name: "Anthropic: Claude Sonnet 4.6",
				releaseDate: new Date(1790618686 * 1000).toISOString(),
				contextWindow: 1_000_000,
				maxInputTokens: 1_000_000,
				maxTokens: 64_000,
				pricing: {
					input: 2.5,
					output: 12.5,
					cacheRead: 0.25,
					cacheWrite: 3.125,
				},
				capabilities: expect.arrayContaining([
					"streaming",
					"tools",
					"images",
					"prompt-cache",
					"reasoning",
					"structured_output",
				]),
				status: "active",
			}),
		);
		// Models whose cache_read equals input do not advertise prompt caching.
		expect(
			resolved?.knownModels?.["deepseek/deepseek-chat"]?.capabilities,
		).not.toContain("prompt-cache");
		expect(
			resolved?.knownModels?.["~anthropic/claude-fable-latest"]?.releaseDate,
		).toBeUndefined();
		expect(resolved?.knownModels?.["text-only/model"]).toEqual(
			expect.objectContaining({
				id: "text-only/model",
				name: "Text Only Model",
				contextWindow: 131_072,
				maxInputTokens: 131_072,
				maxTokens: 8192,
				pricing: { input: 0.5, output: 1 },
				capabilities: ["streaming"],
				status: "active",
			}),
		);
	});

	it("does not let the static fallback stub overwrite live Fluence anthropic/claude-sonnet-5.5 metadata", async () => {
		const fetchMock = vi.fn(async () =>
			Response.json({
				data: [
					{
						id: "anthropic/claude-sonnet-5.5",
						name: "Anthropic: Claude Sonnet 5.5",
						created: 1790618686,
						context_length: 1_000_000,
						max_output_tokens: 128_000,
						protocol_limits: {
							"chat/completions": {
								context_length: 1_000_000,
								max_output_tokens: 128_000,
							},
						},
						pricing: {
							input: "0.900000000",
							output: "4.500000000",
							cache_read: "0.090000000",
							cache_write: "1.125000000",
						},
						protocols: ["chat/completions"],
						tools: true,
						reasoning: true,
					},
				],
			}),
		);
		vi.stubGlobal("fetch", fetchMock);

		const staticModels = await getModelsForProvider("fluence");
		const resolved = await resolveProviderConfig(
			"fluence",
			{ failOnError: true, cacheTtlMs: 0 },
			{
				providerId: "fluence",
				modelId: "anthropic/claude-sonnet-5.5",
				apiKey: "fl-test-key",
				knownModels: staticModels,
			},
		);

		expect(resolved?.knownModels?.["anthropic/claude-sonnet-5.5"]).toEqual(
			expect.objectContaining({
				id: "anthropic/claude-sonnet-5.5",
				name: "Anthropic: Claude Sonnet 5.5",
				contextWindow: 1_000_000,
				maxInputTokens: 1_000_000,
				maxTokens: 128_000,
				pricing: {
					input: 0.9,
					output: 4.5,
					cacheRead: 0.09,
					cacheWrite: 1.125,
				},
				capabilities: expect.arrayContaining([
					"streaming",
					"tools",
					"images",
					"prompt-cache",
					"reasoning",
				]),
			}),
		);

		// Genuine user overrides in knownModels still take precedence.
		const resolvedWithOverride = await resolveProviderConfig(
			"fluence",
			{ failOnError: true, cacheTtlMs: 0 },
			{
				providerId: "fluence",
				modelId: "anthropic/claude-sonnet-5.5",
				apiKey: "fl-test-key",
				knownModels: {
					"anthropic/claude-sonnet-5.5": {
						id: "anthropic/claude-sonnet-5.5",
						name: "Custom Sonnet",
						contextWindow: 500_000,
						capabilities: ["streaming", "tools", "reasoning"],
					},
				},
			},
		);
		expect(
			resolvedWithOverride?.knownModels?.["anthropic/claude-sonnet-5.5"],
		).toMatchObject({
			name: "Custom Sonnet",
			contextWindow: 500_000,
		});
	});

	it("throws Fluence HTTP 401 refresh errors when failOnError is true", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => new Response("Unauthorized", { status: 401 })),
		);

		await expect(
			resolveProviderConfig(
				"fluence",
				{ failOnError: true, cacheTtlMs: 0 },
				{
					providerId: "fluence",
					modelId: "anthropic/claude-sonnet-5.5",
					apiKey: "bad-key",
				},
			),
		).rejects.toThrow("Fluence model refresh failed: HTTP 401");
	});

	it("sends Authorization header and honors custom baseUrl when refreshing Fluence models with an API key", async () => {
		const fetchMock = vi.fn(async () =>
			Response.json({
				data: [
					{
						id: "openai/gpt-5",
						name: "OpenAI: GPT-5",
						context_length: 400_000,
						max_output_tokens: 128_000,
						pricing: { input: "1.25", output: "10.0", cache_read: "0.125" },
						protocols: ["chat/completions"],
						tools: true,
						reasoning: true,
					},
				],
			}),
		);
		vi.stubGlobal("fetch", fetchMock);

		const resolved = await resolveProviderConfig(
			"fluence",
			{ failOnError: true, cacheTtlMs: 0 },
			{
				providerId: "fluence",
				modelId: "openai/gpt-5",
				apiKey: "fl-secret-key",
				baseUrl: "https://proxy.fluence.example/v1/",
			},
		);

		expect(fetchMock).toHaveBeenCalledTimes(1);
		const [calledUrl, init] = fetchMock.mock.calls[0] as unknown as [
			string,
			RequestInit,
		];
		expect(calledUrl).toBe("https://proxy.fluence.example/v1/models");
		expect(new Headers(init.headers).get("authorization")).toBe(
			"Bearer fl-secret-key",
		);
		expect(resolved?.knownModels?.["openai/gpt-5"]).toMatchObject({
			contextWindow: 400_000,
			maxTokens: 128_000,
			pricing: { input: 1.25, output: 10, cacheRead: 0.125 },
		});
	});

	it("loads Poolside models from the authenticated models endpoint", async () => {
		const fetchMock = vi.fn(async () => {
			return new Response(
				JSON.stringify({
					data: [
						{
							id: "poolside/laguna-xs.2",
							name: "Poolside: Laguna XS.2",
							description: "Poolside coding model",
							context_length: 131_072,
							max_completion_tokens: 8192,
							supported_features: ["tools", "reasoning"],
							supported_sampling_parameters: ["temperature"],
							input_modalities: ["text"],
							pricing: { prompt: "0", completion: "0" },
						},
					],
				}),
				{
					status: 200,
					headers: { "content-type": "application/json" },
				},
			);
		});
		vi.stubGlobal("fetch", fetchMock);

		const resolved = await resolveProviderConfig(
			"poolside",
			{ failOnError: true, cacheTtlMs: 0 },
			{
				providerId: "poolside",
				modelId: "poolside/laguna-m.1",
				apiKey: "poolside-key",
				baseUrl: "https://inference.poolside.ai/v1",
			},
		);

		expect(fetchMock).toHaveBeenCalledWith(
			"https://inference.poolside.ai/v1/models",
			expect.objectContaining({
				method: "GET",
				headers: expect.objectContaining({
					Authorization: "Bearer poolside-key",
				}),
			}),
		);
		expect(resolved?.knownModels?.["poolside/laguna-xs.2"]).toEqual(
			expect.objectContaining({
				name: "Poolside: Laguna XS.2",
				contextWindow: 131_072,
				maxInputTokens: 131_072,
				maxTokens: 8192,
				capabilities: expect.arrayContaining([
					"streaming",
					"tools",
					"reasoning",
					"temperature",
				]),
				pricing: { input: 0, output: 0 },
				status: "active",
			}),
		);
	});

	it("falls back to /model/info for LiteLLM private models", async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(new Response("no v1 route", { status: 404 }))
			.mockResolvedValueOnce(new Response("no v1 route", { status: 404 }))
			.mockResolvedValueOnce(
				new Response(
					JSON.stringify({
						data: [
							{
								model_name: "private-proxy-model",
								litellm_params: { model: "openai/gpt-4o-mini" },
								model_info: {
									max_output_tokens: 64_000,
									max_input_tokens: 500_000,
									supports_vision: true,
									supports_reasoning: true,
								},
							},
						],
					}),
					{ status: 200, headers: { "content-type": "application/json" } },
				),
			);
		vi.stubGlobal("fetch", fetchMock);

		const resolved = await resolveProviderConfig(
			"litellm",
			{ failOnError: true, cacheTtlMs: 0 },
			{
				providerId: "litellm",
				modelId: "",
				apiKey: "litellm-key",
				baseUrl: "http://localhost:4000/v1/",
			},
		);

		expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
			"http://localhost:4000/v1/model/info",
			"http://localhost:4000/v1/model/info",
			"http://localhost:4000/model/info",
		]);
		expect(resolved?.knownModels?.["openai/gpt-4o-mini"]).toEqual(
			expect.objectContaining({
				name: "private-proxy-model",
				maxTokens: 64_000,
				maxInputTokens: 500_000,
				capabilities: expect.arrayContaining(["images", "reasoning"]),
			}),
		);
		expect(resolved?.knownModels?.["private-proxy-model"]).toEqual(
			expect.objectContaining({
				name: "private-proxy-model",
				maxTokens: 64_000,
				maxInputTokens: 500_000,
				capabilities: expect.arrayContaining(["images", "reasoning"]),
			}),
		);
		expect(Object.keys(resolved?.knownModels ?? {}).sort()).toEqual([
			"openai/gpt-4o-mini",
			"private-proxy-model",
		]);
		expect(resolved?.knownModels?.["gpt-5.4"]).toBeUndefined();
	});

	it("does not treat LiteLLM legacy max_tokens as maxInputTokens when max_output_tokens is present", async () => {
		const fetchMock = vi.fn().mockResolvedValueOnce(
			new Response(
				JSON.stringify({
					data: [
						{
							model_name: "output-only-model",
							litellm_params: { model: "custom/output-only" },
							model_info: {
								max_output_tokens: 8_192,
								max_tokens: 8_192,
							},
						},
						{
							model_name: "legacy-tokens-model",
							litellm_params: { model: "custom/legacy-tokens" },
							model_info: {
								max_tokens: 128_000,
							},
						},
						{
							model_name: "huggingface-null-limits",
							litellm_params: { model: "custom/huggingface-null" },
							model_info: {
								max_tokens: 32_768,
								max_input_tokens: null,
								max_output_tokens: null,
							},
						},
					],
				}),
				{ status: 200, headers: { "content-type": "application/json" } },
			),
		);
		vi.stubGlobal("fetch", fetchMock);

		const resolved = await resolveProviderConfig(
			"litellm",
			{ failOnError: true, cacheTtlMs: 0 },
			{
				providerId: "litellm",
				modelId: "",
				apiKey: "litellm-key",
				baseUrl: "http://localhost:4000/v1/",
			},
		);

		const outputOnly = resolved?.knownModels?.["custom/output-only"];
		expect(outputOnly?.maxTokens).toBe(8_192);
		expect(outputOnly?.maxInputTokens).toBeUndefined();

		const legacyTokens = resolved?.knownModels?.["custom/legacy-tokens"];
		expect(legacyTokens?.maxTokens).toBe(128_000);
		expect(legacyTokens?.maxInputTokens).toBe(128_000);

		const huggingfaceNull = resolved?.knownModels?.["custom/huggingface-null"];
		expect(huggingfaceNull?.maxTokens).toBe(32_768);
		expect(huggingfaceNull?.maxInputTokens).toBe(32_768);
	});

	it("returns an empty authoritative LiteLLM model list without auth", async () => {
		const fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);

		const resolved = await resolveProviderConfig(
			"litellm",
			{ failOnError: true, cacheTtlMs: 0 },
			{
				providerId: "litellm",
				modelId: "",
				baseUrl: "http://localhost:4000/v1/",
			},
		);

		expect(fetchMock).not.toHaveBeenCalled();
		expect(resolved?.knownModels).toEqual({});
		expect(resolved?.knownModels?.["gpt-5.4"]).toBeUndefined();
	});

	it("does not fall back to bundled LiteLLM models when private model fetch fails non-strictly", async () => {
		const fetchMock = vi.fn(
			async () => new Response('{"error":"unauthorized"}', { status: 401 }),
		);
		vi.stubGlobal("fetch", fetchMock);

		const resolved = await resolveProviderConfig(
			"litellm",
			{ failOnError: false, cacheTtlMs: 0 },
			{
				providerId: "litellm",
				modelId: "",
				apiKey: "litellm-key",
				baseUrl: "http://localhost:4000",
			},
		);

		expect(fetchMock).toHaveBeenCalled();
		expect(resolved?.knownModels).toEqual({});
		expect(resolved?.knownModels?.["gpt-5.4"]).toBeUndefined();
	});

	it("reports attempted path, auth header, status, and body for LiteLLM model fetch failures", async () => {
		const fetchMock = vi.fn(
			async () => new Response('{"error":"unauthorized"}', { status: 401 }),
		);
		vi.stubGlobal("fetch", fetchMock);

		await expect(
			resolveProviderConfig(
				"litellm",
				{ failOnError: true, cacheTtlMs: 0 },
				{
					providerId: "litellm",
					modelId: "",
					apiKey: "litellm-key",
					baseUrl: "http://localhost:4000",
				},
			),
		).rejects.toThrow(
			'/model/info (Authorization): HTTP 401: {"error":"unauthorized"}',
		);
	});

	it("derives ChatGPT subscription models from the generated OpenAI catalog", async () => {
		const resolved = await resolveProviderConfig("openai-codex");
		const openAiResolved = await resolveProviderConfig("openai-native");
		const modelIds = Object.keys(resolved?.knownModels ?? {});

		expect(modelIds).toEqual(
			expect.arrayContaining(["gpt-5.5", "gpt-5.6-terra", "gpt-6-astra"]),
		);
		expect(modelIds).not.toContain("gpt-5.5-pro");
		expect(modelIds).not.toContain("gpt-5.1-codex-max");
		expect(modelIds).not.toContain("gpt-5.2-codex");
		expect(modelIds).not.toContain("gpt-5.4");
		expect(modelIds).not.toContain("gpt-5.4-mini");
		expect(modelIds).not.toContain("gpt-5.4-nano");
		expect(modelIds).not.toContain("gpt-5.6");
		expect(modelIds).not.toContain("o3");
		expect(resolved?.knownModels?.["gpt-5.5"]).toEqual(
			expect.objectContaining({
				...openAiResolved?.knownModels?.["gpt-5.5"],
				// ChatGPT/Codex backend caps: 272K input at the 95% effective budget
				maxInputTokens: 272_000 * 0.95,
				contextWindow: 400_000,
				maxTokens: 128_000,
			}),
		);
	});

	it("resolves ChatGPT OAuth models from the filtered catalog", async () => {
		const resolved = await resolveProviderConfig(
			"openai-codex",
			{ cacheTtlMs: 1 },
			{
				providerId: "openai-codex",
				modelId: "gpt-5.6-terra",
				apiKey: "oauth-token",
				accountId: "acct_123",
			},
		);

		expect(Object.keys(resolved?.knownModels ?? {})).toEqual(
			expect.arrayContaining(["gpt-5.6-terra", "gpt-5.6-luna", "gpt-5.5"]),
		);
		expect(resolved?.knownModels?.["gpt-5.6-luna"]).toEqual(
			expect.objectContaining({
				name: "GPT-5.6 Luna",
				// Codex backend caps, scaled to the 95% effective budget
				maxInputTokens: 272_000 * 0.95,
				contextWindow: 400_000,
			}),
		);
		expect(resolved?.knownModels?.["gpt-5.4"]).toBeUndefined();
		expect(resolved?.knownModels?.["gpt-5.4-nano"]).toBeUndefined();
	});
});
