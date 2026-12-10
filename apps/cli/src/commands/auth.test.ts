import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { ProviderSettingsManager } from "@cline/core";
import { describe, expect, it, vi } from "vitest";
import {
	getPersistedProviderApiKey,
	normalizeAuthProviderId,
	parseAuthCommandArgs,
	runAuthCommand,
	saveOAuthProviderSettings,
} from "./auth";

const mockStage = vi.hoisted(() => ({
	value: undefined as string | undefined,
}));
const mockLogin = vi.hoisted(() => vi.fn(async () => ({ auth: {} })));
vi.mock("@cline/core", async (importOriginal) => ({
	...(await importOriginal<typeof import("@cline/core")>()),
	loginAndSaveProviderOAuthCredentials: mockLogin,
}));
vi.mock("../utils/telemetry", () => ({ identifyTelemetryAccount: () => {} }));
vi.mock("../utils/feature-flags", () => ({
	CLINE_PROVIDER_STAGE_FLAG: "cli-cline-provider-stage",
	getCliFeatureFlagsService: () => ({
		getCacheSnapshot: () => ({
			flagsPayload: {
				featureFlags: { "cli-cline-provider-stage": mockStage.value },
			},
		}),
	}),
}));

describe("runAuthCommand with a removed Cline provider", () => {
	it.each([
		"cline",
		"cline-pass",
	])("rejects %s quick setup, which would make it active", async (provider) => {
		mockStage.value = "removed";
		const errors: string[] = [];
		try {
			const code = await runAuthCommand({
				providerSettingsManager: {} as ProviderSettingsManager,
				io: { writeln: () => {}, writeErr: (text) => errors.push(text) },
				explicitProvider: provider,
				apikey: "key",
				modelid: "model",
			});
			expect(code).toBe(1);
		} finally {
			mockStage.value = undefined;
		}
		expect(errors[0]).toContain("Cline credits and ClinePass ended on");
	});

	it.each([
		"cline",
		"cline-pass",
	])("signs in to %s without making it the active provider", async (provider) => {
		mockStage.value = "removed";
		mockLogin.mockClear();
		const lines: string[] = [];
		try {
			const code = await runAuthCommand({
				providerSettingsManager: {} as ProviderSettingsManager,
				io: { writeln: (text) => lines.push(text ?? ""), writeErr: () => {} },
				explicitProvider: provider,
			});
			expect(code).toBe(0);
		} finally {
			mockStage.value = undefined;
		}
		expect(mockLogin).toHaveBeenCalledWith(
			expect.anything(),
			provider,
			expect.objectContaining({ setLastUsed: false }),
		);
		expect(lines.join("\n")).toContain("not made your active provider");
	});
});

describe("parseAuthCommandArgs", () => {
	it("parses Azure API version quick setup option", () => {
		expect(
			parseAuthCommandArgs([
				"--provider",
				"openai-compatible",
				"--apikey",
				"key",
				"--modelid",
				"gpt-4.1",
				"--baseurl",
				"https://example.openai.azure.com/openai/deployments/gpt-4.1",
				"--azure-api-version",
				"2025-01-01-preview",
			]),
		).toMatchObject({
			explicitProvider: "openai-compatible",
			apikey: "key",
			modelid: "gpt-4.1",
			baseurl: "https://example.openai.azure.com/openai/deployments/gpt-4.1",
			azureApiVersion: "2025-01-01-preview",
		});
	});
});

describe("saveOAuthProviderSettings", () => {
	it("preserves existing manual apiKey while updating OAuth tokens", () => {
		const save = vi.fn();
		const manager = {
			saveProviderSettings: save,
		} as unknown as ProviderSettingsManager;

		const merged = saveOAuthProviderSettings(
			manager,
			"cline",
			{
				provider: "cline",
				apiKey: "manual-key",
				auth: {
					accessToken: "workos:old-access",
					refreshToken: "old-refresh",
					accountId: "acct-old",
				},
			},
			{
				access: "new-access",
				refresh: "new-refresh",
				expires: 4_000_000_000_000,
				accountId: "acct-new",
			},
		);

		expect(merged).toMatchObject({
			provider: "cline",
			apiKey: "manual-key",
			auth: {
				accessToken: "workos:new-access",
				refreshToken: "new-refresh",
				accountId: "acct-new",
				expiresAt: 4_000_000_000_000,
			},
		});
		expect(save).toHaveBeenCalledWith(
			expect.objectContaining({
				provider: "cline",
				apiKey: "manual-key",
				auth: expect.objectContaining({
					accessToken: "workos:new-access",
				}),
			}),
			{ tokenSource: "oauth" },
		);
	});
});

describe("getPersistedProviderApiKey", () => {
	it("does not double-prefix persisted Cline OAuth tokens", () => {
		expect(
			getPersistedProviderApiKey("cline", {
				provider: "cline",
				auth: {
					accessToken: "workos:oauth-access",
				},
			}),
		).toBe("workos:oauth-access");
	});
});

describe("normalizeAuthProviderId", () => {
	it("keeps CLI-only codex shorthand in CLI parsing", () => {
		expect(normalizeAuthProviderId("codex")).toBe("openai-codex");
	});
});

describe("loadAuthTuiRuntime", () => {
	it("loads OpenTUI React after provider catalog initialization", async () => {
		const cliRoot = fileURLToPath(new URL("../..", import.meta.url));
		const script = `
import { ProviderSettingsManager, ensureCustomProvidersLoaded, listLocalProviders } from "@cline/core";
import { loadAuthTuiRuntime } from "./src/commands/auth.ts";
const manager = new ProviderSettingsManager();
await ensureCustomProvidersLoaded(manager);
await listLocalProviders(manager);
const runtime = await loadAuthTuiRuntime();
if (typeof runtime.createCliRenderer !== "function") throw new Error("missing createCliRenderer");
if (typeof runtime.createRoot !== "function") throw new Error("missing createRoot");
if (typeof runtime.OnboardingView !== "function") throw new Error("missing OnboardingView");
`;

		const result = spawnSync(
			"bun",
			["--conditions=development", "-e", script],
			{
				cwd: cliRoot,
				encoding: "utf8",
			},
		);

		expect(result.error).toBeUndefined();
		expect(result.stderr).toBe("");
		expect(result.status).toBe(0);
	});
});
