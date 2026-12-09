import { describe, expect, it, vi } from "vitest";

const getProviderSettingsMock = vi.fn();

vi.mock("@cline/core", () => {
	return {
		ProviderSettingsManager: class {
			getProviderSettings = getProviderSettingsMock;
		},
	};
});

describe("isOpenAiCompatibleClient", () => {
	it("returns true for the canonical openai-compatible provider id without reading settings", async () => {
		const { isOpenAiCompatibleClient } = await import(
			"./openai-compatible-client"
		);
		expect(isOpenAiCompatibleClient("openai-compatible")).toBe(true);
		expect(getProviderSettingsMock).not.toHaveBeenCalled();
	});

	it("returns true for a custom provider with explicit client: openai-compatible", async () => {
		getProviderSettingsMock.mockReset();
		getProviderSettingsMock.mockReturnValue({
			provider: "customname",
			client: "openai-compatible",
			apiKey: "customkey",
			model: "defaultmodel",
		});

		const { isOpenAiCompatibleClient } = await import(
			"./openai-compatible-client"
		);
		expect(isOpenAiCompatibleClient("customname")).toBe(true);
		expect(getProviderSettingsMock).toHaveBeenCalledWith("customname");
	});

	it("returns true for a custom provider with protocol: openai-chat and no explicit client", async () => {
		getProviderSettingsMock.mockReset();
		getProviderSettingsMock.mockReturnValue({
			provider: "customname",
			protocol: "openai-chat",
			apiKey: "customkey",
			// No client field — should resolve to openai-compatible via protocol
		});

		const { isOpenAiCompatibleClient } = await import(
			"./openai-compatible-client"
		);
		expect(isOpenAiCompatibleClient("customname")).toBe(true);
	});

	it("returns false for a custom provider with protocol: openai-responses (maps to openai)", async () => {
		getProviderSettingsMock.mockReset();
		getProviderSettingsMock.mockReturnValue({
			provider: "customname",
			protocol: "openai-responses",
			// No client field — should resolve to "openai", not openai-compatible
		});

		const { isOpenAiCompatibleClient } = await import(
			"./openai-compatible-client"
		);
		expect(isOpenAiCompatibleClient("customname")).toBe(false);
	});

	it("returns true for a custom provider with no client and no protocol (defaults to openai-compatible)", async () => {
		getProviderSettingsMock.mockReset();
		getProviderSettingsMock.mockReturnValue({
			provider: "customname",
			// No client, no protocol — should default to openai-compatible
		});

		const { isOpenAiCompatibleClient } = await import(
			"./openai-compatible-client"
		);
		expect(isOpenAiCompatibleClient("customname")).toBe(true);
	});

	it("returns false for a non-openai-compatible custom provider", async () => {
		getProviderSettingsMock.mockReset();
		getProviderSettingsMock.mockReturnValue({
			provider: "my-anthropic",
			client: "anthropic",
		});

		const { isOpenAiCompatibleClient } = await import(
			"./openai-compatible-client"
		);
		expect(isOpenAiCompatibleClient("my-anthropic")).toBe(false);
	});

	it("returns false for a provider with no stored settings", async () => {
		getProviderSettingsMock.mockReset();
		getProviderSettingsMock.mockReturnValue(undefined);

		const { isOpenAiCompatibleClient } = await import(
			"./openai-compatible-client"
		);
		expect(isOpenAiCompatibleClient("unknown-provider")).toBe(false);
	});

	it("returns false when ProviderSettingsManager throws", async () => {
		getProviderSettingsMock.mockReset();
		getProviderSettingsMock.mockImplementation(() => {
			throw new Error("settings file corrupted");
		});

		const { isOpenAiCompatibleClient } = await import(
			"./openai-compatible-client"
		);
		expect(isOpenAiCompatibleClient("broken-provider")).toBe(false);
	});
});
