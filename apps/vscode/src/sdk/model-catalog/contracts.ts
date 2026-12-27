/**
 * SDK-backed Model Catalog — Contracts
 *
 * This file is the type-level contract for the model catalog system. Every
 * load-bearing invariant that can be expressed in the type system lives here.
 * Behavior is implemented elsewhere; this file has no runtime side effects.
 *
 * If you are about to write a value cast like `x as ProviderId` or
 * `x as Fingerprint` outside the parse/compute boundary functions, stop and
 * raise a checkpoint. The branded types in this file exist precisely so
 * those casts are never necessary or correct.
 */

import type { ModelInfo } from "@shared/api"
import type { Mode } from "@shared/storage/types"

// ---------------------------------------------------------------------------
// Branded primitives
// ---------------------------------------------------------------------------

declare const ProviderIdBrand: unique symbol
declare const KnownProviderIdBrand: unique symbol
declare const FingerprintBrand: unique symbol

/**
 * A provider identifier. Branded so it cannot be fabricated from a raw
 * `string` without going through `parseProviderId`.
 *
 * Invariant: every `ProviderId` was at some point produced by
 * `parseProviderId`. The string is trimmed and lowercased for
 * config/storage portability.
 */
export type ProviderId = string & { readonly [ProviderIdBrand]: void }

/**
 * A `ProviderId` we recognize from `ApiProvider`. Sub-brand of `ProviderId`.
 * Distinguishing "known" from "any" lets us write functions that require a
 * known provider without re-validating, while still accepting arbitrary
 * provider ids (e.g. custom SDK providers) where openness is correct.
 */
export type KnownProviderId = ProviderId & { readonly [KnownProviderIdBrand]: void }

/**
 * Cache-key payload. Branded string. Built only by `computeConfigFingerprint`
 * and equality-compared. Opaque to consumers.
 *
 * Invariant: `computeConfigFingerprint` is total and pure. The same
 * `(providerId, EffectiveProviderConfig)` produces the same fingerprint;
 * different inputs produce different fingerprints (up to hash collision).
 * Raw secrets never appear in the fingerprint output.
 */
export type Fingerprint = string & { readonly [FingerprintBrand]: void }

// ---------------------------------------------------------------------------
// Effective provider config
// ---------------------------------------------------------------------------

/**
 * Effective configuration for a provider, with all overlays (remote config,
 * secrets, defaults) applied. Produced only by `ProviderConfigStore.read`.
 *
 * Invariants:
 *  - `providerId` is the id of the provider this config describes.
 *  - Secrets (apiKey, auth.accessToken) are *included* on the host;
 *    redaction happens at the RPC serialization boundary, not inside the
 *    store. Callers serializing this type across a boundary are responsible
 *    for redaction.
 *  - Two reads with no intervening write return structurally equal values.
 *  - Consumers must not mutate. The shape is `Readonly`.
 *
 * Mode-dependent selection is *not* part of this type. Use
 * `ProviderConfigStore.readSelection(providerId, mode)`.
 */
export interface AwsProviderConfig {
	readonly accessKey?: string
	readonly secretKey?: string
	readonly sessionToken?: string
	readonly authentication?: "iam" | "api-key" | "apikey" | "profile" | string
	readonly profile?: string
	readonly usePromptCache?: boolean
	readonly endpoint?: string
	readonly customModelBaseId?: string
	readonly useCrossRegionInference?: boolean
	readonly useGlobalInference?: boolean
}

export interface GcpProviderConfig {
	readonly projectId?: string
	readonly region?: string
}

export interface EffectiveProviderConfig {
	readonly providerId: ProviderId
	readonly apiKey?: string
	readonly baseUrl?: string
	readonly apiLine?: string
	readonly headers?: Readonly<Record<string, string>>
	readonly region?: string
	readonly aws?: AwsProviderConfig
	readonly gcp?: GcpProviderConfig
	/**
	 * Provider-level context window (providers.json `contextWindow`).
	 * Provider-neutral: for Ollama it maps to `options.num_ctx` at the
	 * vendor boundary.
	 */
	readonly contextWindow?: number
	/**
	 * The reasoning effort a session started now would request, derived from
	 * providers.json `reasoning` the same way the session factory reads it.
	 * Absent when no level is requested and the provider or model default
	 * applies.
	 */
	readonly reasoningEffort?: "none" | "low" | "medium" | "high" | "xhigh"
	/**
	 * OAuth-style auth bundle (e.g. cline provider's WorkOS token).
	 * Compatible with `apiKey`; some providers populate both.
	 */
	readonly auth?: {
		readonly accessToken?: string
		readonly refreshToken?: string
		readonly accountId?: string
	}
	/**
	 * Provider-specific extras. Prefer adding a typed top-level field over
	 * expanding this map. Used as a compatibility escape hatch during
	 * migration.
	 */
	readonly extras?: Readonly<Record<string, unknown>>
}

/**
 * A patch describing a field-level write to `ProviderConfigStore`.
 *
 * Invariant: `ProviderConfigPatch` cannot describe a model selection. The
 * type does not contain `modelId` or per-model overrides. To write a
 * selection, use `commitSelection`, which is a structurally distinct method
 * on the store.
 *
 * Empty patches are allowed and are no-ops. A field present with value
 * `null` means "clear this field"; an absent field means "leave unchanged."
 */
interface ProviderReasoningPatch {
	readonly enabled?: boolean
	readonly effort?: string // "none" | "low" | "medium" | "high" | "xhigh"
	readonly budgetTokens?: number
}

export interface ProviderConfigPatch {
	readonly apiKey?: string | null
	readonly baseUrl?: string | null
	readonly apiLine?: string | null
	readonly headers?: Readonly<Record<string, string>> | null
	readonly region?: string | null
	readonly aws?: AwsProviderConfig | null
	readonly gcp?: GcpProviderConfig | null
	readonly contextWindow?: number | null
	readonly auth?: {
		readonly accessToken?: string
		readonly refreshToken?: string
		readonly accountId?: string
	} | null
	readonly reasoning?: ProviderReasoningPatch | null
	readonly extras?: Readonly<Record<string, unknown>> | null
}

// ---------------------------------------------------------------------------
// Model selection
// ---------------------------------------------------------------------------

/** Per-model metadata overrides authored by the user for custom models. */
export interface ModelSelectionOverrides {
	readonly name?: string
	readonly maxTokens?: number
	readonly contextWindow?: number
	readonly maxInputTokens?: number
	readonly capabilities?: readonly string[]
	readonly supportsVision?: boolean
	readonly supportsAttachments?: boolean
	readonly supportsReasoning?: boolean
	readonly inputPrice?: number
	readonly outputPrice?: number
	readonly cacheReadsPrice?: number
	readonly cacheWritesPrice?: number
	readonly temperature?: number
	readonly apiFormat?: ModelInfo["apiFormat"]
}

/** An explicit edit to stored fields; absent fields are not changed. */
export interface ModelOverridePatch {
	readonly set?: ModelSelectionOverrides
	readonly clearFields: readonly (keyof ModelSelectionOverrides)[]
}

/**
 * A user's committed model selection. The committed write stores only the
 * selected model id plus optional user-authored overrides. `ModelInfo` is
 * derived by the host from the SDK catalog, then layered with `models.json`
 * overrides, then per-provider safe fallback metadata.
 *
 * Invariants:
 *  - The webview does not commit a `ModelInfo` snapshot.
 *  - Catalog metadata updates may affect the resolved `ModelInfo` for an
 *    existing selection unless the user has explicitly overridden the field.
 */
export interface ModelSelection {
	readonly providerId: ProviderId
	readonly modelId: string
	readonly overrides?: ModelSelectionOverrides
	/** Mutually exclusive with overrides and overridePatch. */
	readonly inheritOverridesFromModelId?: string
	/** Mutually exclusive with overrides and inheritOverridesFromModelId. */
	readonly overridePatch?: ModelOverridePatch
}

/** A committed selection as read back by consumers that need display/runtime metadata. */
export interface ResolvedModelSelection extends ModelSelection {
	readonly modelInfo: ModelInfo
	/**
	 * Where the base `modelInfo` came from, before overrides were applied:
	 *
	 *  - "catalog"  — SDK catalog metadata (generated snapshot, registry, or live host cache).
	 *  - "state"    — the mode-specific `*ModeModelInfo` snapshot persisted by
	 *    the host at selection time. Authoritative for dynamic-list providers
	 *    (openrouter, litellm, requesty, …) whose models are not in the static
	 *    catalog.
	 *  - "fallback" — provider-safe defaults fabricated because nothing better
	 *    was available. Consumers should treat a "fallback" resolution without
	 *    overrides as weak data and prefer live catalog lookups over it.
	 */
	readonly modelInfoSource?: "catalog" | "state" | "fallback"
	/**
	 * The base metadata `modelInfo` was resolved from, before overrides were
	 * applied. Persisted (rather than the resolved value) into the legacy
	 * state snapshot so that deleting an override cannot resurrect it from a
	 * snapshot it was previously baked into.
	 */
	readonly baseModelInfo?: ModelInfo
}

// ---------------------------------------------------------------------------
// Change events
// ---------------------------------------------------------------------------

/**
 * Event fired by `ProviderConfigStore.subscribe` after a committed write.
 * `kind` discriminates field writes from selection commits, so listeners
 * can react appropriately without re-reading.
 */
export type ProviderConfigChange =
	| {
			readonly kind: "fields"
			readonly providerId: ProviderId
			readonly config: EffectiveProviderConfig
	  }
	| {
			readonly kind: "selection"
			readonly providerId: ProviderId
			readonly mode: Mode
			readonly selection: ResolvedModelSelection
	  }

export type ProviderConfigChangeListener = (event: ProviderConfigChange) => void

/**
 * Standard disposable for subscription handles.
 */
export interface Disposable {
	dispose(): void
}

// ---------------------------------------------------------------------------
// Provider listings
// ---------------------------------------------------------------------------

/**
 * Lightweight provider entry returned by `ProviderCatalog.listProviders`.
 * Drives the top-level provider picker dropdown. Does *not* include the
 * full model list; use `resolveModels` for that.
 */
/**
 * SDK-driven hint for how to display per-token / total cost in the UI.
 * Mirrors `ProviderUsageCostDisplay` from `@cline/llms` and the CLI's
 * `shouldShowCliUsageCost` consumer. Anything other than `"show"` means
 * downstream UIs MUST suppress per-token pricing rows (in model info
 * cards) and total-cost lines (in task summaries / status bars);
 * `"subscription"` additionally signals that usage is covered by the
 * user's subscription (e.g. ClinePass, ChatGPT Plus/Pro).
 */
export type UsageCostDisplay = "show" | "hide" | "subscription"

export interface ProviderListing {
	readonly id: ProviderId
	readonly name: string
	readonly defaultModelId?: string
	readonly family?: string
	readonly protocol?: string
	readonly authDescription?: string
	readonly baseUrlDescription?: string
	/**
	 * Whether arbitrary model ids are meaningful for this provider. Drives
	 * the manual-entry affordance in `ModelPickerWithManualEntry`.
	 *
	 * Example: Ollama, LM Studio, LiteLLM, OpenAI-compatible → true.
	 * Anthropic, DeepSeek, Gemini → false.
	 */
	readonly allowsCustomModelIds: boolean
	/**
	 * SDK-driven hint for per-token / total cost display. See
	 * {@link UsageCostDisplay}. Defaults to `"show"` when the SDK does not
	 * set `metadata.usageCostDisplay`.
	 */
	readonly usageCostDisplay: UsageCostDisplay
}

// ---------------------------------------------------------------------------
// Catalog results
// ---------------------------------------------------------------------------

/**
 * Source of a model-list result. Observability counterpart to the cache
 * record. Logged but not used for control flow.
 */
type CatalogSource = "sdk-dynamic" | "sdk-bundled" | "extension-dynamic" | "legacy-static" | "host-adapter"

/**
 * Structured error from `resolveModels`. Carries enough information to
 * render an actionable picker state. Does not include raw SDK errors; the
 * catalog's boundary parser translates SDK errors into this shape.
 */
export interface CatalogError {
	readonly kind: "network" | "auth" | "shape" | "config" | "unknown"
	readonly message: string
	/**
	 * Optional provider-side error code (e.g. HTTP status). Informational
	 * only; UI should not switch on it.
	 */
	readonly code?: string
}

/**
 * Result of `ProviderCatalog.resolveModels`. Discriminated by `ok`.
 *
 * Invariant: a `ProviderModelsResult` always carries the `configFingerprint`
 * it was computed against. Consumers compare fingerprints, not timestamps,
 * to decide whether to apply a result.
 */
export type ProviderModelsResult =
	| {
			readonly ok: true
			readonly providerId: ProviderId
			readonly configFingerprint: Fingerprint
			readonly models: ReadonlyMap<string, ModelInfo>
			readonly defaultModelId: string
			readonly source: CatalogSource
			readonly fetchedAt: number
	  }
	| {
			readonly ok: false
			readonly providerId: ProviderId
			readonly configFingerprint: Fingerprint
			readonly error: CatalogError
			readonly fetchedAt: number
	  }

/**
 * Event fired by `ProviderCatalog.subscribe` whenever a `resolveModels`
 * call completes for the subscribed provider.
 */
export interface ProviderModelsEvent {
	readonly providerId: ProviderId
	readonly result: ProviderModelsResult
}

// ---------------------------------------------------------------------------
// The two abstractions
// ---------------------------------------------------------------------------

/**
 * Read-only view of `ProviderConfigStore`. Held by `ProviderCatalog` so the
 * catalog is read-only with respect to the store by type — it can never write.
 *
 * If a future need arises to grant a non-store consumer write access,
 * pass it the full `ProviderConfigStore` interface explicitly; do not
 * widen this reader type.
 */
export interface ProviderConfigReader {
	read(providerId: ProviderId): EffectiveProviderConfig
	readSelection(providerId: ProviderId, mode: Mode): ResolvedModelSelection | undefined
	subscribe(listener: ProviderConfigChangeListener): Disposable
}

/**
 * The provider configuration store. Owns and serializes all writes to
 * user-edited provider configuration fields and committed model selections.
 *
 * Storage strategy is private. Implementations decide whether each field
 * lives in StateManager, providers.json, remote config overlays, or
 * elsewhere. Consumers must not name the storage layout.
 *
 * Invariants (also documented per method):
 *  - I1. `read(p)` after `write(p, patch)` reflects `patch`. Always.
 *  - I2. `commitSelection` is the only producer of selection events.
 *  - I3. `write` cannot produce a selection event.
 *  - I4. Two reads with no intervening write are structurally equal.
 *  - I5. Subscribers fire synchronously before the write that triggered
 *    them returns.
 *  - I6. Secrets do not cross serialization boundaries; that is the
 *    responsibility of the caller crossing the boundary (e.g. RPC handler).
 */
export interface ProviderConfigStore extends ProviderConfigReader {
	/**
	 * Update fields. In-memory cache is updated before this returns; disk
	 * persistence is debounced. Returns the new effective config.
	 *
	 * I3: `write` does not accept selection fields by type, so it cannot
	 * commit a selection. Listeners receive a `"fields"` event, not a
	 * `"selection"` event.
	 */
	write(providerId: ProviderId, patch: ProviderConfigPatch): EffectiveProviderConfig

	/**
	 * Commit a model ID atomically with optional user-authored overrides.
	 * Supplying overrides replaces that model's stored override entry; omitting
	 * them leaves the existing entry unchanged.
	 *
	 * `baseModelInfoHint` is the exact host-resolved catalog metadata selected
	 * by the user. It is authoritative for that commit, including when a
	 * private/dynamic provider reuses an id from the static SDK registry. It is
	 * not user-authored and must never be persisted as an override.
	 *
	 * I2: refresh handlers do not have access to this method by type, since
	 * `ProviderCatalog` holds only a `ProviderConfigReader`.
	 */
	commitSelection(providerId: ProviderId, mode: Mode, selection: ModelSelection, baseModelInfoHint?: ModelInfo): void
}

/**
 * The provider model catalog. Resolves model lists and provider listings
 * from the SDK (and host adapters where applicable). Manages a
 * fingerprint-keyed cache and in-flight request dedup internally.
 *
 * Invariants (also documented per method):
 *  - C1. Holds a `ProviderConfigReader`, not a `ProviderConfigStore`.
 *    Cannot write to the store. Enforced by type.
 *  - C2. Every result carries the `configFingerprint` it was computed
 *    against.
 *  - C3. Cache and in-flight maps are keyed by `${providerId}:${fingerprint}`.
 *  - C4. Reacts to store changes by invalidating non-matching fingerprints;
 *    does not invalidate the user's selection.
 *  - C5. Never writes selection.
 *  - C6. Validates SDK responses at the boundary; malformed responses
 *    produce `CatalogError`, not malformed downstream data.
 */
export interface ProviderCatalog {
	/**
	 * List providers available from the SDK catalog. Used by the top-level
	 * provider picker.
	 */
	listProviders(): Promise<ReadonlyArray<ProviderListing>>

	/**
	 * Clear cached provider listings so the next list request re-applies
	 * feature-flag-gated provider visibility.
	 */
	invalidateProviderListings(): void

	/**
	 * Resolve models for a provider given the current effective config.
	 * Reads effective config from the store; callers do not pass it.
	 *
	 * `forceRefresh: true` bypasses cache for the current fingerprint;
	 * in-flight dedup is still honored.
	 */
	resolveModels(providerId: ProviderId, options?: { readonly forceRefresh?: boolean }): Promise<ProviderModelsResult>

	/**
	 * Synchronous, non-fetching peek of the catalog cache. Returns the
	 * cached model list for the given provider's *current* effective
	 * config fingerprint, or `undefined` if no cached entry exists. Used
	 * by hot-path handlers (e.g. `resolveModelInfo`) that must respond
	 * without awaiting a network or live-catalog refresh.
	 *
	 * Callers that need an authoritative result should `resolveModels`
	 * instead; peek is a best-effort optimization and may return stale
	 * data immediately after a config-change invalidation.
	 */
	peekModels(providerId: ProviderId): ProviderModelsResult | undefined

	/**
	 * Subscribe to model-list updates for a provider. Fires after each
	 * `resolveModels` completion for that provider.
	 */
	subscribe(providerId: ProviderId, listener: (event: ProviderModelsEvent) => void): Disposable
}

// ---------------------------------------------------------------------------
// Re-exports
// ---------------------------------------------------------------------------

export type { Mode, ModelInfo }
