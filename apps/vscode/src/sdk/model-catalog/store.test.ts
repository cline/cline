import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { readModelsFileSync, resolveModelsRegistryPath, syncStoredProviderRegistration, writeModelsFileSync } from "@cline/core"
import { type ApiConfiguration, type ModelInfo, openAiModelInfoSafeDefaults } from "@shared/api"
import { ApiFormat, CommitModelSelectionRequest } from "@shared/proto/cline/models"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { ProviderCatalog, ProviderConfigChange } from "./contracts"
import { parseProviderId } from "./provider-id"

const mocks = vi.hoisted(() => {
	type MockApiConfiguration = ApiConfiguration & { planActSeparateModelsSetting?: boolean }
	let apiConfiguration: MockApiConfiguration = {}
	let providerSettingsById: Record<string, Record<string, unknown>> = {}
	let generatedModelsByProvider: Record<string, Record<string, ModelInfo>> = {}
	let modelsFile: { version: 1; providers: Record<string, { models?: Record<string, Record<string, unknown>> }> } = {
		version: 1,
		providers: {},
	}
	const saveProviderSettings = vi.fn(
		(settings: Record<string, unknown>, _options?: { setLastUsed?: boolean; tokenSource?: string }) => {
			const provider = settings.provider
			if (typeof provider !== "string") {
				throw new Error("provider is required")
			}
			providerSettingsById[provider] = { ...settings }
			return { version: 1, providers: {} }
		},
	)

	return {
		reset(): void {
			apiConfiguration = {}
			providerSettingsById = {}
			generatedModelsByProvider = {}
			modelsFile = { version: 1, providers: {} }
			saveProviderSettings.mockClear()
		},
		setApiConfiguration(value: MockApiConfiguration): void {
			apiConfiguration = { ...value }
		},
		setProviderSettings(value: Record<string, Record<string, unknown>>): void {
			providerSettingsById = { ...value }
		},
		setGeneratedModels(providerId: string, models: Record<string, ModelInfo>): void {
			generatedModelsByProvider = { ...generatedModelsByProvider, [providerId]: models }
		},
		getGeneratedModels(providerId: string): Record<string, ModelInfo> {
			return generatedModelsByProvider[providerId] ?? {}
		},
		getSavedProviderSettings(providerId: string): Record<string, unknown> | undefined {
			return providerSettingsById[providerId]
		},
		getApiConfiguration(): MockApiConfiguration {
			return { ...apiConfiguration }
		},
		getSaveProviderSettingsMock(): typeof saveProviderSettings {
			return saveProviderSettings
		},
		getModelsFile() {
			return modelsFile
		},
		setModelsFile(value: typeof modelsFile): void {
			modelsFile = value
		},
		getStateManager() {
			return {
				getApiConfiguration: () => ({ ...apiConfiguration }),
				getGlobalSettingsKey: (key: keyof MockApiConfiguration) => apiConfiguration[key],
				setSecret: (key: keyof MockApiConfiguration, value: unknown) => {
					apiConfiguration = { ...apiConfiguration, [key]: value }
				},
				setGlobalState: (key: keyof MockApiConfiguration, value: unknown) => {
					apiConfiguration = { ...apiConfiguration, [key]: value }
				},
				setGlobalStateBatch: (updates: MockApiConfiguration) => {
					apiConfiguration = { ...apiConfiguration, ...updates }
				},
			}
		},
		getProviderSettingsManager() {
			return {
				getProviderSettings: (providerId: string) => providerSettingsById[providerId],
				saveProviderSettings,
			}
		},
	}
})

vi.mock("@/core/storage/StateManager", () => ({
	StateManager: { get: mocks.getStateManager },
}))

vi.mock("../provider-migration", () => ({
	getProviderSettingsManager: mocks.getProviderSettingsManager,
}))

vi.mock("@cline/core", () => ({
	isPrivateModelCatalogProvider: (providerId: string) => ["baseten", "hicap", "litellm", "poolside"].includes(providerId),
	syncStoredProviderRegistration: vi.fn(),
	readModelsFileSync: vi.fn(() => mocks.getModelsFile()),
	resolveModelsRegistryPath: vi.fn(() => "/tmp/models.json"),
	writeModelsFileSync: vi.fn((_filePath: string, state: ReturnType<typeof mocks.getModelsFile>) => mocks.setModelsFile(state)),
}))

vi.mock("@cline/llms", () => ({
	getGeneratedModelsForProvider: vi.fn((providerId: string) => mocks.getGeneratedModels(providerId)),
	MODEL_COLLECTIONS_BY_PROVIDER_ID: {},
}))

const modelInfoA: ModelInfo = {
	name: "Model A",
	contextWindow: 128_000,
	maxTokens: 8_192,
	supportsPromptCache: true,
	apiFormat: ApiFormat.OPENAI_RESPONSES,
}

const modelInfoB: ModelInfo = {
	name: "Model B",
	contextWindow: 64_000,
	maxTokens: 4_096,
	supportsPromptCache: false,
}

function selectionFromModelInfo(providerId: ReturnType<typeof parseProviderId>, modelId: string, modelInfo: ModelInfo) {
	const capabilities: string[] = []
	if (modelInfo.supportsPromptCache) capabilities.push("prompt-cache")
	if (modelInfo.supportsImages) capabilities.push("images")
	if (modelInfo.supportsReasoning) capabilities.push("reasoning")
	return {
		providerId,
		modelId,
		overrides: {
			name: modelInfo.name,
			contextWindow: modelInfo.contextWindow,
			maxTokens: modelInfo.maxTokens,
			...(modelInfo.apiFormat !== undefined ? { apiFormat: modelInfo.apiFormat } : {}),
			...(capabilities.length > 0 ? { capabilities } : {}),
		},
	}
}

function expectResolvedSelection(
	actual: unknown,
	selection: ReturnType<typeof selectionFromModelInfo>,
	modelInfo: ModelInfo,
): void {
	expect(actual).toMatchObject({
		providerId: selection.providerId,
		modelId: selection.modelId,
		overrides: selection.overrides,
		modelInfo,
	})
}

describe("createProviderConfigStore", () => {
	beforeEach(() => {
		mocks.reset()
		vi.clearAllMocks()
		vi.resetModules()
	})

	it("round-trips write then read with fresh structurally equal objects", async () => {
		const { createProviderConfigStore } = await import("./store")
		const store = createProviderConfigStore()
		const providerId = parseProviderId("deepseek")

		const written = store.write(providerId, { apiKey: "deepseek-key" })
		const firstRead = store.read(providerId)
		const secondRead = store.read(providerId)

		expect(written).toEqual({ providerId, apiKey: "deepseek-key" })
		expect(firstRead).toEqual(written)
		expect(secondRead).toEqual(firstRead)
		expect(secondRead).not.toBe(firstRead)
	})

	it("clears string fields from providers.json when they are written as empty strings", async () => {
		const { createProviderConfigStore } = await import("./store")
		mocks.setProviderSettings({ gemini: { provider: "gemini", apiKey: "existing-key", baseUrl: "https://custom.example" } })
		mocks.setApiConfiguration({ geminiApiKey: "existing-key", geminiBaseUrl: "https://custom.example" })
		const store = createProviderConfigStore()
		const providerId = parseProviderId("gemini")

		store.write(providerId, { baseUrl: "" })

		expect(mocks.getSavedProviderSettings("gemini")).toEqual({ provider: "gemini", apiKey: "existing-key" })
		expect(store.read(providerId).baseUrl).toBeUndefined()
	})

	// Pasted API keys can carry invisible clipboard artifacts (surrounding
	// whitespace, newlines, zero-width characters). The masked key field hides
	// them from the user and the provider rejects the key with a 401 that
	// looks identical to a genuinely wrong key, so the write boundary must
	// strip them before the value reaches either backing store.
	it("sanitizes pasted API keys before writing to both stores", async () => {
		const { createProviderConfigStore } = await import("./store")
		const store = createProviderConfigStore()
		const providerId = parseProviderId("mistral")

		store.write(providerId, { apiKey: " \u200b\ufeffmistral-key\u200d \n" })

		expect(mocks.getApiConfiguration().mistralApiKey).toBe("mistral-key")
		expect(mocks.getSavedProviderSettings("mistral")).toEqual({ provider: "mistral", apiKey: "mistral-key" })
		expect(store.read(providerId).apiKey).toBe("mistral-key")
	})

	it("treats a whitespace-only API key as a clear", async () => {
		const { createProviderConfigStore } = await import("./store")
		mocks.setProviderSettings({ mistral: { provider: "mistral", apiKey: "existing-key" } })
		mocks.setApiConfiguration({ mistralApiKey: "existing-key" })
		const store = createProviderConfigStore()
		const providerId = parseProviderId("mistral")

		store.write(providerId, { apiKey: " \n " })

		expect(mocks.getApiConfiguration().mistralApiKey).toBeUndefined()
		expect(mocks.getSavedProviderSettings("mistral")).toEqual({ provider: "mistral" })
		expect(store.read(providerId).apiKey).toBeUndefined()
	})

	// Credential edits in the settings UI must leave the migration label behind.
	// The SDK manager inherits the previous entry's tokenSource when the caller
	// passes none, so a migrated Bedrock entry stayed "migration" after every
	// later GUI save even once the user had re-entered the AWS profile by hand.
	it("marks the entry as manual when a GUI patch touches credentials", async () => {
		const { createProviderConfigStore } = await import("./store")
		mocks.setProviderSettings({ bedrock: { provider: "bedrock", aws: { authentication: "profile" } } })
		const store = createProviderConfigStore()
		const providerId = parseProviderId("bedrock")

		store.write(providerId, { aws: { profile: "my-profile" } })

		expect(mocks.getSavedProviderSettings("bedrock")).toMatchObject({ aws: { profile: "my-profile" } })
		expect(mocks.getSaveProviderSettingsMock().mock.calls.at(-1)?.[1]).toMatchObject({ tokenSource: "manual" })
	})

	it("marks the entry as manual when a GUI patch edits custom headers", async () => {
		// OpenAI-compatible endpoints often carry the credential in a header
		// rather than apiKey, so a header edit is a credential edit.
		const { createProviderConfigStore } = await import("./store")
		mocks.setProviderSettings({
			"openai-compatible": { provider: "openai-compatible", baseUrl: "https://llm.example.com/v1" },
		})
		const store = createProviderConfigStore()
		const providerId = parseProviderId("openai")

		store.write(providerId, { headers: { Authorization: "Bearer manual-token" } })

		expect(mocks.getSavedProviderSettings("openai-compatible")).toMatchObject({
			headers: { Authorization: "Bearer manual-token" },
		})
		expect(mocks.getSaveProviderSettingsMock().mock.calls.at(-1)?.[1]).toMatchObject({ tokenSource: "manual" })
	})

	it("keeps the inherited tokenSource when an AWS patch only changes non-credential settings", async () => {
		const { createProviderConfigStore } = await import("./store")
		mocks.setProviderSettings({ bedrock: { provider: "bedrock", aws: { authentication: "profile", profile: "work" } } })
		const store = createProviderConfigStore()
		const providerId = parseProviderId("bedrock")

		store.write(providerId, {
			aws: { useCrossRegionInference: true, usePromptCache: false, endpoint: "https://vpce.example" },
		})

		expect(mocks.getSavedProviderSettings("bedrock")).toMatchObject({
			aws: { authentication: "profile", profile: "work", useCrossRegionInference: true },
		})
		expect(mocks.getSaveProviderSettingsMock().mock.calls.at(-1)?.[1]?.tokenSource).toBeUndefined()
	})

	it("keeps the inherited tokenSource when a GUI patch has no credential fields", async () => {
		const { createProviderConfigStore } = await import("./store")
		mocks.setProviderSettings({ bedrock: { provider: "bedrock", aws: { authentication: "profile" } } })
		const store = createProviderConfigStore()
		const providerId = parseProviderId("bedrock")

		store.write(providerId, { contextWindow: 200_000 })

		expect(mocks.getSaveProviderSettingsMock().mock.calls.at(-1)?.[1]?.tokenSource).toBeUndefined()
	})

	// Changing the regional API line in the settings UI goes through
	// store.write. It must land in providers.json (the CLI and desktop app
	// bake the regional base URL from its stored apiLine) AND mirror to the
	// legacy state key (the VS Code session factory's resolveApiLine reads
	// legacy state first).
	it.each([
		["qwen", "qwenApiLine"],
		["moonshot", "moonshotApiLine"],
	] as const)("mirrors %s apiLine writes to both providers.json and the legacy state key", async (provider, legacyKey) => {
		const { createProviderConfigStore } = await import("./store")
		const store = createProviderConfigStore()
		const providerId = parseProviderId(provider)

		store.write(providerId, { apiLine: "china" })

		expect(mocks.getSavedProviderSettings(provider)).toMatchObject({ provider, apiLine: "china" })
		expect(mocks.getApiConfiguration()[legacyKey]).toBe("china")
		expect(store.read(providerId).apiLine).toBe("china")
	})

	it("round-trips commitSelection then readSelection for provider-specific model info", async () => {
		const { createProviderConfigStore } = await import("./store")
		const store = createProviderConfigStore()
		const providerId = parseProviderId("openrouter")
		const selection = selectionFromModelInfo(providerId, "anthropic/claude-sonnet-4", modelInfoA)

		store.commitSelection(providerId, "act", selection)

		expectResolvedSelection(store.readSelection(providerId, "act"), selection, modelInfoA)
		expect(mocks.getModelsFile().providers.openrouter?.models?.["anthropic/claude-sonnet-4"]).toMatchObject({
			name: "Model A",
			contextWindow: 128_000,
			maxTokens: 8_192,
			apiFormat: "openai-responses",
			capabilities: ["prompt-cache"],
		})
	})

	it("persists host catalog metadata for a dynamic LiteLLM model without turning it into an override", async () => {
		const { createProviderConfigStore } = await import("./store")
		const store = createProviderConfigStore()
		const providerId = parseProviderId("litellm")
		const modelId = "openai/grok-4.6"
		const liveModelInfo: ModelInfo = {
			name: "xai/grok-4.6",
			contextWindow: 500_000,
			maxInputTokens: 500_000,
			maxTokens: 64_000,
			supportsPromptCache: false,
			supportsReasoning: true,
		}

		store.commitSelection(providerId, "act", { providerId, modelId }, liveModelInfo)

		expect(mocks.getApiConfiguration().actModeLiteLlmModelInfo).toEqual(liveModelInfo)
		expect(store.readSelection(providerId, "act")).toMatchObject({
			providerId,
			modelId,
			overrides: undefined,
			modelInfoSource: "state",
			baseModelInfo: liveModelInfo,
			modelInfo: liveModelInfo,
		})
		expect(mocks.getModelsFile().providers.litellm?.models?.[modelId]).toBeUndefined()
	})

	it.each([
		["litellm", "actModeLiteLlmModelInfo"],
		["baseten", "actModeBasetenModelInfo"],
		["hicap", "actModeHicapModelInfo"],
	] as const)("keeps a persisted %s private-catalog snapshot authoritative after reload", async (provider, modelInfoKey) => {
		const { createProviderConfigStore } = await import("./store")
		const store = createProviderConfigStore()
		const providerId = parseProviderId(provider)
		const modelId = "shared-private-model"
		const staticModelInfo: ModelInfo = {
			name: "SDK fallback model",
			contextWindow: 128_000,
			maxInputTokens: 128_000,
			maxTokens: 16_384,
			supportsPromptCache: true,
		}
		const liveModelInfo: ModelInfo = {
			name: "Private endpoint deployment",
			contextWindow: 500_000,
			maxInputTokens: 500_000,
			maxTokens: 64_000,
			supportsPromptCache: false,
		}
		mocks.setGeneratedModels(provider, { [modelId]: staticModelInfo })

		store.commitSelection(providerId, "act", { providerId, modelId }, liveModelInfo)

		expect(mocks.getApiConfiguration()[modelInfoKey]).toEqual(liveModelInfo)

		// A window reload clears the in-process catalog and selection envelope;
		// the durable provider snapshot must still beat the same-id static entry.
		vi.resetModules()
		const { createProviderConfigStore: createReloadedStore } = await import("./store")
		expect(createReloadedStore().readSelection(providerId, "act")).toMatchObject({
			modelInfoSource: "state",
			baseModelInfo: liveModelInfo,
			modelInfo: liveModelInfo,
		})
	})

	it("lets a public catalog update supersede an older persisted snapshot after reload", async () => {
		const { createProviderConfigStore } = await import("./store")
		const store = createProviderConfigStore()
		const providerId = parseProviderId("openrouter")
		const modelId = "shared-public-model"
		const refreshedModelInfo: ModelInfo = {
			name: "Refreshed public catalog model",
			contextWindow: 256_000,
			maxTokens: 32_000,
			supportsPromptCache: true,
		}
		const selectedModelInfo: ModelInfo = {
			name: "Catalog model at selection time",
			contextWindow: 128_000,
			maxTokens: 16_000,
			supportsPromptCache: false,
		}

		store.commitSelection(providerId, "act", { providerId, modelId }, selectedModelInfo)
		mocks.setGeneratedModels("openrouter", { [modelId]: refreshedModelInfo })

		vi.resetModules()
		const { createProviderConfigStore: createReloadedStore } = await import("./store")
		expect(createReloadedStore().readSelection(providerId, "act")).toMatchObject({
			modelInfoSource: "catalog",
			baseModelInfo: refreshedModelInfo,
			modelInfo: refreshedModelInfo,
		})
	})

	it("keeps a LiteLLM max-input override ahead of cached catalog metadata without baking it into the base", async () => {
		const { createProviderConfigStore } = await import("./store")
		const store = createProviderConfigStore()
		const providerId = parseProviderId("litellm")
		const modelId = "openai/grok-4.6"
		const liveModelInfo: ModelInfo = {
			name: "xai/grok-4.6",
			contextWindow: 500_000,
			maxInputTokens: 500_000,
			maxTokens: 64_000,
			supportsPromptCache: false,
		}

		store.commitSelection(providerId, "act", { providerId, modelId, overrides: { maxInputTokens: 300_000 } }, liveModelInfo)

		expect(mocks.getApiConfiguration().actModeLiteLlmModelInfo).toEqual(liveModelInfo)
		expect(store.readSelection(providerId, "act")).toMatchObject({
			baseModelInfo: liveModelInfo,
			overrides: { maxInputTokens: 300_000 },
			modelInfo: { maxInputTokens: 300_000 },
		})
	})

	it("does not fabricate maxInputTokens or a metadata snapshot when a dynamic model has no catalog metadata", async () => {
		const { createProviderConfigStore } = await import("./store")
		const store = createProviderConfigStore()
		const providerId = parseProviderId("litellm")
		const modelId = "custom/no-metadata"

		store.commitSelection(providerId, "act", { providerId, modelId })

		expect(mocks.getApiConfiguration()).toMatchObject({ actModeLiteLlmModelId: modelId })
		expect(mocks.getApiConfiguration().actModeLiteLlmModelInfo).toBeUndefined()
		const resolved = store.readSelection(providerId, "act")
		expect(resolved?.modelInfoSource).toBe("fallback")
		expect(resolved?.modelInfo.maxInputTokens).toBeUndefined()
		expect(mocks.getModelsFile().providers.litellm?.models?.[modelId]).toBeUndefined()
	})

	it("round-trips generic provider selections using the in-process modelInfo envelope", async () => {
		const { createProviderConfigStore } = await import("./store")
		const store = createProviderConfigStore()
		const providerId = parseProviderId("deepseek")
		const selection = selectionFromModelInfo(providerId, "deepseek-v4-pro", modelInfoA)

		store.commitSelection(providerId, "act", selection)

		expectResolvedSelection(store.readSelection(providerId, "act"), selection, modelInfoA)
	})

	it("hydrates a generic provider selection from providers.json after reload", async () => {
		const { createProviderConfigStore } = await import("./store")
		mocks.setProviderSettings({ zai: { provider: "zai", model: "manual-zai-model" } })
		const store = createProviderConfigStore()
		const providerId = parseProviderId("zai")

		expect(store.readSelection(providerId, "act")).toEqual({
			providerId,
			modelId: "manual-zai-model",
			modelInfoSource: "fallback",
			baseModelInfo: expect.objectContaining({ name: "manual-zai-model" }),
			modelInfo: expect.objectContaining({
				name: "manual-zai-model",
				supportsPromptCache: false,
			}),
		})
	})

	it("does not combine a generic provider's remembered model info with another provider's active model id", async () => {
		const { createProviderConfigStore } = await import("./store")
		const store = createProviderConfigStore()
		const geminiProviderId = parseProviderId("gemini")
		const deepSeekProviderId = parseProviderId("deepseek")
		const geminiSelection = selectionFromModelInfo(geminiProviderId, "gemini-3.1-pro-preview", modelInfoA)
		const deepSeekSelection = selectionFromModelInfo(deepSeekProviderId, "deepseek-v4-pro", modelInfoB)

		store.commitSelection(geminiProviderId, "act", geminiSelection)
		store.commitSelection(deepSeekProviderId, "act", deepSeekSelection)

		expectResolvedSelection(store.readSelection(geminiProviderId, "act"), geminiSelection, modelInfoA)
		expectResolvedSelection(store.readSelection(deepSeekProviderId, "act"), deepSeekSelection, modelInfoB)
	})

	it("handles normalized nousResearch provider casing for writes and selections", async () => {
		const { createProviderConfigStore } = await import("./store")
		const store = createProviderConfigStore()
		const providerId = parseProviderId("nousResearch")
		const selection = selectionFromModelInfo(providerId, "nousresearch/hermes-4-70b", modelInfoA)

		const written = store.write(providerId, { apiKey: "nous-key" })
		store.commitSelection(providerId, "act", selection)

		expect(written).toEqual({ providerId, apiKey: "nous-key" })
		expectResolvedSelection(store.readSelection(providerId, "act"), selection, modelInfoA)
		expect(mocks.getSavedProviderSettings("nousResearch")).toMatchObject({
			provider: "nousResearch",
			apiKey: "nous-key",
			model: "nousresearch/hermes-4-70b",
		})
	})

	it("reads migrated OpenAI Compatible settings from the SDK provider id", async () => {
		const { createProviderConfigStore } = await import("./store")
		mocks.setProviderSettings({
			"openai-compatible": {
				provider: "openai-compatible",
				apiKey: "migrated-openai-compatible-key",
				baseUrl: "https://gateway.example.invalid/v1",
				headers: { "X-Test": "legacy-header" },
			},
		})
		const store = createProviderConfigStore()
		const providerId = parseProviderId("openai")

		expect(store.read(providerId)).toEqual({
			providerId,
			apiKey: "migrated-openai-compatible-key",
			baseUrl: "https://gateway.example.invalid/v1",
			headers: { "X-Test": "legacy-header" },
		})
	})

	it("writes OpenAI Compatible settings under the SDK provider id", async () => {
		const { createProviderConfigStore } = await import("./store")
		const store = createProviderConfigStore()
		const providerId = parseProviderId("openai")

		store.write(providerId, {
			apiKey: "openai-compatible-key",
			baseUrl: "https://gateway.example.invalid/v1",
		})

		expect(mocks.getSavedProviderSettings("openai")).toBeUndefined()
		expect(mocks.getSavedProviderSettings("openai-compatible")).toMatchObject({
			provider: "openai-compatible",
			apiKey: "openai-compatible-key",
			baseUrl: "https://gateway.example.invalid/v1",
		})
	})

	it("lazily migrates meaningful legacy custom-model metadata once", async () => {
		const legacyModelInfo = {
			name: "Legacy Custom",
			maxTokens: 4_096,
			contextWindow: 64_000,
			supportsImages: false,
			supportsPromptCache: true,
			supportsReasoning: true,
			inputPrice: 1,
			outputPrice: 2,
			cacheReadsPrice: 0.25,
			cacheWritesPrice: 0.5,
			temperature: 0.3,
			apiFormat: ApiFormat.OPENAI_RESPONSES,
		}
		mocks.setApiConfiguration({
			actModeOpenAiModelId: "legacy-custom",
			actModeOpenAiModelInfo: legacyModelInfo,
		})
		const { createProviderConfigStore } = await import("./store")
		const store = createProviderConfigStore()
		const providerId = parseProviderId("openai")

		const first = store.readSelection(providerId, "act")
		const second = store.readSelection(providerId, "act")

		expect(mocks.getModelsFile().providers["openai-compatible"]?.models?.["legacy-custom"]).toEqual({
			name: "Legacy Custom",
			maxTokens: 4_096,
			contextWindow: 64_000,
			// "tools" must always ride along: legacy ModelInfo carries no
			// tool-calling boolean, and a persisted capability list without
			// "tools" reads as authoritative "cannot call tools" to the SDK
			// runtime (#13463).
			capabilities: ["tools", "prompt-cache"],
			supportsVision: false,
			supportsReasoning: true,
			inputPrice: 1,
			outputPrice: 2,
			cacheReadsPrice: 0.25,
			cacheWritesPrice: 0.5,
			temperature: 0.3,
			apiFormat: "openai-responses",
		})
		expect(first?.overrides).toEqual(second?.overrides)
		expect(first?.modelInfo).toMatchObject({
			name: "Legacy Custom",
			maxTokens: 4_096,
			contextWindow: 64_000,
			supportsImages: false,
			supportsPromptCache: true,
			supportsReasoning: true,
			inputPrice: 1,
			outputPrice: 2,
			cacheReadsPrice: 0.25,
			cacheWritesPrice: 0.5,
			temperature: 0.3,
			apiFormat: ApiFormat.OPENAI_RESPONSES,
		})
		expect(syncStoredProviderRegistration).toHaveBeenCalledTimes(1)
	})

	it("does not create migration noise for legacy safe defaults", async () => {
		mocks.setApiConfiguration({
			actModeOpenAiModelId: "default-custom",
			actModeOpenAiModelInfo: { ...openAiModelInfoSafeDefaults, name: "default-custom" },
		})
		const { createProviderConfigStore } = await import("./store")
		const store = createProviderConfigStore()
		const providerId = parseProviderId("openai")

		const first = store.readSelection(providerId, "act")
		const second = store.readSelection(providerId, "act")

		expect(mocks.getModelsFile().providers["openai-compatible"]?.models?.["default-custom"]).toBeUndefined()
		expect(first?.overrides).toBeUndefined()
		expect(second?.overrides).toBeUndefined()
		expect(first?.modelInfo).toMatchObject({ contextWindow: 128_000, supportsImages: true, temperature: 0 })
		expect(first?.modelInfo.maxTokens).toBeUndefined()
		expect(syncStoredProviderRegistration).not.toHaveBeenCalled()
	})

	it("never overwrites an existing models.json entry during migration", async () => {
		mocks.setModelsFile({
			version: 1,
			providers: {
				"openai-compatible": { models: { "existing-custom": { temperature: 0.7 } } },
			},
		})
		mocks.setApiConfiguration({
			actModeOpenAiModelId: "existing-custom",
			actModeOpenAiModelInfo: { ...openAiModelInfoSafeDefaults, temperature: 0.2 },
		})
		const { createProviderConfigStore } = await import("./store")
		const store = createProviderConfigStore()
		const providerId = parseProviderId("openai")

		const selection = store.readSelection(providerId, "act")

		expect(mocks.getModelsFile().providers["openai-compatible"]?.models?.["existing-custom"]).toEqual({
			temperature: 0.7,
		})
		expect(selection?.overrides).toEqual({ temperature: 0.7 })
		expect(selection?.modelInfo.temperature).toBe(0.7)
		expect(syncStoredProviderRegistration).not.toHaveBeenCalled()
	})

	it("does not migrate stale legacy snapshots for catalog-known models", async () => {
		mocks.setGeneratedModels("openai-compatible", {
			"known-model": {
				name: "Current Catalog Model",
				contextWindow: 256_000,
				supportsPromptCache: false,
				temperature: 0.1,
			},
		})
		mocks.setApiConfiguration({
			actModeOpenAiModelId: "known-model",
			actModeOpenAiModelInfo: {
				name: "Stale Catalog Model",
				contextWindow: 32_000,
				supportsPromptCache: false,
				temperature: 0.9,
			},
		})
		const { createProviderConfigStore } = await import("./store")
		const store = createProviderConfigStore()
		const providerId = parseProviderId("openai")

		const selection = store.readSelection(providerId, "act")

		expect(mocks.getModelsFile().providers["openai-compatible"]?.models?.["known-model"]).toBeUndefined()
		expect(selection?.overrides).toBeUndefined()
		expect(selection?.modelInfo).toMatchObject({
			name: "Current Catalog Model",
			contextWindow: 256_000,
			temperature: 0.1,
		})
		expect(syncStoredProviderRegistration).not.toHaveBeenCalled()
	})

	it("migrates separate Plan and Act legacy custom models independently", async () => {
		mocks.setApiConfiguration({
			planActSeparateModelsSetting: true,
			planModeOpenAiModelId: "legacy-plan",
			planModeOpenAiModelInfo: {
				...openAiModelInfoSafeDefaults,
				contextWindow: 64_000,
				apiFormat: ApiFormat.OPENAI_RESPONSES,
			},
			actModeOpenAiModelId: "legacy-act",
			actModeOpenAiModelInfo: {
				...openAiModelInfoSafeDefaults,
				maxTokens: 2_048,
			},
		})
		const { createProviderConfigStore } = await import("./store")
		const store = createProviderConfigStore()
		const providerId = parseProviderId("openai")

		const plan = store.readSelection(providerId, "plan")
		const act = store.readSelection(providerId, "act")
		store.readSelection(providerId, "plan")
		store.readSelection(providerId, "act")

		expect(mocks.getModelsFile().providers["openai-compatible"]?.models).toMatchObject({
			"legacy-plan": { contextWindow: 64_000, apiFormat: "openai-responses" },
			"legacy-act": { maxTokens: 2_048 },
		})
		expect(plan?.modelInfo).toMatchObject({ contextWindow: 64_000, apiFormat: ApiFormat.OPENAI_RESPONSES })
		expect(act?.modelInfo).toMatchObject({ maxTokens: 2_048 })
		expect(syncStoredProviderRegistration).toHaveBeenCalledTimes(2)
	})

	it("preserves migrated OpenAI Compatible settings when committing model selections", async () => {
		const { createProviderConfigStore } = await import("./store")
		mocks.setProviderSettings({
			"openai-compatible": {
				provider: "openai-compatible",
				apiKey: "migrated-openai-compatible-key",
			},
		})
		const store = createProviderConfigStore()
		const providerId = parseProviderId("openai")
		const selection = selectionFromModelInfo(providerId, "gpt-oss-120b", modelInfoA)

		store.commitSelection(providerId, "act", selection)

		expect(mocks.getSavedProviderSettings("openai-compatible")).toMatchObject({
			provider: "openai-compatible",
			apiKey: "migrated-openai-compatible-key",
			model: "gpt-oss-120b",
		})
	})

	it("preserves per-model OpenAI Compatible overrides when switching models without new overrides", async () => {
		const { createProviderConfigStore } = await import("./store")
		const store = createProviderConfigStore()
		const providerId = parseProviderId("openai")
		const modelASelection = selectionFromModelInfo(providerId, "model-a", modelInfoA)

		store.commitSelection(providerId, "act", modelASelection)
		store.commitSelection(providerId, "act", { providerId, modelId: "model-b" })
		store.commitSelection(providerId, "act", { providerId, modelId: "model-a" })

		expectResolvedSelection(store.readSelection(providerId, "act"), modelASelection, modelInfoA)
		expect(mocks.getModelsFile().providers["openai-compatible"]?.models?.["model-a"]).toMatchObject({
			name: "Model A",
			maxTokens: 8_192,
			contextWindow: 128_000,
		})
	})

	it("keeps saved destination overrides and inherits only into unknown models", async () => {
		const { createProviderConfigStore } = await import("./store")
		mocks.setApiConfiguration({ planActSeparateModelsSetting: true })
		const store = createProviderConfigStore()
		const providerId = parseProviderId("openai")
		const source = { inputPrice: 3, outputPrice: 15 }
		const destination = { contextWindow: 256_000, inputPrice: 10, cacheWritesPrice: 12.5 }
		store.commitSelection(providerId, "plan", { providerId, modelId: "a", overrides: source })
		store.commitSelection(providerId, "act", { providerId, modelId: "b", overrides: destination })
		store.commitSelection(providerId, "plan", { providerId, modelId: "b", inheritOverridesFromModelId: "a" })
		expect(store.readSelection(providerId, "plan")?.overrides).toEqual(destination)
		store.commitSelection(providerId, "plan", { providerId, modelId: "c", inheritOverridesFromModelId: "b" })
		expect(store.readSelection(providerId, "plan")?.overrides).toEqual(destination)
		expect(store.readSelection(providerId, "act")?.modelId).toBe("b")
		expect(mocks.getModelsFile().providers["openai-compatible"]?.models).toEqual({
			a: source,
			b: destination,
			c: destination,
		})
	})

	it("keeps catalog metadata authoritative for a new destination", async () => {
		const { createProviderConfigStore } = await import("./store")
		const store = createProviderConfigStore()
		const providerId = parseProviderId("openai")
		store.commitSelection(providerId, "act", { providerId, modelId: "a", overrides: { inputPrice: 3 } })
		store.commitSelection(providerId, "act", { providerId, modelId: "b", inheritOverridesFromModelId: "a" }, modelInfoB)
		expect(mocks.getModelsFile().providers["openai-compatible"]?.models?.b).toBeUndefined()
	})

	it("applies a quick field edit to the stored destination without replacing other fields", async () => {
		const { createProviderConfigStore } = await import("./store")
		const store = createProviderConfigStore()
		const providerId = parseProviderId("openai")
		const destination = { contextWindow: 256_000, inputPrice: 10, cacheWritesPrice: 12.5 }
		store.commitSelection(providerId, "act", { providerId, modelId: "b", overrides: destination })
		store.commitSelection(providerId, "act", { providerId, modelId: "a" })
		store.commitSelection(providerId, "act", { providerId, modelId: "b", inheritOverridesFromModelId: "a" })
		store.commitSelection(providerId, "act", {
			providerId,
			modelId: "b",
			overridePatch: { set: { temperature: 0.25 }, clearFields: [] },
		})
		expect(store.readSelection(providerId, "act")?.overrides).toEqual({ ...destination, temperature: 0.25 })
		store.commitSelection(providerId, "act", { providerId, modelId: "b", overridePatch: { clearFields: ["temperature"] } })
		expect(store.readSelection(providerId, "act")?.overrides).toEqual(destination)
		store.commitSelection(providerId, "act", { providerId, modelId: "c", inheritOverridesFromModelId: "b" })
		expect(store.readSelection(providerId, "act")?.overrides).toEqual(destination)
		expect(mocks.getModelsFile().providers["openai-compatible"]?.models?.b).toEqual(destination)
	})

	it("round-trips selection and quick edits through the RPC handler and a real models.json", async () => {
		const actual = await vi.importActual<Pick<typeof import("@cline/core"), "readModelsFileSync" | "writeModelsFileSync">>(
			"../../../../../sdk/packages/core/src/services/providers/local-provider-registry",
		)
		const dir = mkdtempSync(join(tmpdir(), "cline-model-switch-"))
		try {
			const file = join(dir, "models.json")
			vi.mocked(resolveModelsRegistryPath).mockReturnValue(file)
			vi.mocked(readModelsFileSync).mockImplementation(actual.readModelsFileSync)
			vi.mocked(writeModelsFileSync).mockImplementation(actual.writeModelsFileSync)
			const { createProviderConfigStore } = await import("./store")
			const { commitModelSelection } = await import("@/core/controller/models/commitModelSelection")
			const { readProviderConfig } = await import("@/core/controller/models/readProviderConfig")
			mocks.setApiConfiguration({ planActSeparateModelsSetting: true })
			const store = createProviderConfigStore()
			const providerId = parseProviderId("openai")
			const catalog: ProviderCatalog = {
				listProviders: vi.fn(async () => []),
				invalidateProviderListings: vi.fn(),
				resolveModels: vi.fn(),
				peekModels: vi.fn(),
				subscribe: vi.fn(() => ({ dispose: vi.fn() })),
			}
			const controller = {
				getProviderConfigStore: () => store,
				getProviderCatalog: () => catalog,
			}
			const source = { inputPrice: 3, outputPrice: 15 }
			const destination = { contextWindow: 256_000, inputPrice: 10, cacheWritesPrice: 12.5 }
			const commit = (request: CommitModelSelectionRequest) =>
				commitModelSelection(
					controller,
					CommitModelSelectionRequest.decode(CommitModelSelectionRequest.encode(request).finish()),
				)
			await commit(CommitModelSelectionRequest.create({ providerId, mode: "plan", modelId: "a", overrides: source }))
			await commit(CommitModelSelectionRequest.create({ providerId, mode: "act", modelId: "b", overrides: destination }))
			// Do not read the destination back before issuing its first edit.
			await commit(
				CommitModelSelectionRequest.create({ providerId, mode: "plan", modelId: "b", inheritOverridesFromModelId: "a" }),
			)
			await commit(
				CommitModelSelectionRequest.create({
					providerId,
					mode: "plan",
					modelId: "b",
					overridePatch: { set: { temperature: 0.25 } },
				}),
			)
			const stored = JSON.parse(readFileSync(file, "utf8")).providers["openai-compatible"].models
			expect(stored).toEqual({ a: source, b: { ...destination, temperature: 0.25 } })
			const config = await readProviderConfig(controller, { value: providerId })
			expect(config.planSelection?.modelId).toBe("b")
			expect(config.planSelection?.overrides).toMatchObject({ ...destination, temperature: 0.25 })
			await commit(
				CommitModelSelectionRequest.create({ providerId, mode: "plan", modelId: "c", inheritOverridesFromModelId: "b" }),
			)
			expect(JSON.parse(readFileSync(file, "utf8")).providers["openai-compatible"].models.c).toEqual({
				...destination,
				temperature: 0.25,
			})
			await commit(CommitModelSelectionRequest.create({ providerId, mode: "act", modelId: "b", overrides: {} }))
			expect(JSON.parse(readFileSync(file, "utf8")).providers["openai-compatible"].models.b).toBeUndefined()
		} finally {
			vi.mocked(resolveModelsRegistryPath).mockReturnValue("/tmp/models.json")
			vi.mocked(readModelsFileSync).mockImplementation(() => mocks.getModelsFile())
			vi.mocked(writeModelsFileSync).mockImplementation((_file, state) => mocks.setModelsFile(state))
			rmSync(dir, { recursive: true, force: true })
		}
	})

	it("clears the last field through a targeted patch without changing other models", async () => {
		const { createProviderConfigStore } = await import("./store")
		const store = createProviderConfigStore()
		const providerId = parseProviderId("openai")
		store.commitSelection(providerId, "act", { providerId, modelId: "a", overrides: { temperature: 0.4 } })
		store.commitSelection(providerId, "act", { providerId, modelId: "b", overrides: { inputPrice: 0 } })
		store.commitSelection(providerId, "act", { providerId, modelId: "a", overridePatch: { clearFields: ["temperature"] } })
		expect(mocks.getModelsFile().providers["openai-compatible"]?.models).toEqual({ b: { inputPrice: 0 } })
		expect(store.readSelection(providerId, "act")?.overrides).toBeUndefined()
	})

	it("deletes a model entry when an explicit replacement override set is empty", async () => {
		const { createProviderConfigStore } = await import("./store")
		const store = createProviderConfigStore()
		const providerId = parseProviderId("openai")

		store.commitSelection(providerId, "act", {
			providerId,
			modelId: "custom-model",
			overrides: {
				apiFormat: ApiFormat.OPENAI_RESPONSES,
				capabilities: ["tools", "streaming"],
				temperature: 0.2,
			},
		})
		expect(mocks.getModelsFile().providers["openai-compatible"]?.models?.["custom-model"]).toMatchObject({
			apiFormat: "openai-responses",
			capabilities: ["tools", "streaming"],
			temperature: 0.2,
		})

		store.commitSelection(providerId, "act", { providerId, modelId: "custom-model", overrides: {} })

		expect(mocks.getModelsFile().providers["openai-compatible"]?.models?.["custom-model"]).toBeUndefined()
		expect(store.readSelection(providerId, "act")?.overrides).toBeUndefined()
	})

	it("replaces an existing model override set instead of merging stale fields", async () => {
		const { createProviderConfigStore } = await import("./store")
		const store = createProviderConfigStore()
		const providerId = parseProviderId("openai")

		store.commitSelection(providerId, "act", {
			providerId,
			modelId: "custom-model",
			overrides: { apiFormat: ApiFormat.OPENAI_RESPONSES, inputPrice: 1, temperature: 0.2 },
		})
		store.commitSelection(providerId, "act", {
			providerId,
			modelId: "custom-model",
			overrides: { temperature: 0.4 },
		})

		expect(mocks.getModelsFile().providers["openai-compatible"]?.models?.["custom-model"]).toEqual({ temperature: 0.4 })
		expect(store.readSelection(providerId, "act")?.overrides).toEqual({ temperature: 0.4 })
	})

	it.each([
		[ApiFormat.OPENAI_CHAT, "default"],
		[ApiFormat.R1_CHAT, "r1"],
		[ApiFormat.OPENAI_RESPONSES, "openai-responses"],
	] as const)("round-trips supported apiFormat %s through models.json", async (apiFormat, storedApiFormat) => {
		const { createProviderConfigStore } = await import("./store")
		const store = createProviderConfigStore()
		const providerId = parseProviderId("openai")

		store.commitSelection(providerId, "act", {
			providerId,
			modelId: "custom-model",
			overrides: { apiFormat },
		})

		expect(mocks.getModelsFile().providers["openai-compatible"]?.models?.["custom-model"]).toEqual({
			apiFormat: storedApiFormat,
		})
		expect(store.readSelection(providerId, "act")?.overrides).toEqual({ apiFormat })
	})

	it("normalizes invalid override values before storage and resolved legacy state", async () => {
		const { createProviderConfigStore } = await import("./store")
		const store = createProviderConfigStore()
		const providerId = parseProviderId("openai")

		store.commitSelection(providerId, "act", {
			providerId,
			modelId: "custom-model",
			overrides: {
				name: "Custom model",
				maxTokens: -1,
				contextWindow: Number.POSITIVE_INFINITY,
				maxInputTokens: 0,
				capabilities: ["tools", "tools", "vision", "unknown"],
				supportsVision: false,
				supportsReasoning: false,
				inputPrice: Number.NaN,
				outputPrice: 2,
				cacheReadsPrice: 0,
				cacheWritesPrice: -1,
				temperature: -1,
				apiFormat: 999 as ApiFormat,
			},
		})

		expect(mocks.getModelsFile().providers["openai-compatible"]?.models?.["custom-model"]).toEqual({
			name: "Custom model",
			capabilities: ["tools"],
			supportsVision: false,
			supportsReasoning: false,
			outputPrice: 2,
			cacheReadsPrice: 0,
		})
		const selection = store.readSelection(providerId, "act")
		expect(selection?.overrides).toEqual({
			name: "Custom model",
			capabilities: ["tools"],
			supportsVision: false,
			supportsReasoning: false,
			outputPrice: 2,
			cacheReadsPrice: 0,
		})
		expect(selection?.modelInfo.maxTokens).toBeUndefined()
		expect(selection?.modelInfo.temperature).toBe(0)
		expect(mocks.getApiConfiguration().actModeOpenAiModelInfo).not.toHaveProperty("maxTokens")
		expect(mocks.getApiConfiguration().actModeOpenAiModelInfo).not.toHaveProperty("temperature", -1)
		expect(syncStoredProviderRegistration).toHaveBeenCalledTimes(1)
	})

	it("deletes a stored entry when normalization removes every replacement field", async () => {
		const { createProviderConfigStore } = await import("./store")
		const store = createProviderConfigStore()
		const providerId = parseProviderId("openai")

		store.commitSelection(providerId, "act", {
			providerId,
			modelId: "custom-model",
			overrides: { temperature: 0.2 },
		})
		store.commitSelection(providerId, "act", {
			providerId,
			modelId: "custom-model",
			overrides: {
				maxTokens: -1,
				contextWindow: 0,
				capabilities: ["vision", "unknown"],
				inputPrice: Number.NaN,
				temperature: -1,
				apiFormat: 999 as ApiFormat,
			},
		})

		expect(mocks.getModelsFile().providers["openai-compatible"]?.models?.["custom-model"]).toBeUndefined()
		expect(store.readSelection(providerId, "act")?.overrides).toBeUndefined()
		expect(syncStoredProviderRegistration).toHaveBeenCalledTimes(2)
	})

	it("normalizes invalid values already present in models.json on read", async () => {
		const { createProviderConfigStore } = await import("./store")
		mocks.setProviderSettings({
			"openai-compatible": { provider: "openai-compatible", model: "custom-model" },
		})
		mocks.setModelsFile({
			version: 1,
			providers: {
				"openai-compatible": {
					models: {
						"custom-model": {
							maxTokens: -1,
							contextWindow: 64_000,
							inputPrice: -2,
							temperature: -1,
							capabilities: ["tools"],
						},
					},
				},
			},
		})
		const store = createProviderConfigStore()
		const providerId = parseProviderId("openai")

		const selection = store.readSelection(providerId, "act")

		expect(selection?.overrides).toEqual({ contextWindow: 64_000, capabilities: ["tools"] })
		expect(selection?.modelInfo.maxTokens).toBeUndefined()
		expect(selection?.modelInfo.temperature).toBe(0)
		expect(syncStoredProviderRegistration).not.toHaveBeenCalled()
	})

	it("lets explicit capability booleans win over capability arrays", async () => {
		const { createProviderConfigStore } = await import("./store")
		const store = createProviderConfigStore()
		const providerId = parseProviderId("openai")

		store.commitSelection(providerId, "act", {
			providerId,
			modelId: "custom-model",
			overrides: {
				apiFormat: ApiFormat.OPENAI_RESPONSES,
				capabilities: ["images", "prompt-cache", "reasoning"],
				supportsVision: false,
				supportsReasoning: false,
			},
		})
		let selection = store.readSelection(providerId, "act")
		expect(selection?.modelInfo).toMatchObject({
			supportsImages: false,
			supportsPromptCache: true,
			supportsReasoning: false,
			apiFormat: ApiFormat.OPENAI_RESPONSES,
		})

		store.commitSelection(providerId, "act", {
			providerId,
			modelId: "custom-model",
			overrides: {
				apiFormat: ApiFormat.OPENAI_RESPONSES,
				capabilities: ["prompt-cache"],
				supportsVision: true,
			},
		})
		selection = store.readSelection(providerId, "act")
		expect(selection?.modelInfo).toMatchObject({
			supportsImages: true,
			supportsPromptCache: true,
			apiFormat: ApiFormat.OPENAI_RESPONSES,
		})
	})

	it("keeps OpenAI Compatible Plan and Act selections independent when separate models are enabled", async () => {
		const { createProviderConfigStore } = await import("./store")
		mocks.setApiConfiguration({ planActSeparateModelsSetting: true })
		mocks.setProviderSettings({
			"openai-compatible": {
				provider: "openai-compatible",
				apiKey: "migrated-openai-compatible-key",
			},
		})
		const store = createProviderConfigStore()
		const providerId = parseProviderId("openai")
		const planSelection = selectionFromModelInfo(providerId, "plan-openai-model", modelInfoA)
		const actSelection = selectionFromModelInfo(providerId, "act-openai-model", modelInfoB)

		store.commitSelection(providerId, "plan", planSelection)
		store.commitSelection(providerId, "act", actSelection)

		expectResolvedSelection(store.readSelection(providerId, "plan"), planSelection, modelInfoA)
		expectResolvedSelection(store.readSelection(providerId, "act"), actSelection, modelInfoB)
		expect(mocks.getApiConfiguration()).toMatchObject({
			planModeOpenAiModelId: "plan-openai-model",
			planModeOpenAiModelInfo: modelInfoA,
			actModeOpenAiModelId: "act-openai-model",
			actModeOpenAiModelInfo: modelInfoB,
		})
		expect(mocks.getSavedProviderSettings("openai")).toBeUndefined()
		expect(mocks.getSavedProviderSettings("openai-compatible")).toMatchObject({
			provider: "openai-compatible",
			apiKey: "migrated-openai-compatible-key",
			model: "act-openai-model",
		})
	})

	it("mirrors OpenAI Compatible selections to both modes when separate models are disabled", async () => {
		const { createProviderConfigStore } = await import("./store")
		mocks.setApiConfiguration({ planActSeparateModelsSetting: false })
		const store = createProviderConfigStore()
		const providerId = parseProviderId("openai")
		const selection = selectionFromModelInfo(providerId, "shared-openai-model", modelInfoA)

		store.commitSelection(providerId, "act", selection)

		expectResolvedSelection(store.readSelection(providerId, "plan"), selection, modelInfoA)
		expectResolvedSelection(store.readSelection(providerId, "act"), selection, modelInfoA)
		expect(mocks.getApiConfiguration()).toMatchObject({
			planModeOpenAiModelId: "shared-openai-model",
			planModeOpenAiModelInfo: modelInfoA,
			actModeOpenAiModelId: "shared-openai-model",
			actModeOpenAiModelInfo: modelInfoA,
		})
		expect(mocks.getSavedProviderSettings("openai-compatible")).toMatchObject({
			provider: "openai-compatible",
			model: "shared-openai-model",
		})
	})

	it("writes Z.AI Coding Plan API keys only to provider-specific settings", async () => {
		const { createProviderConfigStore } = await import("./store")
		mocks.setApiConfiguration({ zaiApiKey: "shared-zai-key" })
		const store = createProviderConfigStore()
		const providerId = parseProviderId("zai-coding-plan")

		const written = store.write(providerId, { apiKey: "coding-plan-key" })

		expect(written).toEqual({ providerId, apiKey: "coding-plan-key" })
		expect(mocks.getSavedProviderSettings("zai-coding-plan")).toMatchObject({
			provider: "zai-coding-plan",
			apiKey: "coding-plan-key",
		})
		expect(mocks.getApiConfiguration().zaiApiKey).toBe("shared-zai-key")
	})

	it("resolves a bare state modelId with fallback metadata and ignores a bare modelInfo", async () => {
		const { createProviderConfigStore } = await import("./store")
		const store = createProviderConfigStore()
		const providerId = parseProviderId("openrouter")

		// The mode-specific model id alone identifies the selection; commits
		// whose resolution was pure fallback intentionally leave the state
		// modelInfo snapshot unset.
		mocks.setApiConfiguration({ actModeOpenRouterModelId: "anthropic/claude-sonnet-4" })
		expect(store.readSelection(providerId, "act")).toMatchObject({
			providerId,
			modelId: "anthropic/claude-sonnet-4",
			modelInfoSource: "fallback",
		})

		// A modelInfo snapshot without a model id is not a selection.
		mocks.setApiConfiguration({ actModeOpenRouterModelInfo: modelInfoA })
		expect(store.readSelection(providerId, "act")).toBeUndefined()
	})

	it("keeps Plan and Act selections independent and mirrors the latest selection to provider settings", async () => {
		const { createProviderConfigStore } = await import("./store")
		mocks.setApiConfiguration({ planActSeparateModelsSetting: true })
		const store = createProviderConfigStore()
		const providerId = parseProviderId("openrouter")
		const planSelection = selectionFromModelInfo(providerId, "provider/model-a", modelInfoA)
		const actSelection = selectionFromModelInfo(providerId, "provider/model-b", modelInfoB)

		store.commitSelection(providerId, "plan", planSelection)
		store.commitSelection(providerId, "act", actSelection)

		expectResolvedSelection(store.readSelection(providerId, "plan"), planSelection, modelInfoA)
		expectResolvedSelection(store.readSelection(providerId, "act"), actSelection, modelInfoB)
		expect(mocks.getSavedProviderSettings("openrouter")).toMatchObject({
			provider: "openrouter",
			model: "provider/model-b",
		})
		expect(mocks.getSavedProviderSettings("openrouter")).not.toHaveProperty("contextWindow")
		expect(mocks.getSavedProviderSettings("openrouter")).not.toHaveProperty("maxTokens")
	})

	it("updates providers.json model with setLastUsed false when planActSeparateModelsSetting=false", async () => {
		const { createProviderConfigStore } = await import("./store")
		mocks.setApiConfiguration({ planActSeparateModelsSetting: false })
		mocks.setProviderSettings({
			openrouter: { provider: "openrouter", apiKey: "existing-key", contextWindow: 64_000, maxTokens: 4_096 },
		})
		const store = createProviderConfigStore()
		const providerId = parseProviderId("openrouter")
		const selection = selectionFromModelInfo(providerId, "provider/model-a", modelInfoA)

		store.commitSelection(providerId, "act", selection)

		expect(mocks.getSavedProviderSettings("openrouter")).toMatchObject({
			provider: "openrouter",
			apiKey: "existing-key",
			model: "provider/model-a",
		})
		expect(mocks.getSavedProviderSettings("openrouter")).not.toHaveProperty("contextWindow")
		expect(mocks.getSavedProviderSettings("openrouter")).not.toHaveProperty("maxTokens")
		expect(mocks.getSaveProviderSettingsMock()).toHaveBeenCalledWith(expect.objectContaining({ model: "provider/model-a" }), {
			setLastUsed: false,
		})
	})

	it("persists Claude Code model selections to providers.json", async () => {
		const { createProviderConfigStore } = await import("./store")
		const store = createProviderConfigStore()
		const providerId = parseProviderId("claude-code")
		const selection = selectionFromModelInfo(providerId, "haiku", modelInfoA)

		store.commitSelection(providerId, "act", selection)

		expect(mocks.getSavedProviderSettings("claude-code")).toMatchObject({
			provider: "claude-code",
			model: "haiku",
		})
		expect(mocks.getSavedProviderSettings("claude-code")).not.toHaveProperty("contextWindow")
		expect(mocks.getSavedProviderSettings("claude-code")).not.toHaveProperty("maxTokens")
		expect(mocks.getSaveProviderSettingsMock()).toHaveBeenCalledWith(expect.objectContaining({ model: "haiku" }), {
			setLastUsed: false,
		})
	})

	it("subscribers fire synchronously and multiple writes emit events in order", async () => {
		const { createProviderConfigStore } = await import("./store")
		const store = createProviderConfigStore()
		const providerId = parseProviderId("deepseek")
		const events: ProviderConfigChange[] = []
		let fired = false

		store.subscribe((event) => {
			fired = true
			events.push(event)
		})

		const first = store.write(providerId, { apiKey: "first" })
		expect(fired).toBe(true)
		const second = store.write(providerId, { apiKey: "second" })

		expect(events).toEqual([
			{ kind: "fields", providerId, config: first },
			{ kind: "fields", providerId, config: second },
		])
	})

	it("write emits fields, commitSelection emits selection, and write never emits selection", async () => {
		const { createProviderConfigStore } = await import("./store")
		const store = createProviderConfigStore()
		const providerId = parseProviderId("openrouter")
		const events: ProviderConfigChange[] = []
		const selection = selectionFromModelInfo(providerId, "provider/model-a", modelInfoA)

		store.subscribe((event) => events.push(event))
		store.write(providerId, { apiKey: "openrouter-key" })
		store.commitSelection(providerId, "act", selection)

		expect(events.map((event) => event.kind)).toEqual(["fields", "selection"])
		expect(events[0]).toMatchObject({ kind: "fields", providerId })
		expect(events[1]).toEqual({
			kind: "selection",
			providerId,
			mode: "act",
			selection: store.readSelection(providerId, "act"),
		})
	})

	it("dispose unregisters listeners", async () => {
		const { createProviderConfigStore } = await import("./store")
		const store = createProviderConfigStore()
		const providerId = parseProviderId("deepseek")
		const listener = vi.fn()
		const disposable = store.subscribe(listener)

		disposable.dispose()
		store.write(providerId, { apiKey: "deepseek-key" })

		expect(listener).not.toHaveBeenCalled()
	})

	// Contract test against the REAL SDK schemas (imported by relative path,
	// bypassing the @cline/core mock above): the store's converters must pass
	// every SDK capability through, and a fully-populated stored entry must
	// parse under the schema `writeModelsFileSync` enforces in production.
	it("round-trips every SDK model capability and a full override set under the real stored-entry schema", async () => {
		const { ModelCapabilitySchema } = await import("@cline/shared")
		// vi.importActual bypasses the @cline/core mock above and resolves via
		// the vitest alias to the stub, which re-exports the real schema.
		const { StoredModelEntrySchema } = (await vi.importActual("@cline/core")) as {
			StoredModelEntrySchema: { parse(input: unknown): unknown }
		}
		const { createProviderConfigStore } = await import("./store")
		const store = createProviderConfigStore()
		const providerId = parseProviderId("openai")

		store.commitSelection(providerId, "act", {
			providerId,
			modelId: "contract-model",
			overrides: {
				name: "Contract Model",
				maxTokens: 1024,
				contextWindow: 200_000,
				maxInputTokens: 100_000,
				capabilities: [...ModelCapabilitySchema.options],
				supportsVision: true,
				supportsAttachments: true,
				supportsReasoning: true,
				inputPrice: 0.5,
				outputPrice: 1.5,
				cacheReadsPrice: 0.1,
				cacheWritesPrice: 0.2,
				temperature: 0.7,
				apiFormat: ApiFormat.OPENAI_RESPONSES,
			},
		})

		const entry = mocks.getModelsFile().providers["openai-compatible"]?.models?.["contract-model"]
		expect(entry).toBeDefined()
		// No SDK capability may be silently stripped by the store's converter.
		expect([...(entry?.capabilities as string[])].sort()).toEqual([...ModelCapabilitySchema.options].sort())
		// The entry written by the extension must satisfy the real schema that
		// the SDK's writeModelsFileSync enforces.
		expect(() => StoredModelEntrySchema.parse(entry)).not.toThrow()
	})
})
