import { ProviderSettingsManager } from "@cline/core";
import { describe, expect, it } from "vitest";
import { isOpenAiCompatibleClient } from "./openai-compatible-client";

function saveProvider(settings: Record<string, unknown>): void {
	new ProviderSettingsManager().saveProviderSettings({
		model: "test-model",
		...settings,
	});
}

describe("isOpenAiCompatibleClient", () => {
	it("returns true for the canonical openai-compatible provider", async () => {
		await expect(isOpenAiCompatibleClient("openai-compatible")).resolves.toBe(
			true,
		);
	});

	it("keeps built-in providers on their own client even when stored settings omit client", async () => {
		for (const providerId of [
			"anthropic",
			"openai-native",
			"gemini",
			"bedrock",
			"openrouter",
		]) {
			// Simulate a persisted provider entry without a `client` field. The
			// authoritative registry still resolves each built-in to its own
			// client, so none of these may be treated as openai-compatible.
			saveProvider({ provider: providerId });
			await expect(isOpenAiCompatibleClient(providerId)).resolves.toBe(false);
		}
	});

	it("returns true for a custom provider with explicit client: openai-compatible", async () => {
		saveProvider({
			provider: "custom-explicit-openai",
			client: "openai-compatible",
			baseUrl: "https://api.example.com",
		});
		await expect(
			isOpenAiCompatibleClient("custom-explicit-openai"),
		).resolves.toBe(true);
	});

	it("returns true for a custom provider with protocol: openai-chat and no explicit client", async () => {
		saveProvider({
			provider: "custom-openai-chat",
			protocol: "openai-chat",
			baseUrl: "https://api.example.com",
		});
		await expect(isOpenAiCompatibleClient("custom-openai-chat")).resolves.toBe(
			true,
		);
	});

	it("returns false for a custom provider with protocol: openai-responses (resolves to openai)", async () => {
		saveProvider({
			provider: "custom-openai-responses",
			protocol: "openai-responses",
			baseUrl: "https://api.example.com",
		});
		await expect(
			isOpenAiCompatibleClient("custom-openai-responses"),
		).resolves.toBe(false);
	});

	it("returns false for a custom provider with a non-openai-compatible client", async () => {
		saveProvider({
			provider: "custom-anthropic",
			client: "anthropic",
			baseUrl: "https://api.example.com",
		});
		await expect(isOpenAiCompatibleClient("custom-anthropic")).resolves.toBe(
			false,
		);
	});

	it("returns false for a provider with no registered settings", async () => {
		await expect(isOpenAiCompatibleClient("unknown-provider")).resolves.toBe(
			false,
		);
	});
});
