import { getGeneratedModelsForProvider } from "@cline/llms";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	clearLiveModelsCatalogCache,
	clearPrivateModelsCatalogCache,
	getLiveModelsCatalog,
	isPrivateModelCatalogProvider,
	resolveProviderConfig,
} from "./provider-defaults";

afterEach(() => {
	clearLiveModelsCatalogCache();
	clearPrivateModelsCatalogCache();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe("isPrivateModelCatalogProvider", () => {
	it.each([
		"baseten",
		"dothoosh",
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

	it("loads DotHoosh models and per-million prices from the gateway", async () => {
		const fetchMock = vi.fn(async () =>
			Response.json({
				object: "list",
				data: [
					{
						id: "gpt-5",
						context_length: 400_000,
						max_output_tokens: 50_000,
						pricing: { prompt: "0.00000125", completion: "0.00001" },
						supported_parameters: ["tools"],
					},
				],
			}),
		);
		vi.stubGlobal("fetch", fetchMock);

		const resolved = await resolveProviderConfig(
			"dothoosh",
			{ failOnError: true, cacheTtlMs: 0 },
			{
				providerId: "dothoosh",
				modelId: "gpt-5",
				apiKey: "dh-key",
				baseUrl: "https://gateway.dothoosh.com/v1",
			},
		);

		expect(fetchMock).toHaveBeenCalledWith(
			"https://gateway.dothoosh.com/v1/models",
			expect.objectContaining({
				headers: expect.objectContaining({ Authorization: "Bearer dh-key" }),
			}),
		);
		expect(resolved?.knownModels?.["gpt-5"]).toEqual(
			expect.objectContaining({
				contextWindow: 400_000,
				maxTokens: 50_000,
				pricing: { input: 1.25, output: 10 },
			}),
		);
	});

	it.each([
		["no trailing slash", "https://gateway.dothoosh.com/v1"],
		["one trailing slash", "https://gateway.dothoosh.com/v1/"],
		["several trailing slashes", "https://gateway.dothoosh.com/v1///"],
	])("builds the DotHoosh listing URL from a base URL with %s", async (_name, baseUrl) => {
		const fetchMock = vi.fn(async () =>
			Response.json({ data: [{ id: "gpt-5" }] }),
		);
		vi.stubGlobal("fetch", fetchMock);

		await resolveProviderConfig(
			"dothoosh",
			{ failOnError: true, cacheTtlMs: 0 },
			{ providerId: "dothoosh", modelId: "gpt-5", apiKey: "dh-key", baseUrl },
		);

		expect(fetchMock).toHaveBeenCalledWith(
			"https://gateway.dothoosh.com/v1/models",
			expect.anything(),
		);
	});

	it("trims DotHoosh base URL slashes in linear time on adversarial input", async () => {
		// A regex such as /\/+$/ backtracks quadratically on a long run of
		// slashes that is not at the end of the string (CodeQL js/polynomial-redos).
		const baseUrl = `https://gateway.dothoosh.com/v1${"/".repeat(50_000)}x`;
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => Response.json({ data: [{ id: "gpt-5" }] })),
		);

		const startedAt = performance.now();
		await resolveProviderConfig(
			"dothoosh",
			{ failOnError: true, cacheTtlMs: 0 },
			{ providerId: "dothoosh", modelId: "gpt-5", apiKey: "dh-key", baseUrl },
		);

		expect(performance.now() - startedAt).toBeLessThan(500);
	});

	it("derives the default DotHoosh model from the live listing", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () =>
				Response.json({
					data: [
						{
							id: "retired",
							status: "deprecated",
							supported_parameters: ["tools"],
						},
						{ id: "live-first", supported_parameters: ["tools"] },
						{ id: "live-second", supported_parameters: ["tools"] },
					],
				}),
			),
		);
		const resolved = await resolveProviderConfig(
			"dothoosh",
			{ failOnError: true, cacheTtlMs: 0 },
			{
				providerId: "dothoosh",
				modelId: "default",
				apiKey: "dh-key",
				baseUrl: "https://gateway.dothoosh.com/v1",
			},
		);
		expect(resolved?.modelId).toBe("live-first");
		expect(Object.keys(resolved?.knownModels ?? {})).toContain("live-first");
	});

	it("keeps the bundled DotHoosh default while the live listing serves it", async () => {
		// Without a key there is no live fetch, so this is the bundled default.
		const bundledDefault = (await resolveProviderConfig("dothoosh"))?.modelId;
		expect(bundledDefault).toBeTruthy();
		vi.stubGlobal(
			"fetch",
			vi.fn(async () =>
				Response.json({
					data: [
						{ id: "live-first", supported_parameters: ["tools"] },
						{ id: bundledDefault, supported_parameters: ["tools"] },
					],
				}),
			),
		);
		const resolved = await resolveProviderConfig(
			"dothoosh",
			{ failOnError: true, cacheTtlMs: 0 },
			{
				providerId: "dothoosh",
				modelId: "default",
				apiKey: "dh-key",
				baseUrl: "https://gateway.dothoosh.com/v1",
			},
		);
		expect(resolved?.modelId).toBe(bundledDefault);
	});

	it("surfaces a failed DotHoosh refresh instead of an empty list", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => new Response("nope", { status: 503 })),
		);
		await expect(
			resolveProviderConfig(
				"dothoosh",
				{ failOnError: true, cacheTtlMs: 0 },
				{ providerId: "dothoosh", modelId: "x", apiKey: "k" },
			),
		).rejects.toThrow(/DotHoosh model refresh failed: HTTP 503/);
	});

	describe("DotHoosh listing validation", () => {
		const dothooshConfig = {
			providerId: "dothoosh" as const,
			modelId: "x",
			apiKey: "dh-key",
			baseUrl: "https://gateway.dothoosh.com/v1",
		};
		const resolveStrict = () =>
			resolveProviderConfig(
				"dothoosh",
				{ failOnError: true, cacheTtlMs: 0 },
				dothooshConfig,
			);

		it.each([
			["an error envelope", { error: { message: "upstream down" } }],
			["a null body", null],
			["a data field that is not a list", { data: "nope" }],
			["an empty data list", { object: "list", data: [] }],
			["entries that all lack an id", { data: [{ id: " " }, {}, null] }],
		])("treats %s as a failed refresh, never as an empty catalog", async (_name, body) => {
			vi.stubGlobal(
				"fetch",
				vi.fn(async () => Response.json(body)),
			);
			await expect(resolveStrict()).rejects.toThrow(
				/DotHoosh model refresh failed/,
			);
		});

		it("treats a non-JSON body as a failed refresh", async () => {
			vi.stubGlobal(
				"fetch",
				vi.fn(async () => new Response("<html>bad gateway</html>")),
			);
			await expect(resolveStrict()).rejects.toThrow(
				/DotHoosh model refresh failed/,
			);
		});

		it("does not cache a malformed listing as the catalog", async () => {
			const fetchMock = vi
				.fn()
				.mockResolvedValueOnce(Response.json({ error: "boom" }))
				.mockResolvedValueOnce(
					Response.json({ data: [{ id: "gpt-5", context_length: 400_000 }] }),
				);
			vi.stubGlobal("fetch", fetchMock);
			const config = { failOnError: false, cacheTtlMs: 60_000 };
			const first = await resolveProviderConfig(
				"dothoosh",
				config,
				dothooshConfig,
			);
			expect(first?.knownModels?.["gpt-5"]).toBeUndefined();
			const second = await resolveProviderConfig(
				"dothoosh",
				config,
				dothooshConfig,
			);
			expect(second?.knownModels?.["gpt-5"]).toBeDefined();
			expect(fetchMock).toHaveBeenCalledTimes(2);
		});

		it("keeps the live context window, caps and base prices through the merge", async () => {
			vi.stubGlobal(
				"fetch",
				vi.fn(async () =>
					Response.json({
						data: [
							{
								id: "claude-haiku-5-5",
								context_length: 1_000_000,
								max_output_tokens: 64_000,
								pricing: { prompt: "0.000001", completion: "0.000005" },
								pricing_tiers: [
									{
										above_input_tokens: 100_000,
										pricing: { prompt: "0.000002", completion: "0.00001" },
									},
								],
							},
						],
					}),
				),
			);
			const resolved = await resolveStrict();
			const model = resolved?.knownModels?.["claude-haiku-5-5"];
			expect(model?.contextWindow).toBe(1_000_000);
			expect(model?.maxInputTokens).toBe(1_000_000);
			expect(model?.maxTokens).toBe(64_000);
			// Cline prices have no tier slot: the base (lowest) tier stays, a
			// higher tier never overwrites it.
			expect(model?.pricing).toEqual({ input: 1, output: 5 });
		});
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