import type { ProviderSettings } from "@cline/core";
import { ProviderSettingsManager } from "@cline/core";

/**
 * Resolves the effective client for a provider settings object.
 * Mirrors the resolution logic from local-provider-registry.ts:
 * - Explicit client field takes precedence
 * - Otherwise, protocol "openai-responses" maps to "openai"
 * - All other protocols default to "openai-compatible"
 */
function resolveEffectiveClient(
	settings: ProviderSettings | undefined,
): string | undefined {
	if (!settings) return undefined;

	// Explicit client field
	if (settings.client) {
		return settings.client;
	}

	// Protocol-based default (mirrors resolveProviderClient logic)
	if (settings.protocol === "openai-responses") {
		return "openai";
	}

	// Default to openai-compatible for all other cases
	return "openai-compatible";
}

/**
 * Check if a provider uses the openai-compatible client by reading its
 * stored settings metadata. This allows custom providers with
 * `client: "openai-compatible"` (or effective openai-compatible via protocol)
 * to be detected, not just providers named exactly "openai-compatible".
 *
 * @param providerId - The provider ID to check
 * @returns true if the provider's effective client is "openai-compatible"
 */
export function isOpenAiCompatibleClient(providerId: string): boolean {
	// Fast path: the canonical openai-compatible provider always matches
	if (providerId === "openai-compatible") {
		return true;
	}

	try {
		const manager = new ProviderSettingsManager();
		const settings = manager.getProviderSettings(providerId);
		return resolveEffectiveClient(settings) === "openai-compatible";
	} catch {
		// If we can't read settings, fall back to false
		return false;
	}
}
