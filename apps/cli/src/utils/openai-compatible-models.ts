import { ProviderSettingsManager } from "@cline/core";

/**
 * Fetch model IDs from an OpenAI-compatible endpoint's /models path.
 * Uses the provider's stored baseUrl, apiKey, and headers.
 * Returns [] on any failure so callers fall back to catalog or manual input.
 */
export async function fetchOpenAiCompatibleModelIds(
	providerId: string,
): Promise<string[]> {
	try {
		const manager = new ProviderSettingsManager();
		const config = manager.getProviderConfig(providerId, {
			includeKnownModels: false,
		});
		const baseUrl = config?.baseUrl?.trim().replace(/\/+$/, "");
		if (!baseUrl || !URL.canParse(baseUrl)) return [];

		const headers: Record<string, string> = { ...(config?.headers ?? {}) };
		const apiKey = config?.apiKey?.trim();
		if (
			apiKey &&
			!Object.keys(headers).some((h) => h.toLowerCase() === "authorization")
		) {
			headers.Authorization = `Bearer ${apiKey}`;
		}

		const response = await fetch(`${baseUrl}/models`, {
			headers,
			signal: AbortSignal.timeout(5_000),
		});
		if (!response.ok) return [];
		const payload = (await response.json()) as { data?: unknown };
		const list = Array.isArray(payload?.data) ? payload.data : [];
		const ids = list
			.map((model) => {
				const id = (model as { id?: unknown } | null)?.id;
				return typeof id === "string" ? id.trim() : "";
			})
			.filter(Boolean);
		return [...new Set(ids)];
	} catch {
		return [];
	}
}
