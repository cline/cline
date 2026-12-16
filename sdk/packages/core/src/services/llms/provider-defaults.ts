/** biome-ignore-all lint/style/noNonNullAssertion: static */

import * as Llms from "@cline/llms";
import {
	fetchModelIdsFromSource,
	resolveModelsSourceUrl,
} from "../providers/model-source";
import type {
	ModelCatalogConfig,
	ModelInfo,
	ProviderCapability,
	ProviderConfig,
} from "./provider-settings";

export interface BuiltInProviderManifest {
	id: string;
	baseUrl: string;
	modelsSourceUrl?: string;
	modelId: string;
	knownModels?: Record<string, ModelInfo>;
	capabilities?: Llms.CatalogProviderCapability[];
	env?: readonly string[];
	client: Llms.ProviderClient;
	protocol?: Llms.ProviderProtocol;
}

function cloneKnownModels(
	models: Record<string, ModelInfo>,
): Record<string, ModelInfo> {
	return Object.fromEntries(
		Object.entries(models).map(([id, info]) => [id, { ...info }]),
	) as Record<string, ModelInfo>;
}

function isOpenAICompatibleManifest(
	manifest: BuiltInProviderManifest,
): boolean {
	if (manifest.baseUrl.length === 0) {
		return false;
	}
	switch (manifest.client) {
		case "openai-compatible":
		case "openai":
		case "openai-r1":
		case "fetch":
			return true;
		default:
			return manifest.protocol === "openai-chat";
	}
}

const BUILTIN_PROVIDER_MANIFESTS: BuiltInProviderManifest[] = Object.values(
	Llms.MODEL_COLLECTIONS_BY_PROVIDER_ID,
).map((collection) => ({
	id: collection.provider.id,
	baseUrl: collection.provider.baseUrl ?? "",
	modelsSourceUrl: collection.provider.modelsSourceUrl,
	modelId: collection.provider.defaultModelId,
	knownModels: cloneKnownModels(collection.models),
	capabilities: collection.provider.capabilities
		? [...collection.provider.capabilities]
		: undefined,
	env: collection.provider.env ? [...collection.provider.env] : undefined,
	client: collection.provider.client,
	protocol: collection.provider.protocol,
}));

const BUILTIN_PROVIDER_MANIFESTS_BY_ID: Record<
	string,
	BuiltInProviderManifest
> = Object.fromEntries(
	BUILTIN_PROVIDER_MANIFESTS.map((manifest) => [manifest.id, manifest]),
);

function getBuiltInProviderManifest(
	providerId: string,
): BuiltInProviderManifest | undefined {
	return BUILTIN_PROVIDER_MANIFESTS_BY_ID[providerId];
}

function getOpenAICompatibleProviderManifests(): Record<
	string,
	BuiltInProviderManifest
> {
	return Object.fromEntries(
		Object.entries(BUILTIN_PROVIDER_MANIFESTS_BY_ID).filter(([, manifest]) =>
			isOpenAICompatibleManifest(manifest),
		),
	);
}

export interface ProviderDefaults {
	baseUrl?: string;
	modelId: string;
	knownModels?: Record<string, ModelInfo>;
	capabilities?: ProviderCapability[];
}

function toRuntimeCapabilities(
	capabilities: readonly Llms.CatalogProviderCapability[] = [],
): ProviderCapability[] | undefined {
	const next = capabilities.flatMap((capability) => {
		switch (capability) {
			case "reasoning":
			case "prompt-cache":
			case "tools":
			case "oauth":
				return [capability satisfies ProviderCapability];
			default:
				return [];
		}
	});
	return next.length > 0 ? next : undefined;
}

export const DEFAULT_MODELS_CATALOG_URL = "https://models.dev/api.json";
const DEFAULT_MODELS_CATALOG_CACHE_TTL_MS = 10 * 60 * 1000;
const DEFAULT_PRIVATE_MODELS_CACHE_TTL_MS = 5 * 60 * 1000;
const DEFAULT_PRIVATE_MODELS_REQUEST_TIMEOUT_MS = 5_000;

const MODELS_CATALOG_CACHE = new Map<
	string,
	{ expiresAt: number; data: Record<string, Record<string, ModelInfo>> }
>();
const MODELS_CATALOG_IN_FLIGHT = new Map<
	string,
	Promise<Record<string, Record<string, ModelInfo>>>
>();
const PRIVATE_MODELS_CACHE = new Map<
	string,
	{ expiresAt: number; data: Record<string, ModelInfo> }
>();
const PRIVATE_MODELS_IN_FLIGHT = new Map<
	string,
	Promise<Record<string, ModelInfo>>
>();

async function loadGeneratedProviderModels(): Promise<
	Record<string, Record<string, ModelInfo>>
> {
	return Llms.getGeneratedProviderModels();
}

function filterUnmodifiedDefaultModels(
	userKnownModels: Record<string, ModelInfo>,
	defaultKnownModels: Record<string, ModelInfo>,
): Record<string, ModelInfo> {
	return Object.fromEntries(
		Object.entries(userKnownModels).filter(([id, info]) => {
			const defaultStub = defaultKnownModels[id];
			return (
				!defaultStub || JSON.stringify(info) !== JSON.stringify(defaultStub)
			);
		}),
	);
}

async function mergeKnownModels(
	providerId: string,
	defaultKnownModels: Record<string, ModelInfo> = {},
	liveModels: Record<string, ModelInfo> = {},
	privateModels: Record<string, ModelInfo> = {},
	publicModels: Record<string, ModelInfo> = {},
	userKnownModels: Record<string, ModelInfo> = {},
): Promise<Record<string, ModelInfo>> {
	if (providerId === "litellm") {
		return Llms.sortModelsByReleaseDate(privateModels);
	}

	const generatedProviderModels = await loadGeneratedProviderModels();
	const generatedKeys = Llms.resolveProviderModelCatalogKeys(providerId);
	const generated = Object.assign(
		{},
		...generatedKeys.map(
			(generatedKey) => generatedProviderModels[generatedKey] ?? {},
		),
	);
	// For providers with a registered public model source (Ollama, LM Studio),
	// the live response is the authoritative list of what the user has
	// actually installed. Skip the bundled catalog so the picker doesn't
	// show models that aren't downloaded — even when the live fetch fails or
	// returns nothing. Falling back to the bundled (cloud) catalog here would
	// auto-select a model the user never installed (e.g. Ollama silently
	// defaulting to a cloud nemotron model when the local server is down).
	const hasPublicModelSource = Boolean(
		Llms.MODEL_COLLECTIONS_BY_PROVIDER_ID[providerId]?.provider.modelsSourceUrl,
	);
	if (hasPublicModelSource) {
		return Llms.sortModelsByReleaseDate({
			...publicModels,
			...userKnownModels,
		});
	}
	if (
		hasPublicProviderModelFetcher(providerId) &&
		Object.keys(publicModels).length > 0
	) {
		return Llms.sortModelsByReleaseDate({
			...publicModels,
			...filterUnmodifiedDefaultModels(userKnownModels, defaultKnownModels),
		});
	}
	if (providerId === "openai-codex") {
		return Llms.sortModelsByReleaseDate({
			...defaultKnownModels,
			...Llms.filterOpenAICodexModels(liveModels),
			...publicModels,
			...userKnownModels,
		});
	}
	if (providerId === "cline-pass" && Object.keys(liveModels).length > 0) {
		// Keep the catalog's intentional order (pass models first, free models
		// after) instead of re-sorting by release date: the first live model is
		// the fallback default when the bundled default id rotates out of the
		// live list, and it must stay a subscription model, not a free one.
		return {
			...liveModels,
			...userKnownModels,
		};
	}
	const knownModelsWithoutUserOverrides = Llms.sortModelsByReleaseDate({
		...generated,
		...defaultKnownModels,
		...liveModels,
		...privateModels,
		...publicModels,
	});

	if (providerId === "cline") {
		// Cline recommendations can use Vercel-style ids while the broader
		// catalog includes OpenRouter aliases for the same models. Image-output
		// models are temporarily unavailable through Cline's inference backend,
		// so filter them only at the Cline catalog boundary. buildClineModels
		// applies the same restriction to the bundled catalog. User overrides are
		// also subject to this filter — the backend rejects image output
		// regardless of where the model was configured. Remove both filter call
		// sites together when the backend gains image-output support.
		return Llms.sortModelsByReleaseDate(
			Llms.filterImageOutputModels({
				...Llms.preferCanonicalModelIds(
					knownModelsWithoutUserOverrides,
					Llms.VERCEL_OPENROUTER_MODEL_ID_ALIAS_RULES,
				),
				...userKnownModels,
			}),
		);
	}

	return Llms.sortModelsByReleaseDate({
		...knownModelsWithoutUserOverrides,
		...userKnownModels,
	});
}

function resolveCatalogModels(
	providerId: string,
	modelsByProviderId: Record<string, Record<string, ModelInfo>>,
): Record<string, ModelInfo> {
	// Runtime provider ids do not always match catalog keys. For example,
	// Cline uses OpenRouter-backed catalog models, so live catalog lookups must
	// apply the same key mapping as generated catalog lookups.
	const catalogKeys = Llms.resolveProviderModelCatalogKeys(providerId);
	return Object.assign(
		{},
		...catalogKeys.map((catalogKey) => modelsByProviderId[catalogKey] ?? {}),
	);
}

function normalizeBaseUrl(baseUrl: string | undefined): string {
	const value = baseUrl?.trim();
	return value && value.length > 0 ? value : "";
}

function resolveAuthToken(
	config: Pick<ProviderConfig, "apiKey" | "accessToken">,
): string | undefined {
	const token = config.apiKey?.trim() || config.accessToken?.trim();
	return token && token.length > 0 ? token : undefined;
}

function fingerprint(value: string): string {
	let hash = 2166136261;
	for (let i = 0; i < value.length; i += 1) {
		hash ^= value.charCodeAt(i);
		hash +=
			(hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24);
	}
	return (hash >>> 0).toString(16);
}

function resolvePrivateCacheKey(
	providerId: string,
	config: ProviderConfig,
): string {
	return `${providerId}:${normalizeBaseUrl(config.baseUrl)}:${fingerprint(resolveAuthToken(config) ?? "")}`;
}

async function fetchWithTimeout(
	input: string,
	init: RequestInit,
	timeoutMs = DEFAULT_PRIVATE_MODELS_REQUEST_TIMEOUT_MS,
): Promise<Response> {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs);
	try {
		return await fetch(input, {
			...init,
			signal: controller.signal,
		});
	} finally {
		clearTimeout(timer);
	}
}

function includeCapability(
	capabilities: NonNullable<ModelInfo["capabilities"]>,
	capability: NonNullable<ModelInfo["capabilities"]>[number],
	when: boolean,
): void {
	if (when && !capabilities.includes(capability)) {
		capabilities.push(capability);
	}
}

function buildModelFromPrivateSource(
	id: string,
	input: {
		name?: string;
		contextWindow?: number;
		maxInputTokens?: number;
		maxTokens?: number;
		supportsImages?: boolean;
		supportsPromptCache?: boolean;
		supportsReasoning?: boolean;
		releaseDate?: string;
	},
): ModelInfo {
	const capabilities: NonNullable<ModelInfo["capabilities"]> = [
		"streaming",
		"tools",
	];
	includeCapability(capabilities, "images", Boolean(input.supportsImages));
	includeCapability(
		capabilities,
		"prompt-cache",
		Boolean(input.supportsPromptCache),
	);
	includeCapability(
		capabilities,
		"reasoning",
		Boolean(input.supportsReasoning),
	);
	return {
		id,
		name: input.name ?? id,
		contextWindow: input.contextWindow,
		maxInputTokens: input.maxInputTokens,
		maxTokens: input.maxTokens,
		capabilities,
		releaseDate: input.releaseDate,
		status: "active",
	};
}

interface BasetenModelResponse {
	id?: string;
	object?: string;
	supported_features?: string[];
	context_length?: number;
	max_completion_tokens?: number;
}

async function fetchBasetenPrivateModels(
	_config: ProviderConfig,
	token: string,
): Promise<Record<string, ModelInfo>> {
	const response = await fetchWithTimeout(
		"https://inference.baseten.co/v1/models",
		{
			method: "GET",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
			},
		},
	);
	if (!response.ok) {
		throw new Error(`Baseten model refresh failed: HTTP ${response.status}`);
	}

	const payload = (await response.json()) as { data?: BasetenModelResponse[] };
	const entries = payload?.data ?? [];
	const models: Record<string, ModelInfo> = {};
	for (const model of entries) {
		const id = model.id?.trim();
		if (!id) {
			continue;
		}
		if (
			id.includes("whisper") ||
			id.includes("tts") ||
			id.includes("embedding")
		) {
			continue;
		}
		const features = model.supported_features ?? [];
		models[id] = buildModelFromPrivateSource(id, {
			name: id,
			contextWindow: model.context_length,
			maxInputTokens: model.context_length,
			maxTokens: model.max_completion_tokens,
			supportsReasoning:
				features.includes("reasoning") || features.includes("reasoning_effort"),
			supportsImages: false,
		});
	}
	return models;
}

interface HicapModelResponse {
	id?: string;
}

interface PoolsideModelResponse {
	id?: string;
	name?: string;
	description?: string;
	context_length?: number;
	max_completion_tokens?: number;
	supported_features?: string[];
	supported_sampling_parameters?: string[];
	input_modalities?: string[];
	pricing?: {
		prompt?: number | string;
		completion?: number | string;
	};
}

function parseOptionalNumber(
	value: number | string | undefined,
): number | undefined {
	if (typeof value === "number") {
		return Number.isFinite(value) ? value : undefined;
	}
	if (typeof value === "string") {
		const trimmed = value.trim();
		if (trimmed.length === 0) {
			return undefined;
		}
		const parsed = Number(trimmed);
		return Number.isFinite(parsed) ? parsed : undefined;
	}
	return undefined;
}

function parsePositiveNumber(
	value: number | string | undefined,
): number | undefined {
	const parsed = parseOptionalNumber(value);
	return parsed !== undefined && parsed > 0 ? parsed : undefined;
}

function parseNonNegativeNumber(
	value: number | string | undefined,
): number | undefined {
	const parsed = parseOptionalNumber(value);
	return parsed !== undefined && parsed >= 0 ? parsed : undefined;
}

async function fetchHicapPrivateModels(
	_config: ProviderConfig,
	token: string,
): Promise<Record<string, ModelInfo>> {
	const response = await fetchWithTimeout(
		"https://api.hicap.ai/v2/openai/models",
		{
			method: "GET",
			headers: {
				"api-key": token,
			},
		},
	);
	if (!response.ok) {
		throw new Error(`Hicap model refresh failed: HTTP ${response.status}`);
	}

	const payload = (await response.json()) as { data?: HicapModelResponse[] };
	const entries = payload?.data ?? [];
	const models: Record<string, ModelInfo> = {};
	for (const model of entries) {
		const id = model.id?.trim();
		if (!id) {
			continue;
		}
		models[id] = buildModelFromPrivateSource(id, {
			name: id,
			maxInputTokens: 128_000,
			supportsImages: true,
			supportsPromptCache: true,
		});
	}
	return models;
}

async function fetchPoolsidePrivateModels(
	config: ProviderConfig,
	token: string,
): Promise<Record<string, ModelInfo>> {
	const baseUrl =
		normalizeBaseUrl(config.baseUrl) || "https://inference.poolside.ai/v1";
	const endpoint = `${baseUrl.replace(/\/+$/, "")}/models`;
	const response = await fetchWithTimeout(endpoint, {
		method: "GET",
		headers: {
			Authorization: `Bearer ${token}`,
			accept: "application/json",
		},
	});
	if (!response.ok) {
		throw new Error(`Poolside model refresh failed: HTTP ${response.status}`);
	}

	const payload = (await response.json()) as { data?: PoolsideModelResponse[] };
	const entries = payload?.data ?? [];
	const models: Record<string, ModelInfo> = {};
	for (const model of entries) {
		const id = model.id?.trim();
		if (!id) {
			continue;
		}

		const supportedFeatures = model.supported_features ?? [];
		const supportedSamplingParameters =
			model.supported_sampling_parameters ?? [];
		const inputModalities = model.input_modalities ?? [];
		const capabilities: NonNullable<ModelInfo["capabilities"]> = ["streaming"];
		includeCapability(
			capabilities,
			"tools",
			supportedFeatures.includes("tools"),
		);
		includeCapability(
			capabilities,
			"reasoning",
			supportedFeatures.includes("reasoning"),
		);
		includeCapability(
			capabilities,
			"temperature",
			supportedSamplingParameters.includes("temperature"),
		);
		includeCapability(
			capabilities,
			"images",
			inputModalities.includes("image"),
		);

		const pricing = {
			input: parseOptionalNumber(model.pricing?.prompt),
			output: parseOptionalNumber(model.pricing?.completion),
		};
		models[id] = {
			id,
			name: model.name ?? id,
			description: model.description,
			contextWindow: model.context_length,
			maxInputTokens: model.context_length,
			maxTokens: model.max_completion_tokens,
			capabilities,
			pricing:
				pricing.input !== undefined || pricing.output !== undefined
					? pricing
					: undefined,
			status: "active",
		};
	}
	return models;
}

interface LiteLlmModelInfoResponse {
	model_name?: string;
	litellm_params?: {
		model?: string;
	};
	model_info?: {
		max_output_tokens?: number | null;
		max_tokens?: number | null;
		max_input_tokens?: number | null;
		supports_vision?: boolean;
		supports_prompt_caching?: boolean;
		supports_reasoning?: boolean;
	};
}

function normalizeLiteLlmBaseUrl(baseUrl: string | undefined): string {
	const normalized = normalizeBaseUrl(baseUrl).replace(/\/+$/, "");
	if (!normalized) {
		return "http://localhost:4000";
	}
	return normalized.endsWith("/v1") ? normalized.slice(0, -3) : normalized;
}

function buildLiteLlmModelInfoUrls(baseUrl: string): string[] {
	return [`${baseUrl}/v1/model/info`, `${baseUrl}/model/info`];
}

async function describeLiteLlmHttpFailure(response: Response): Promise<string> {
	const body = (await response.text().catch(() => ""))
		.replace(/\s+/g, " ")
		.trim();
	const bodyLimit = 500;
	const bodyText = body
		? `: ${body.slice(0, bodyLimit)}${body.length > bodyLimit ? "..." : ""}`
		: "";
	return `HTTP ${response.status}${bodyText}`;
}

async function fetchLiteLlmPrivateModels(
	config: ProviderConfig,
	token: string,
): Promise<Record<string, ModelInfo>> {
	const baseUrl = normalizeLiteLlmBaseUrl(config.baseUrl);
	const failures: string[] = [];
	const authHeaders = [
		["x-litellm-api-key", { "x-litellm-api-key": token }],
		["Authorization", { Authorization: `Bearer ${token}` }],
	] as const;

	for (const endpoint of buildLiteLlmModelInfoUrls(baseUrl)) {
		for (const [authLabel, authHeader] of authHeaders) {
			try {
				const response = await fetchWithTimeout(endpoint, {
					method: "GET",
					headers: {
						accept: "application/json",
						...authHeader,
					},
				});

				if (response.ok) {
					const payload = (await response.json()) as {
						data?: LiteLlmModelInfoResponse[];
					};
					const entries = payload?.data ?? [];
					const models: Record<string, ModelInfo> = {};
					for (const model of entries) {
						const displayName = model.model_name?.trim();
						const actualModelId = model.litellm_params?.model?.trim();
						const modelId = actualModelId || displayName;
						if (!modelId) {
							continue;
						}
						const info = model.model_info;
						const maxInputTokens =
							info?.max_input_tokens ??
							(info?.max_output_tokens == null
								? (info?.max_tokens ?? undefined)
								: undefined);
						const converted = buildModelFromPrivateSource(modelId, {
							name: displayName ?? modelId,
							maxTokens:
								info?.max_output_tokens ?? info?.max_tokens ?? undefined,
							maxInputTokens,
							supportsImages: info?.supports_vision,
							supportsPromptCache: info?.supports_prompt_caching,
							supportsReasoning: info?.supports_reasoning,
						});
						models[modelId] = converted;
						if (displayName) {
							models[displayName] = {
								...converted,
								id: displayName,
								name: displayName,
							};
						}
					}
					return models;
				}

				failures.push(
					`${new URL(endpoint).pathname} (${authLabel}): ${await describeLiteLlmHttpFailure(response)}`,
				);
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				failures.push(
					`${new URL(endpoint).pathname} (${authLabel}): ${message}`,
				);
			}
		}
	}

	throw new Error(
		`LiteLLM model refresh failed. Attempts: ${failures.join("; ")}`,
	);
}

interface FluenceModelPricing {
	input?: number | string;
	output?: number | string;
	cache_read?: number | string;
	cache_write?: number | string;
}

interface FluenceProtocolLimits {
	context_length?: number | string;
	max_output_tokens?: number | string;
}

interface FluenceModelResponse {
	id?: string;
	name?: string;
	description?: string;
	created?: number | string;
	context_length?: number | string;
	max_output_tokens?: number | string;
	protocol_limits?: Record<string, FluenceProtocolLimits | undefined>;
	pricing?: FluenceModelPricing;
	protocol_pricing?: Record<
		string,
		{ pricing?: FluenceModelPricing } | undefined
	>;
	protocols?: string[];
	tools?: boolean;
	reasoning?: boolean;
	structured_output?: boolean;
	modalities?: {
		input?: string[];
		output?: string[];
	};
	input_modalities?: string[];
	architecture?: {
		input_modalities?: string[];
		output_modalities?: string[];
	};
}

const DEFAULT_FLUENCE_BASE_URL = "https://api.fluence.cloud/v1";

function parseFluenceReleaseDate(
	id: string,
	created: number | string | undefined,
): string | undefined {
	// Rolling alias IDs (e.g. "~anthropic/claude-fable-latest") should not sort
	// ahead of concrete dated releases.
	if (id.startsWith("~")) {
		return undefined;
	}
	const timestamp = parsePositiveNumber(created);
	if (timestamp === undefined) {
		return undefined;
	}
	const ms = timestamp > 1e12 ? timestamp : timestamp * 1000;
	const date = new Date(ms);
	return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

async function fetchFluencePublicModels(
	config: ProviderConfig,
): Promise<Record<string, ModelInfo>> {
	const baseUrl = normalizeBaseUrl(config.baseUrl) || DEFAULT_FLUENCE_BASE_URL;
	const endpoint = `${baseUrl.replace(/\/+$/, "")}/models`;
	const headers = new Headers({
		accept: "application/json",
	});
	const token = resolveAuthToken(config);
	if (token) {
		headers.set("Authorization", `Bearer ${token}`);
	}
	for (const [name, value] of Object.entries(config.headers ?? {})) {
		headers.set(name, value);
	}

	const response = await fetchWithTimeout(endpoint, {
		method: "GET",
		headers,
	});
	if (!response.ok) {
		throw new Error(`Fluence model refresh failed: HTTP ${response.status}`);
	}

	const payload = (await response.json()) as { data?: FluenceModelResponse[] };
	const entries = payload?.data ?? [];
	const models: Record<string, ModelInfo> = {};
	for (const model of entries) {
		const id = model.id?.trim();
		if (!id) {
			continue;
		}
		if (
			Array.isArray(model.protocols) &&
			!model.protocols.includes("chat/completions")
		) {
			continue;
		}

		const chatLimits = model.protocol_limits?.["chat/completions"];
		const contextWindow =
			parsePositiveNumber(chatLimits?.context_length) ??
			parsePositiveNumber(model.context_length);
		const maxTokens =
			parsePositiveNumber(chatLimits?.max_output_tokens) ??
			parsePositiveNumber(model.max_output_tokens);

		const chatPricing =
			model.protocol_pricing?.["chat/completions"]?.pricing ?? model.pricing;
		const inputPrice = parseNonNegativeNumber(chatPricing?.input);
		const outputPrice = parseNonNegativeNumber(chatPricing?.output);
		const cacheReadPrice = parseNonNegativeNumber(chatPricing?.cache_read);
		const cacheWritePrice = parseNonNegativeNumber(chatPricing?.cache_write);
		const pricing =
			inputPrice !== undefined ||
			outputPrice !== undefined ||
			cacheReadPrice !== undefined ||
			cacheWritePrice !== undefined
				? {
						...(inputPrice !== undefined ? { input: inputPrice } : {}),
						...(outputPrice !== undefined ? { output: outputPrice } : {}),
						...(cacheReadPrice !== undefined
							? { cacheRead: cacheReadPrice }
							: {}),
						...(cacheWritePrice !== undefined
							? { cacheWrite: cacheWritePrice }
							: {}),
					}
				: undefined;

		const supportsPromptCache =
			cacheReadPrice !== undefined &&
			inputPrice !== undefined &&
			cacheReadPrice < inputPrice;
		const rawInputModalities =
			model.modalities?.input ??
			model.input_modalities ??
			model.architecture?.input_modalities;
		const supportsImages = Array.isArray(rawInputModalities)
			? rawInputModalities.includes("image")
			: true;

		const capabilities: NonNullable<ModelInfo["capabilities"]> = ["streaming"];
		includeCapability(capabilities, "tools", model.tools !== false);
		includeCapability(capabilities, "images", supportsImages);
		includeCapability(capabilities, "prompt-cache", supportsPromptCache);
		includeCapability(capabilities, "reasoning", model.reasoning === true);
		includeCapability(
			capabilities,
			"structured_output",
			model.structured_output === true,
		);

		const description = model.description?.trim();
		const releaseDate = parseFluenceReleaseDate(id, model.created);
		models[id] = {
			id,
			name: model.name?.trim() || id,
			...(description ? { description } : {}),
			...(contextWindow !== undefined
				? { contextWindow, maxInputTokens: contextWindow }
				: {}),
			...(maxTokens !== undefined ? { maxTokens } : {}),
			capabilities,
			...(pricing ? { pricing } : {}),
			...(releaseDate ? { releaseDate } : {}),
			status: "active",
		};
	}
	return models;
}

type PublicProviderModelFetcher = (
	config: ProviderConfig,
) => Promise<Record<string, ModelInfo>>;

const PUBLIC_PROVIDER_MODEL_FETCHERS: Partial<
	Record<string, PublicProviderModelFetcher>
> = {
	fluence: fetchFluencePublicModels,
};

/**
 * Whether a provider supplies its own live public model catalog endpoint
 * (keyless or optionally authenticated) with rich metadata.
 */
export function hasPublicProviderModelFetcher(providerId: string): boolean {
	return Object.hasOwn(PUBLIC_PROVIDER_MODEL_FETCHERS, providerId);
}

type PrivateProviderModelFetcher = (
	config: ProviderConfig,
	token: string,
) => Promise<Record<string, ModelInfo>>;

const PRIVATE_PROVIDER_MODEL_FETCHERS: Record<
	string,
	PrivateProviderModelFetcher
> = {
	baseten: fetchBasetenPrivateModels,
	hicap: fetchHicapPrivateModels,
	litellm: fetchLiteLlmPrivateModels,
	poolside: fetchPoolsidePrivateModels,
};

/**
 * Whether a provider's model catalog comes from the customer's configured
 * endpoint rather than a shared public catalog.
 *
 * Keep this derived from the fetcher registry so host consumers cannot drift
 * from the providers whose live metadata is endpoint-specific.
 */
export function isPrivateModelCatalogProvider(providerId: string): boolean {
	return Object.hasOwn(PRIVATE_PROVIDER_MODEL_FETCHERS, providerId);
}

const PUBLIC_MODELS_CACHE = new Map<
	string,
	{ data: Record<string, ModelInfo>; expiresAt: number }
>();
const PUBLIC_MODELS_IN_FLIGHT = new Map<
	string,
	Promise<Record<string, ModelInfo>>
>();

function resolvePublicCacheKey(
	providerId: string,
	config: ProviderConfig,
): string {
	return `${resolvePrivateCacheKey(providerId, config)}:${fingerprint(JSON.stringify(config.headers ?? {}))}`;
}

async function getPublicProviderModels(
	providerId: string,
	modelCatalog: ModelCatalogConfig | undefined,
	config: ProviderConfig,
): Promise<Record<string, ModelInfo>> {
	const customFetcher = Object.hasOwn(
		PUBLIC_PROVIDER_MODEL_FETCHERS,
		providerId,
	)
		? PUBLIC_PROVIDER_MODEL_FETCHERS[providerId]
		: undefined;
	const collection = Llms.MODEL_COLLECTIONS_BY_PROVIDER_ID[providerId];
	const sourceUrl = customFetcher
		? undefined
		: resolveModelsSourceUrl(
				config.baseUrl,
				collection?.provider.baseUrl,
				collection?.provider.modelsSourceUrl,
			);
	if (!customFetcher && !sourceUrl) {
		return {};
	}
	const cacheTtlMs =
		modelCatalog?.cacheTtlMs ?? DEFAULT_PRIVATE_MODELS_CACHE_TTL_MS;
	const cacheKey = customFetcher
		? resolvePublicCacheKey(providerId, config)
		: `${resolvePublicCacheKey(providerId, config)}:${sourceUrl}`;
	const now = Date.now();

	const cached = PUBLIC_MODELS_CACHE.get(cacheKey);
	if (cached && cached.expiresAt > now) {
		return cached.data;
	}

	const inFlight = PUBLIC_MODELS_IN_FLIGHT.get(cacheKey);
	if (inFlight) {
		return inFlight;
	}

	const request = (
		customFetcher
			? customFetcher(config)
			: fetchModelIdsFromSource(sourceUrl!, providerId, {
					baseUrl: config.baseUrl ?? collection?.provider.baseUrl,
					apiKey: resolveAuthToken(config),
					headers: config.headers,
				}).then((modelIds) =>
					Object.fromEntries(
						modelIds.map((id) => [
							id,
							buildModelFromPrivateSource(id, { name: id }),
						]),
					),
				)
	)
		.then((data) => {
			PUBLIC_MODELS_CACHE.set(cacheKey, {
				data,
				expiresAt: now + cacheTtlMs,
			});
			return data;
		})
		.finally(() => {
			PUBLIC_MODELS_IN_FLIGHT.delete(cacheKey);
		});

	PUBLIC_MODELS_IN_FLIGHT.set(cacheKey, request);
	return request;
}

export function clearPublicModelsCatalogCache(): void {
	PUBLIC_MODELS_CACHE.clear();
	PUBLIC_MODELS_IN_FLIGHT.clear();
}

async function fetchPrivateProviderModels(
	providerId: string,
	config: ProviderConfig,
): Promise<Record<string, ModelInfo>> {
	const token = resolveAuthToken(config);
	if (!token) {
		return {};
	}

	const fetcher = PRIVATE_PROVIDER_MODEL_FETCHERS[providerId];
	if (!fetcher) {
		return {};
	}
	return fetcher(config, token);
}

function shouldLoadPrivateModels(
	providerId: string,
	modelCatalog: ModelCatalogConfig | undefined,
	config: ProviderConfig | undefined,
): boolean {
	if (!config) {
		return false;
	}
	if (!PRIVATE_PROVIDER_MODEL_FETCHERS[providerId]) {
		return false;
	}
	if (modelCatalog?.loadPrivateOnAuth === false) {
		return false;
	}
	return Boolean(resolveAuthToken(config));
}

async function getPrivateProviderModels(
	providerId: string,
	modelCatalog: ModelCatalogConfig | undefined,
	config: ProviderConfig,
): Promise<Record<string, ModelInfo>> {
	const cacheTtlMs =
		modelCatalog?.cacheTtlMs ?? DEFAULT_PRIVATE_MODELS_CACHE_TTL_MS;
	const cacheKey = resolvePrivateCacheKey(providerId, config);
	const now = Date.now();

	const cached = PRIVATE_MODELS_CACHE.get(cacheKey);
	if (cached && cached.expiresAt > now) {
		return cached.data;
	}

	const inFlight = PRIVATE_MODELS_IN_FLIGHT.get(cacheKey);
	if (inFlight) {
		return inFlight;
	}

	const request = fetchPrivateProviderModels(providerId, config)
		.then((data) => {
			PRIVATE_MODELS_CACHE.set(cacheKey, {
				data,
				expiresAt: now + cacheTtlMs,
			});
			return data;
		})
		.finally(() => {
			PRIVATE_MODELS_IN_FLIGHT.delete(cacheKey);
		});

	PRIVATE_MODELS_IN_FLIGHT.set(cacheKey, request);
	return request;
}

async function fetchLiveModelsCatalog(
	url: string,
	includeClineCloudModels: boolean,
): Promise<Record<string, Record<string, ModelInfo>>> {
	// Bound both catalog sources, including response-body reads, while keeping
	// any cancellation supplied by the source fetcher.
	const fetchWithTimeout = Object.assign(
		(...args: Parameters<typeof fetch>) => {
			const [input, init] = args;
			const timeout = AbortSignal.timeout(
				DEFAULT_PRIVATE_MODELS_REQUEST_TIMEOUT_MS,
			);
			const signal = init?.signal
				? AbortSignal.any([init.signal, timeout])
				: timeout;
			return globalThis.fetch(input, { ...init, signal });
		},
		globalThis.fetch,
	);
	return Llms.fetchLiveProviderModels(url, fetchWithTimeout, {
		includeClineCloudModels,
	});
}

export async function getLiveModelsCatalog(
	options: Pick<
		ModelCatalogConfig,
		"url" | "cacheTtlMs" | "includeClineCloudModels"
	> = {},
): Promise<Record<string, Record<string, ModelInfo>>> {
	const url = options.url ?? DEFAULT_MODELS_CATALOG_URL;
	const cacheTtlMs = options.cacheTtlMs ?? DEFAULT_MODELS_CATALOG_CACHE_TTL_MS;
	const includeClineCloudModels = options.includeClineCloudModels === true;
	const cacheKey = `${url}\0cloud=${includeClineCloudModels}`;
	const now = Date.now();

	const cached = MODELS_CATALOG_CACHE.get(cacheKey);
	if (cached && cached.expiresAt > now) {
		return cached.data;
	}

	const inFlight = MODELS_CATALOG_IN_FLIGHT.get(cacheKey);
	if (inFlight) {
		return inFlight;
	}

	const request = fetchLiveModelsCatalog(url, includeClineCloudModels)
		.then((data) => {
			MODELS_CATALOG_CACHE.set(cacheKey, {
				data,
				expiresAt: now + cacheTtlMs,
			});
			return data;
		})
		.finally(() => {
			MODELS_CATALOG_IN_FLIGHT.delete(cacheKey);
		});

	MODELS_CATALOG_IN_FLIGHT.set(cacheKey, request);
	return request;
}

export function clearLiveModelsCatalogCache(url?: string): void {
	if (url) {
		for (const includeClineCloudModels of [false, true]) {
			const cacheKey = `${url}\0cloud=${includeClineCloudModels}`;
			MODELS_CATALOG_CACHE.delete(cacheKey);
			MODELS_CATALOG_IN_FLIGHT.delete(cacheKey);
		}
		return;
	}

	MODELS_CATALOG_CACHE.clear();
	MODELS_CATALOG_IN_FLIGHT.clear();
}

export function clearPrivateModelsCatalogCache(): void {
	PRIVATE_MODELS_CACHE.clear();
	PRIVATE_MODELS_IN_FLIGHT.clear();
}

function toRuntimeProviderDefaults(
	manifests: ReturnType<typeof getOpenAICompatibleProviderManifests>,
): Record<string, ProviderDefaults> {
	return Object.fromEntries(
		Object.entries(manifests).map(([providerId, manifest]) => [
			providerId,
			{
				baseUrl: manifest.baseUrl,
				modelId: manifest.modelId,
				capabilities: toRuntimeCapabilities(manifest.capabilities),
			},
		]),
	);
}

export const OPENAI_COMPATIBLE_PROVIDERS: Record<string, ProviderDefaults> =
	toRuntimeProviderDefaults(getOpenAICompatibleProviderManifests());

export function getProviderConfig(
	providerId: string,
): ProviderDefaults | undefined {
	const manifest = getBuiltInProviderManifest(providerId);
	if (!manifest) {
		return undefined;
	}

	return {
		baseUrl: manifest.baseUrl || undefined,
		modelId: manifest.modelId,
		knownModels: manifest.knownModels,
		capabilities: toRuntimeCapabilities(manifest.capabilities),
	};
}

export async function resolveProviderConfig(
	providerId: string,
	modelCatalog?: ModelCatalogConfig,
	config?: ProviderConfig,
): Promise<ProviderDefaults | undefined> {
	const defaults = getProviderConfig(providerId);
	if (!defaults) {
		return undefined;
	}

	try {
		const hasPublicFetcher = hasPublicProviderModelFetcher(providerId);
		const liveCatalog =
			modelCatalog?.loadLatestOnInit && !hasPublicFetcher
				? await getLiveModelsCatalog(modelCatalog)
				: undefined;
		const liveModels = liveCatalog
			? resolveCatalogModels(providerId, liveCatalog)
			: {};
		const privateModels =
			config && shouldLoadPrivateModels(providerId, modelCatalog, config)
				? await getPrivateProviderModels(providerId, modelCatalog, config)
				: {};
		// Live model sources (optionally authenticated) run whenever `modelsSourceUrl`
		// or a public model fetcher is registered for the provider — even if the caller
		// didn't pass a `config`. Falls back to the spec's default base URL so a fresh
		// install still hits the default endpoint. Unless the caller opted into
		// `failOnError`, failures are swallowed below so an unreachable server just
		// leaves the picker on the bundled catalog.
		const hasPublicModelSource =
			Boolean(
				Llms.MODEL_COLLECTIONS_BY_PROVIDER_ID[providerId]?.provider
					.modelsSourceUrl,
			) || hasPublicFetcher;
		const publicConfig: ProviderConfig | undefined = hasPublicModelSource
			? (config ?? {
					providerId: providerId as ProviderConfig["providerId"],
					modelId: defaults.modelId,
					baseUrl: defaults.baseUrl,
				})
			: config;
		const publicModels = publicConfig
			? await getPublicProviderModels(
					providerId,
					modelCatalog,
					publicConfig,
				).catch((error: unknown) => {
					if (modelCatalog?.failOnError) throw error;
					return {};
				})
			: {};
		const knownModels = await mergeKnownModels(
			providerId,
			defaults.knownModels,
			liveModels,
			privateModels,
			publicModels,
			config?.knownModels,
		);

		return {
			...defaults,
			knownModels,
		};
	} catch (error) {
		if (modelCatalog?.failOnError) {
			throw error;
		}
		if (providerId === "litellm") {
			return {
				...defaults,
				knownModels: {},
			};
		}
		return defaults;
	}
}
