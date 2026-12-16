import { Llms, ProviderSettingsManager } from "@cline/core";

export const CANONICAL_OPENAI_COMPATIBLE_PROVIDER = "openai-compatible";

/**
 * Check whether a provider should be treated as an OpenAI-compatible endpoint
 * for `/models` discovery and manual model-id fallback.
 *
 * The client resolution is delegated to the shared `@cline/llms` registry
 * (`Llms.getProvider`) instead of re-implementing its fallback rules here.
 * That keeps built-in providers on their own dedicated client/catalog: a
 * built-in such as `anthropic` with stored settings that omit `client` must
 * not be mistaken for `openai-compatible`. Only the canonical
 * `openai-compatible` built-in and custom providers that the registry resolves
 * to the `openai-compatible` client match.
 *
 * @param providerId - The provider ID to check
 * @returns true if the provider serves an OpenAI-compatible endpoint
 */
export async function isOpenAiCompatibleClient(
	providerId: string,
): Promise<boolean> {
	// Built-in providers keep their own client and model catalog. Only the
	// canonical openai-compatible provider is a free-form endpoint.
	if (Llms.isBuiltInProviderId(providerId)) {
		return providerId === CANONICAL_OPENAI_COMPATIBLE_PROVIDER;
	}

	// Touch the settings store so custom providers that only exist in
	// settings.json get registered in the shared registry before we read it.
	// The registry itself decides the effective client (explicit `client`,
	// then protocol fallback for custom providers).
	try {
		new ProviderSettingsManager().getProviderSettings(providerId);
	} catch {
		// Unreadable settings should not block an authoritative registry lookup.
	}

	const provider = await Llms.getProvider(providerId);
	return provider?.client === "openai-compatible";
}
