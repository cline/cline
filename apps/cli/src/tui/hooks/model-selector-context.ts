import type { Llms } from "@cline/core";
import { CANONICAL_OPENAI_COMPATIBLE_PROVIDER } from "../../utils/openai-compatible-client";
import {
	buildModelOptions,
	type ModelOption,
} from "../components/model-selector/model-options";

/**
 * Build picker options for model IDs returned by `/models` discovery.
 *
 * The endpoint only tells us which IDs exist. When an ID is already in the
 * provider's known catalog we keep that metadata (reasoning capability, token
 * limits, family, display name) instead of dropping it. Only genuinely new
 * IDs fall back to a minimal `{ id, name: id }` descriptor.
 */
export function buildDiscoveredModelOptions(
	modelIds: string[],
	knownModels?: Record<string, Llms.ModelInfo>,
): ModelOption[] {
	const discovered = Object.fromEntries(
		modelIds.map((id) => {
			const catalogModel = knownModels?.[id];
			return [id, catalogModel ? { ...catalogModel, id } : { id, name: id }];
		}),
	) as Record<string, Llms.ModelInfo>;
	return buildModelOptions(discovered);
}

export interface ResolvedModelSelectorContext {
	providerDisplayName: string;
	catalogModelOptions: ModelOption[];
	endpointModelOptions: ModelOption[];
	providerIsOpenAiCompatible: boolean;
	/** Options the picker shows: discovered models override the catalog. */
	modelOptions: ModelOption[];
}

export interface ResolveModelSelectorContextDeps {
	getProviderDisplayName: (providerId: string) => Promise<string>;
	isOpenAiCompatibleClient: (providerId: string) => Promise<boolean>;
	fetchModelIds: (providerId: string) => Promise<string[]>;
}

/**
 * Resolve the model-selection context for the current provider.
 *
 * This is the discovery gate used by `openModelSelector`: only OpenAI-compatible
 * providers hit the endpoint `/models` route, and discovered models replace the
 * catalog only when discovery returns something.
 */
export async function resolveModelSelectorContext(
	input: {
		providerId: string;
		knownModels?: Record<string, Llms.ModelInfo>;
	},
	deps: ResolveModelSelectorContextDeps,
): Promise<ResolvedModelSelectorContext> {
	const catalogModelOptions = buildModelOptions(input.knownModels);
	const providerDisplayName = await deps.getProviderDisplayName(
		input.providerId,
	);
	const providerIsOpenAiCompatible = await deps.isOpenAiCompatibleClient(
		input.providerId,
	);

	const endpointModelOptions = providerIsOpenAiCompatible
		? buildDiscoveredModelOptions(
				await deps.fetchModelIds(input.providerId),
				input.knownModels,
			)
		: [];

	return {
		providerDisplayName,
		catalogModelOptions,
		endpointModelOptions,
		providerIsOpenAiCompatible,
		modelOptions:
			endpointModelOptions.length > 0
				? endpointModelOptions
				: catalogModelOptions,
	};
}

/**
 * Manual model-id entry is the fallback for OpenAI-compatible providers whose
 * `/models` discovery returned nothing.
 *
 * The canonical `openai-compatible` provider keeps its historical behavior: an
 * empty or failed discovery always drops to manual entry, even when a normal
 * refresh has populated its built-in catalog. Custom providers keep that
 * catalog instead, and only fall back to manual entry when the catalog is
 * empty as well.
 */
export function shouldUseManualModelInput(context: {
	providerId: string;
	providerIsOpenAiCompatible: boolean;
	endpointModelOptions: ModelOption[];
	catalogModelOptions: ModelOption[];
}): boolean {
	if (
		!context.providerIsOpenAiCompatible ||
		context.endpointModelOptions.length > 0
	) {
		return false;
	}

	if (context.providerId === CANONICAL_OPENAI_COMPATIBLE_PROVIDER) return true;

	return context.catalogModelOptions.length === 0;
}
