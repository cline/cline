import type { Llms } from "@cline/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelOption } from "../components/model-selector/model-options";
import {
	buildDiscoveredModelOptions,
	type ResolveModelSelectorContextDeps,
	resolveModelSelectorContext,
	shouldUseManualModelInput,
} from "./model-selector-context";

const getProviderConfigMock = vi.fn();

vi.mock("@cline/core", () => ({
	ProviderSettingsManager: class {
		getProviderConfig = getProviderConfigMock;
	},
}));

type KnownModels = Record<string, Llms.ModelInfo>;

const reasoningModel = {
	name: "Reasoning Model",
	capabilities: ["reasoning"],
} as unknown as Llms.ModelInfo;

function makeDeps(
	overrides: Partial<ResolveModelSelectorContextDeps> = {},
): ResolveModelSelectorContextDeps {
	return {
		getProviderDisplayName: async (providerId) => `Name:${providerId}`,
		isOpenAiCompatibleClient: async () => true,
		fetchModelIds: async () => [],
		...overrides,
	};
}

function keys(options: ModelOption[]): string[] {
	return options.map((option) => option.key);
}

describe("buildDiscoveredModelOptions", () => {
	it("keeps catalog metadata for known IDs and fills minimal data for new IDs", () => {
		const options = buildDiscoveredModelOptions(
			["reasoning-model", "brand-new"],
			{ "reasoning-model": reasoningModel } as KnownModels,
		);

		const reasoning = options.find(
			(option) => option.key === "reasoning-model",
		);
		expect(reasoning?.name).toBe("Reasoning Model");
		expect(reasoning?.supportsReasoning).toBe(true);

		const fresh = options.find((option) => option.key === "brand-new");
		expect(fresh?.name).toBe("brand-new");
		expect(fresh?.supportsReasoning).toBe(false);
	});
});

describe("resolveModelSelectorContext", () => {
	it("runs discovery for a custom openai-compatible provider and returns discovered models", async () => {
		const fetchModelIds = vi.fn(async () => ["discovered-a", "discovered-b"]);
		const context = await resolveModelSelectorContext(
			{ providerId: "my-custom-gateway" },
			makeDeps({ fetchModelIds }),
		);

		expect(fetchModelIds).toHaveBeenCalledWith("my-custom-gateway");
		expect(keys(context.endpointModelOptions)).toEqual([
			"discovered-a",
			"discovered-b",
		]);
		expect(keys(context.modelOptions)).toEqual([
			"discovered-a",
			"discovered-b",
		]);
	});

	it("preserves catalog metadata for discovered IDs", async () => {
		const context = await resolveModelSelectorContext(
			{
				providerId: "my-custom-gateway",
				knownModels: { "reasoning-model": reasoningModel },
			},
			makeDeps({ fetchModelIds: async () => ["reasoning-model"] }),
		);

		const selected = context.modelOptions.find(
			(option) => option.key === "reasoning-model",
		);
		expect(selected?.supportsReasoning).toBe(true);
		expect(selected?.name).toBe("Reasoning Model");
	});

	it("keeps the catalog when discovery returns nothing for a catalog-backed custom provider", async () => {
		const context = await resolveModelSelectorContext(
			{
				providerId: "my-custom-gateway",
				knownModels: { "catalog-model": reasoningModel },
			},
			makeDeps({ fetchModelIds: async () => [] }),
		);

		expect(context.endpointModelOptions).toEqual([]);
		expect(keys(context.modelOptions)).toEqual(["catalog-model"]);
		expect(
			shouldUseManualModelInput({
				providerId: "my-custom-gateway",
				providerIsOpenAiCompatible: context.providerIsOpenAiCompatible,
				endpointModelOptions: context.endpointModelOptions,
				catalogModelOptions: context.catalogModelOptions,
			}),
		).toBe(false);
	});

	it("falls back to manual input for a custom provider with no catalog and failed discovery", async () => {
		const context = await resolveModelSelectorContext(
			{ providerId: "my-custom-gateway" },
			makeDeps({ fetchModelIds: async () => [] }),
		);

		expect(context.modelOptions).toEqual([]);
		expect(
			shouldUseManualModelInput({
				providerId: "my-custom-gateway",
				providerIsOpenAiCompatible: context.providerIsOpenAiCompatible,
				endpointModelOptions: context.endpointModelOptions,
				catalogModelOptions: context.catalogModelOptions,
			}),
		).toBe(true);
	});

	it("keeps manual input for the canonical openai-compatible provider even when its catalog is populated", async () => {
		const context = await resolveModelSelectorContext(
			{
				providerId: "openai-compatible",
				knownModels: { "gpt-4o": reasoningModel },
			},
			makeDeps({ fetchModelIds: async () => [] }),
		);

		expect(context.providerIsOpenAiCompatible).toBe(true);
		// A normal refresh fills the built-in catalog, which must not be mistaken
		// for a selectable list on the canonical free-form provider.
		expect(keys(context.catalogModelOptions)).toEqual(["gpt-4o"]);
		expect(
			shouldUseManualModelInput({
				providerId: "openai-compatible",
				providerIsOpenAiCompatible: context.providerIsOpenAiCompatible,
				endpointModelOptions: context.endpointModelOptions,
				catalogModelOptions: context.catalogModelOptions,
			}),
		).toBe(true);
	});

	it("does not run discovery or manual input for a non-openai-compatible built-in provider", async () => {
		const fetchModelIds = vi.fn(async () => ["should-not-be-used"]);
		const context = await resolveModelSelectorContext(
			{
				providerId: "anthropic",
				knownModels: { "claude-sonnet": reasoningModel },
			},
			makeDeps({
				isOpenAiCompatibleClient: async () => false,
				fetchModelIds,
			}),
		);

		expect(fetchModelIds).not.toHaveBeenCalled();
		expect(keys(context.modelOptions)).toEqual(["claude-sonnet"]);
		expect(
			shouldUseManualModelInput({
				providerId: "anthropic",
				providerIsOpenAiCompatible: context.providerIsOpenAiCompatible,
				endpointModelOptions: context.endpointModelOptions,
				catalogModelOptions: context.catalogModelOptions,
			}),
		).toBe(false);
	});
});

describe("custom provider discovery transport", () => {
	beforeEach(() => {
		getProviderConfigMock.mockReset();
		vi.stubGlobal("fetch", vi.fn());
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("queries the custom baseUrl with its headers and feeds results into the picker", async () => {
		getProviderConfigMock.mockReturnValue({
			baseUrl: "https://gateway.example.com/v1",
			apiKey: "secret-key",
			headers: { "X-Gateway": "custom" },
		});
		const mockFetch = vi.fn().mockResolvedValue({
			ok: true,
			json: async () => ({ data: [{ id: "custom-model" }] }),
		});
		vi.stubGlobal("fetch", mockFetch);

		const { fetchOpenAiCompatibleModelIds } = await import(
			"../../utils/openai-compatible-models"
		);
		const context = await resolveModelSelectorContext(
			{ providerId: "my-custom-gateway" },
			makeDeps({ fetchModelIds: fetchOpenAiCompatibleModelIds }),
		);

		expect(mockFetch).toHaveBeenCalledWith(
			"https://gateway.example.com/v1/models",
			expect.objectContaining({
				headers: expect.objectContaining({
					"X-Gateway": "custom",
					Authorization: "Bearer secret-key",
				}),
			}),
		);
		expect(keys(context.modelOptions)).toEqual(["custom-model"]);
	});
});
