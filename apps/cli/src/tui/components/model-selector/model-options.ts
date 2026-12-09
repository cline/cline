import type { Llms } from "@cline/core";

export interface ModelOption {
	key: string;
	name: string;
	maxInputTokens?: number;
	family?: string;
	supportsReasoning: boolean;
}

/** Build model picker options from a provider's known model catalog. */
export function buildModelOptions(
	knownModels?: Record<string, Llms.ModelInfo>,
): ModelOption[] {
	if (!knownModels) return [];
	return Object.entries(knownModels)
		.map(([key, info]) => ({
			key,
			name: info.name ?? key,
			maxInputTokens: info.maxInputTokens ?? info.contextWindow,
			family: info.family,
			supportsReasoning: info.capabilities?.includes("reasoning") ?? false,
		}))
		.sort((a, b) => a.name.localeCompare(b.name));
}
