import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import * as LlmsModels from "@cline/llms";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProviderSettingsManager } from "./provider-settings-manager";

const failReadsOf = vi.hoisted(() => ({
	path: undefined as string | undefined,
}));

vi.mock("node:fs", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:fs")>();
	return {
		...actual,
		readFileSync: ((...args: Parameters<typeof actual.readFileSync>) => {
			if (failReadsOf.path !== undefined && args[0] === failReadsOf.path) {
				throw Object.assign(new Error("EIO: i/o error, read"), { code: "EIO" });
			}
			return actual.readFileSync(...args);
		}) as typeof actual.readFileSync,
	};
});

describe("ProviderSettingsManager", () => {
	const tempDirs: string[] = [];

	afterEach(() => {
		LlmsModels.resetRegistry();
		for (const dir of tempDirs.splice(0)) {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("persists and restores provider settings", () => {
		const tempDir = mkdtempSync(
			path.join(os.tmpdir(), "core-provider-settings-"),
		);
		tempDirs.push(tempDir);
		const filePath = path.join(tempDir, "provider-settings.json");
		const manager = new ProviderSettingsManager({ filePath });

		manager.saveProviderSettings(
			{
				provider: "anthropic",
				model: "claude-sonnet-4-6",
				apiKey: "test-key",
			},
			{ setLastUsed: true },
		);

		const reloaded = new ProviderSettingsManager({ filePath });
		expect(reloaded.getLastUsedProviderSettings()).toEqual({
			provider: "anthropic",
			model: "claude-sonnet-4-6",
			apiKey: "test-key",
		});
		expect(reloaded.getProviderConfig("anthropic")?.providerId).toBe(
			"anthropic",
		);
		expect(reloaded.getProviderConfig("anthropic")?.modelId).toBe(
			"claude-sonnet-4-6",
		);
		expect(reloaded.getProviderConfig("anthropic")?.knownModels).toBeDefined();
		expect(
			reloaded.getProviderConfig("anthropic", { includeKnownModels: false }),
		).not.toHaveProperty("knownModels");
		expect(reloaded.read().providers.anthropic?.tokenSource).toBe("manual");
	});

	it("inherits the previous entry's tokenSource when a save does not pass one", () => {
		const tempDir = mkdtempSync(
			path.join(os.tmpdir(), "core-provider-settings-"),
		);
		tempDirs.push(tempDir);
		const filePath = path.join(tempDir, "provider-settings.json");
		const manager = new ProviderSettingsManager({ filePath });

		manager.saveProviderSettings(
			{ provider: "bedrock", model: "claude-sonnet-4-6" },
			{ setLastUsed: false, tokenSource: "migration" },
		);
		manager.saveProviderSettings(
			{ provider: "bedrock", model: "claude-sonnet-4-6" },
			{ setLastUsed: false },
		);

		expect(manager.read().providers.bedrock?.tokenSource).toBe("migration");
	});

	it("replaces the previous tokenSource when a save passes an explicit one", () => {
		const tempDir = mkdtempSync(
			path.join(os.tmpdir(), "core-provider-settings-"),
		);
		tempDirs.push(tempDir);
		const filePath = path.join(tempDir, "provider-settings.json");
		const manager = new ProviderSettingsManager({ filePath });

		manager.saveProviderSettings(
			{ provider: "bedrock", model: "claude-sonnet-4-6" },
			{ setLastUsed: false, tokenSource: "migration" },
		);
		manager.saveProviderSettings(
			{ provider: "bedrock", model: "claude-sonnet-4-6" },
			{ setLastUsed: false, tokenSource: "manual" },
		);

		expect(manager.read().providers.bedrock?.tokenSource).toBe("manual");
	});

	it("persists voice input selection independently of the chat provider", () => {
		const tempDir = mkdtempSync(
			path.join(os.tmpdir(), "core-provider-settings-"),
		);
		tempDirs.push(tempDir);
		const filePath = path.join(tempDir, "provider-settings.json");
		const manager = new ProviderSettingsManager({ filePath });

		manager.saveProviderSettings(
			{
				provider: "anthropic",
				model: "claude-sonnet-4-6",
				apiKey: "chat-key",
			},
			{ setLastUsed: true },
		);
		manager.setVoiceInputSettings({
			providerId: "elevenlabs",
			modelId: "scribe_v2",
		});

		const reloaded = new ProviderSettingsManager({ filePath });
		expect(reloaded.getVoiceInputSettings()).toEqual({
			providerId: "elevenlabs",
			modelId: "scribe_v2",
		});
		const persisted = JSON.parse(readFileSync(filePath, "utf8")) as Record<
			string,
			unknown
		>;
		expect(persisted).toMatchObject({
			modes: {
				voiceInput: {
					providerId: "elevenlabs",
					modelId: "scribe_v2",
				},
			},
		});
		expect(persisted).not.toHaveProperty("voiceInput");
		expect(reloaded.getLastUsedProviderSettings()?.provider).toBe("anthropic");

		reloaded.setVoiceInputSettings(undefined);
		expect(
			new ProviderSettingsManager({ filePath }).getVoiceInputSettings(),
		).toBe(undefined);
		expect(JSON.parse(readFileSync(filePath, "utf8"))).toMatchObject({
			modes: {},
		});
	});

	it("writes atomically, leaving no temp file behind", () => {
		const tempDir = mkdtempSync(
			path.join(os.tmpdir(), "core-provider-settings-"),
		);
		tempDirs.push(tempDir);
		const filePath = path.join(tempDir, "provider-settings.json");
		const manager = new ProviderSettingsManager({ filePath });

		manager.saveProviderSettings(
			{ provider: "anthropic", apiKey: "test-key" },
			{ setLastUsed: true },
		);

		const siblings = readdirSync(tempDir);
		expect(siblings).toEqual(["provider-settings.json"]);
	});

	it("preserves the previous file when the staged write cannot be renamed", () => {
		const tempDir = mkdtempSync(
			path.join(os.tmpdir(), "core-provider-settings-"),
		);
		tempDirs.push(tempDir);
		const filePath = path.join(tempDir, "provider-settings.json");
		const manager = new ProviderSettingsManager({ filePath });
		manager.saveProviderSettings(
			{ provider: "anthropic", apiKey: "before" },
			{ setLastUsed: true },
		);
		const before = readFileSync(filePath, "utf8");

		// Occupying the temp path with a directory makes writeFileSync fail,
		// simulating a mid-write crash: the destination must be untouched.
		mkdirSync(`${filePath}.${process.pid}.tmp`);
		expect(() =>
			manager.saveProviderSettings(
				{ provider: "anthropic", apiKey: "after" },
				{ setLastUsed: true },
			),
		).toThrow();
		rmSync(`${filePath}.${process.pid}.tmp`, { recursive: true, force: true });

		expect(readFileSync(filePath, "utf8")).toBe(before);
	});

	it("resolves auth storage settings for providers registered with a storage provider id", () => {
		const tempDir = mkdtempSync(
			path.join(os.tmpdir(), "core-provider-settings-"),
		);
		tempDirs.push(tempDir);
		const filePath = path.join(tempDir, "provider-settings.json");
		const manager = new ProviderSettingsManager({ filePath });

		manager.saveProviderSettings(
			{
				provider: "cline",
				model: "anthropic/claude-sonnet-4.6",
				baseUrl: "https://api.example.test",
				auth: {
					accessToken: "workos:shared-token",
					refreshToken: "shared-refresh",
				},
			},
			{ setLastUsed: false, tokenSource: "oauth" },
		);

		expect(manager.getProviderSettings("cline-pass")).toEqual({
			provider: "cline-pass",
			baseUrl: "https://api.example.test",
			auth: {
				accessToken: "workos:shared-token",
				refreshToken: "shared-refresh",
			},
		});
		expect(manager.getProviderConfig("cline-pass")).toMatchObject({
			providerId: "cline-pass",
			apiKey: "workos:shared-token",
			baseUrl: "https://api.example.test",
		});

		manager.saveProviderSettings(
			{
				provider: "cline-pass",
				model: "cline-pass/glm-5.2",
			},
			{ setLastUsed: true },
		);

		expect(manager.getProviderSettings("cline-pass")).toEqual({
			provider: "cline-pass",
			model: "cline-pass/glm-5.2",
			baseUrl: "https://api.example.test",
			auth: {
				accessToken: "workos:shared-token",
				refreshToken: "shared-refresh",
			},
		});
	});

	it("falls back to cline when last-used provider is cline-pass and the feature is disabled", () => {
		const tempDir = mkdtempSync(
			path.join(os.tmpdir(), "core-provider-settings-"),
		);
		tempDirs.push(tempDir);
		const filePath = path.join(tempDir, "provider-settings.json");
		const manager = new ProviderSettingsManager({ filePath });

		manager.saveProviderSettings(
			{
				provider: "cline",
				model: "anthropic/claude-sonnet-4.6",
				baseUrl: "https://api.example.test",
				auth: {
					accessToken: "workos:shared-token",
					refreshToken: "shared-refresh",
				},
			},
			{ setLastUsed: false, tokenSource: "oauth" },
		);
		manager.saveProviderSettings(
			{
				provider: "cline-pass",
				model: "cline-pass/glm-5.2",
			},
			{ setLastUsed: true },
		);

		expect(manager.getLastUsedProviderSettings()).toMatchObject({
			provider: "cline-pass",
			model: "cline-pass/glm-5.2",
		});
		expect(
			manager.getLastUsedProviderSettings({ isClinePassEnabled: false }),
		).toEqual({
			provider: "cline",
			model: "anthropic/claude-sonnet-4.6",
			baseUrl: "https://api.example.test",
			auth: {
				accessToken: "workos:shared-token",
				refreshToken: "shared-refresh",
			},
		});
		expect(
			manager.getLastUsedProviderConfig({ isClinePassEnabled: false }),
		).toMatchObject({
			providerId: "cline",
			apiKey: "workos:shared-token",
			baseUrl: "https://api.example.test",
		});
	});

	it("returns default cline settings when cline-pass is last-used and no cline settings exist", () => {
		const tempDir = mkdtempSync(
			path.join(os.tmpdir(), "core-provider-settings-"),
		);
		tempDirs.push(tempDir);
		const filePath = path.join(tempDir, "provider-settings.json");
		const manager = new ProviderSettingsManager({ filePath });

		manager.saveProviderSettings(
			{
				provider: "cline-pass",
				model: "cline-pass/glm-5.2",
			},
			{ setLastUsed: true },
		);

		manager.saveProviderSettings(
			{
				provider: "cline",
			},
			{ setLastUsed: true },
		);

		expect(
			manager.getLastUsedProviderSettings({ isClinePassEnabled: false }),
		).toEqual({ provider: "cline" });
		expect(
			manager.getLastUsedProviderConfig({ isClinePassEnabled: false })
				?.providerId,
		).toBe("cline");
	});

	it("migrates legacy provider settings during manager construction", () => {
		const tempDir = mkdtempSync(
			path.join(os.tmpdir(), "core-provider-settings-"),
		);
		tempDirs.push(tempDir);
		const filePath = path.join(tempDir, "settings", "providers.json");

		writeFileSync(
			path.join(tempDir, "globalState.json"),
			JSON.stringify(
				{
					mode: "act",
					actModeApiProvider: "anthropic",
					actModeApiModelId: "claude-sonnet-4-6",
				},
				null,
				2,
			),
		);
		writeFileSync(
			path.join(tempDir, "secrets.json"),
			JSON.stringify({ apiKey: "legacy-key" }, null, 2),
		);

		const manager = new ProviderSettingsManager({ filePath, dataDir: tempDir });

		expect(manager.getLastUsedProviderSettings()).toEqual({
			provider: "anthropic",
			model: "claude-sonnet-4-6",
			apiKey: "legacy-key",
		});
		expect(manager.read().providers.anthropic?.tokenSource).toBe("migration");
	});

	it("registers migrated custom providers during manager construction", async () => {
		const tempDir = mkdtempSync(
			path.join(os.tmpdir(), "core-provider-settings-"),
		);
		tempDirs.push(tempDir);
		const filePath = path.join(tempDir, "settings", "providers.json");

		writeFileSync(
			path.join(tempDir, "globalState.json"),
			JSON.stringify(
				{
					mode: "act",
					actModeApiProvider: "openai",
					actModeOpenAiModelId: "gpt-oss-120b",
					openAiBaseUrl: "https://gateway.example.invalid/v1",
				},
				null,
				2,
			),
		);
		writeFileSync(
			path.join(tempDir, "secrets.json"),
			JSON.stringify({ openAiApiKey: "legacy-key" }, null, 2),
		);

		const manager = new ProviderSettingsManager({ filePath, dataDir: tempDir });
		const providers = await LlmsModels.getAllProviders();
		const models = await LlmsModels.getModelsForProvider("openai-compatible");
		const openAiProvider = providers.find(
			(provider) => provider.id === "openai-compatible",
		);

		expect(manager.getProviderSettings("openai-compatible")).toEqual({
			provider: "openai-compatible",
			model: "gpt-oss-120b",
			apiKey: "legacy-key",
			baseUrl: "https://gateway.example.invalid/v1",
		});
		expect(openAiProvider).toMatchObject({
			id: "openai-compatible",
			baseUrl: "https://gateway.example.invalid/v1",
			defaultModelId: "gpt-oss-120b",
		});
		expect(models["gpt-oss-120b"]).toMatchObject({
			id: "gpt-oss-120b",
			contextWindow: 128000,
			maxInputTokens: 128000,
			// A migrated model has no stored entry, so its list is a partial
			// overlay that must not deny reasoning.
			capabilities: ["streaming", "tools", "images", "reasoning"],
		});
	});

	it("registers non-built-in OpenAI-compatible providers from providers.json", async () => {
		const tempDir = mkdtempSync(
			path.join(os.tmpdir(), "core-provider-settings-"),
		);
		tempDirs.push(tempDir);
		const filePath = path.join(tempDir, "settings", "providers.json");
		mkdirSync(path.dirname(filePath), { recursive: true });
		writeFileSync(
			filePath,
			JSON.stringify(
				{
					version: 1,
					lastUsedProvider: "custom-provider",
					providers: {
						"custom-provider": {
							settings: {
								provider: "custom-provider",
								baseUrl: "https://custom.example.invalid/v1",
								model: "custom-model",
								apiKey: "test-key",
								capabilities: ["reasoning", "tools"],
							},
							updatedAt: new Date().toISOString(),
							tokenSource: "manual",
						},
					},
				},
				null,
				2,
			),
		);

		const manager = new ProviderSettingsManager({ filePath });
		const provider = await LlmsModels.getProvider("custom-provider");
		const models = await LlmsModels.getModelsForProvider("custom-provider");

		expect(manager.getProviderConfig("custom-provider")).toMatchObject({
			providerId: "custom-provider",
			baseUrl: "https://custom.example.invalid/v1",
			modelId: "custom-model",
		});
		expect(provider).toMatchObject({
			id: "custom-provider",
			baseUrl: "https://custom.example.invalid/v1",
			defaultModelId: "custom-model",
			client: "openai-compatible",
			source: "file",
		});
		expect(models["custom-model"]).toMatchObject({
			id: "custom-model",
		});
		expect(models["custom-model"]?.capabilities?.sort()).toEqual([
			"reasoning",
			"tools",
		]);
	});

	it("routes custom providers with the Responses API protocol through the OpenAI client", async () => {
		const tempDir = mkdtempSync(
			path.join(os.tmpdir(), "core-provider-settings-"),
		);
		tempDirs.push(tempDir);
		const filePath = path.join(tempDir, "settings", "providers.json");
		mkdirSync(path.dirname(filePath), { recursive: true });
		writeFileSync(
			filePath,
			JSON.stringify(
				{
					version: 1,
					lastUsedProvider: "custom-responses",
					providers: {
						"custom-responses": {
							settings: {
								provider: "custom-responses",
								baseUrl: "https://responses.example.invalid/v1",
								model: "responses-model",
								protocol: "openai-responses",
								apiKey: "test-key",
							},
							updatedAt: new Date().toISOString(),
							tokenSource: "manual",
						},
					},
				},
				null,
				2,
			),
		);

		const manager = new ProviderSettingsManager({ filePath });
		const provider = await LlmsModels.getProvider("custom-responses");

		expect(manager.getProviderConfig("custom-responses")).toMatchObject({
			providerId: "custom-responses",
			baseUrl: "https://responses.example.invalid/v1",
			modelId: "responses-model",
			routingProviderId: "openai-native",
		});
		expect(provider).toMatchObject({
			id: "custom-responses",
			protocol: "openai-responses",
			client: "openai",
			source: "file",
		});
	});

	it("refreshes provider registrations when providers.json changes on disk", async () => {
		const tempDir = mkdtempSync(
			path.join(os.tmpdir(), "core-provider-settings-"),
		);
		tempDirs.push(tempDir);
		const filePath = path.join(tempDir, "settings", "providers.json");
		const manager = new ProviderSettingsManager({ filePath });
		mkdirSync(path.dirname(filePath), { recursive: true });

		expect(LlmsModels.hasProvider("disk-added-provider")).toBe(false);

		writeFileSync(
			filePath,
			JSON.stringify(
				{
					version: 1,
					providers: {
						"disk-added-provider": {
							settings: {
								provider: "disk-added-provider",
								baseUrl: "https://disk.example.invalid/v1",
								model: "disk-model",
							},
							updatedAt: new Date().toISOString(),
							tokenSource: "manual",
						},
					},
				},
				null,
				2,
			),
		);

		expect(manager.getProviderSettings("disk-added-provider")).toMatchObject({
			provider: "disk-added-provider",
			baseUrl: "https://disk.example.invalid/v1",
			model: "disk-model",
		});
		await expect(
			LlmsModels.getProvider("disk-added-provider"),
		).resolves.toMatchObject({
			id: "disk-added-provider",
			defaultModelId: "disk-model",
		});
	});

	it("tracks provider-specific settings while preserving last-used provider", () => {
		const tempDir = mkdtempSync(
			path.join(os.tmpdir(), "core-provider-settings-"),
		);
		tempDirs.push(tempDir);
		const filePath = path.join(tempDir, "provider-settings.json");
		const manager = new ProviderSettingsManager({ filePath });

		manager.saveProviderSettings({
			provider: "anthropic",
			model: "claude-sonnet-4-6",
		});
		manager.saveProviderSettings(
			{
				provider: "openai-native",
				model: "gpt-5",
			},
			{ setLastUsed: false },
		);

		expect(manager.getProviderSettings("anthropic")?.model).toBe(
			"claude-sonnet-4-6",
		);
		expect(manager.getProviderSettings("openai-native")?.model).toBe("gpt-5");
		expect(manager.getLastUsedProviderSettings()?.provider).toBe("anthropic");
		expect(manager.read().providers["openai-native"]?.tokenSource).toBe(
			"manual",
		);
	});

	it("allows overriding token source metadata", () => {
		const tempDir = mkdtempSync(
			path.join(os.tmpdir(), "core-provider-settings-"),
		);
		tempDirs.push(tempDir);
		const filePath = path.join(tempDir, "provider-settings.json");
		const manager = new ProviderSettingsManager({ filePath });

		manager.saveProviderSettings(
			{
				provider: "openai-codex",
				apiKey: "oauth-token",
			},
			{ tokenSource: "oauth" },
		);

		expect(manager.read().providers["openai-codex"]?.tokenSource).toBe("oauth");
	});

	it("ignores invalid persisted JSON and falls back to empty state", () => {
		const tempDir = mkdtempSync(
			path.join(os.tmpdir(), "core-provider-settings-"),
		);
		tempDirs.push(tempDir);
		const filePath = path.join(tempDir, "provider-settings.json");
		writeFileSync(filePath, "{ not-json", "utf8");

		const manager = new ProviderSettingsManager({ filePath });
		expect(manager.read()).toEqual({
			version: 1,
			modes: {},
			providers: {},
		});
	});

	describe("credential sanitization on save", () => {
		const createManager = () => {
			const tempDir = mkdtempSync(
				path.join(os.tmpdir(), "core-provider-settings-"),
			);
			tempDirs.push(tempDir);
			const filePath = path.join(tempDir, "provider-settings.json");
			return {
				manager: new ProviderSettingsManager({ filePath }),
				filePath,
			};
		};

		const readStoredSettings = (filePath: string, providerId: string) => {
			const raw = JSON.parse(readFileSync(filePath, "utf8")) as {
				providers: Record<string, { settings: Record<string, unknown> }>;
			};
			return raw.providers[providerId]?.settings;
		};

		it("strips invisible characters and whitespace from the api key", () => {
			const { manager, filePath } = createManager();

			manager.saveProviderSettings({
				provider: "mistral",
				apiKey: "\ufeff\u200b sk-mistral-key\u202e\r\n ",
			});

			expect(manager.getProviderSettings("mistral")?.apiKey).toBe(
				"sk-mistral-key",
			);
			expect(readStoredSettings(filePath, "mistral")?.apiKey).toBe(
				"sk-mistral-key",
			);
		});

		it("drops an api key that is only whitespace and invisible characters", () => {
			const { manager, filePath } = createManager();

			manager.saveProviderSettings({
				provider: "mistral",
				model: "mistral-large-latest",
				apiKey: " \u200b \r\n ",
			});

			expect(manager.getProviderSettings("mistral")?.apiKey).toBeUndefined();
			const stored = readStoredSettings(filePath, "mistral");
			expect(stored).not.toHaveProperty("apiKey");
			expect(stored?.model).toBe("mistral-large-latest");
		});

		it("sanitizes auth tokens while preserving the rest of the auth block", () => {
			const { manager, filePath } = createManager();

			manager.saveProviderSettings({
				provider: "cline",
				auth: {
					apiKey: " auth-key\u200b ",
					accessToken: " access-token ",
					refreshToken: " refresh-token\ufeff",
					expiresAt: 1234567890,
					accountId: "acct-1",
				},
			});

			expect(readStoredSettings(filePath, "cline")?.auth).toEqual({
				apiKey: "auth-key",
				accessToken: "access-token",
				refreshToken: "refresh-token",
				expiresAt: 1234567890,
				accountId: "acct-1",
			});
		});

		it("sanitizes aws credentials while preserving non-credential aws fields", () => {
			const { manager, filePath } = createManager();

			manager.saveProviderSettings({
				provider: "bedrock",
				aws: {
					accessKey: " AKIA-EXAMPLE\u200b",
					secretKey: "\ufeffsecret-value ",
					sessionToken: " session-value\r\n",
					region: "us-east-1",
					profile: "default",
				},
			});

			expect(readStoredSettings(filePath, "bedrock")?.aws).toEqual({
				accessKey: "AKIA-EXAMPLE",
				secretKey: "secret-value",
				sessionToken: "session-value",
				region: "us-east-1",
				profile: "default",
			});
		});

		it("sanitizes gcp fields", () => {
			const { manager, filePath } = createManager();

			manager.saveProviderSettings({
				provider: "vertex",
				gcp: {
					projectId: " my-project\u200b ",
					region: " us-central1 ",
				},
			});

			expect(readStoredSettings(filePath, "vertex")?.gcp).toEqual({
				projectId: "my-project",
				region: "us-central1",
			});
		});

		it("sanitizes sap client credentials", () => {
			const { manager, filePath } = createManager();

			manager.saveProviderSettings({
				provider: "sapaicore",
				sap: {
					clientId: " client-id\u200b",
					clientSecret: "\ufeffclient-secret ",
					resourceGroup: "default",
				},
			});

			expect(readStoredSettings(filePath, "sapaicore")?.sap).toEqual({
				clientId: "client-id",
				clientSecret: "client-secret",
				resourceGroup: "default",
			});
		});

		it("sanitizes header values without touching header names", () => {
			const { manager, filePath } = createManager();

			manager.saveProviderSettings({
				provider: "litellm",
				baseUrl: "https://litellm.example.com",
				headers: {
					Authorization: " Bearer token-value\u200b\r\n",
					"X-Custom": "plain-value",
				},
			});

			expect(readStoredSettings(filePath, "litellm")?.headers).toEqual({
				Authorization: "Bearer token-value",
				"X-Custom": "plain-value",
			});
		});
	});
});

describe("ProviderSettingsManager keeping saved logins", () => {
	const tempDirs: string[] = [];

	afterEach(() => {
		LlmsModels.resetRegistry();
		for (const dir of tempDirs.splice(0)) {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	function setup() {
		const tempDir = mkdtempSync(
			path.join(os.tmpdir(), "core-provider-settings-"),
		);
		tempDirs.push(tempDir);
		const filePath = path.join(tempDir, "provider-settings.json");
		const manager = new ProviderSettingsManager({ filePath });
		for (const provider of ["anthropic", "openrouter", "gemini"]) {
			manager.saveProviderSettings({ provider, apiKey: `${provider}-key` });
		}
		const backups = () =>
			readdirSync(tempDir).filter((name) => name.includes(".unreadable-"));
		return { tempDir, filePath, manager, backups };
	}

	it("keeps a copy when one entry has a value this version does not know", () => {
		const { tempDir, filePath, manager, backups } = setup();
		const stored = JSON.parse(readFileSync(filePath, "utf8"));
		stored.providers.gemini.settings.client = "client-from-a-newer-version";
		const before = JSON.stringify(stored);
		writeFileSync(filePath, before);

		manager.saveProviderSettings({ provider: "deepseek", apiKey: "new-key" });

		expect(manager.getProviderSettings("deepseek")?.apiKey).toBe("new-key");
		expect(backups()).toHaveLength(1);
		const backupPath = path.join(tempDir, backups()[0]);
		expect(readFileSync(backupPath, "utf8")).toBe(before);
		if (process.platform !== "win32") {
			expect(statSync(backupPath).mode & 0o777).toBe(0o600);
		}
	});

	it("keeps a copy of a cut-off file, and only one", () => {
		const { tempDir, filePath, manager, backups } = setup();
		const before = readFileSync(filePath, "utf8").slice(0, -20);
		writeFileSync(filePath, before);

		manager.saveProviderSettings({ provider: "deepseek", apiKey: "new-key" });
		manager.saveProviderSettings({ provider: "groq", apiKey: "other-key" });

		expect(backups()).toHaveLength(1);
		expect(readFileSync(path.join(tempDir, backups()[0]), "utf8")).toBe(before);
		expect(Object.keys(manager.read().providers)).toEqual(["deepseek", "groq"]);
	});

	it("keeps one copy when the same invalid content comes back", () => {
		const { filePath, manager, backups } = setup();
		const valid = readFileSync(filePath, "utf8");
		const saveOver = (content: string) => {
			writeFileSync(filePath, content);
			manager.saveProviderSettings({ provider: "deepseek", apiKey: "k" });
		};
		vi.useFakeTimers();
		try {
			for (let i = 0; i < 3; i++) {
				vi.advanceTimersByTime(1_000);
				saveOver(valid.slice(0, -20));
			}
			expect(backups()).toHaveLength(1);

			saveOver(valid.slice(0, -30));
			expect(backups()).toHaveLength(2);
		} finally {
			vi.useRealTimers();
		}
	});

	it("does not save over the file when it cannot be read", () => {
		const { filePath, manager } = setup();
		const before = readFileSync(filePath, "utf8");
		failReadsOf.path = filePath;
		try {
			expect(() =>
				manager.saveProviderSettings({ provider: "deepseek", apiKey: "k" }),
			).toThrow("EIO");
			expect(() => manager.setVoiceInputSettings(undefined)).toThrow("EIO");
			expect(manager.read().providers).toEqual({});
		} finally {
			failReadsOf.path = undefined;
		}
		expect(readFileSync(filePath, "utf8")).toBe(before);
	});

	it("starts, and skips the legacy import, when the file cannot be read", () => {
		const { tempDir, filePath } = setup();
		writeFileSync(
			path.join(tempDir, "globalState.json"),
			JSON.stringify({ actModeApiProvider: "deepseek" }),
		);
		writeFileSync(
			path.join(tempDir, "secrets.json"),
			JSON.stringify({ deepSeekApiKey: "legacy-key" }),
		);
		const before = readFileSync(filePath, "utf8");
		failReadsOf.path = filePath;
		try {
			new ProviderSettingsManager({ filePath, dataDir: tempDir });
		} finally {
			failReadsOf.path = undefined;
		}
		expect(readFileSync(filePath, "utf8")).toBe(before);
	});

	it("makes no copy during normal saves", () => {
		const { manager, backups } = setup();
		expect(Object.keys(manager.read().providers)).toHaveLength(3);
		expect(backups()).toEqual([]);
	});
});
