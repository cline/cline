import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type Llms,
	type ProviderSettings,
	ProviderSettingsManager,
} from "@cline/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyInteractiveModelChange } from "../../runtime/run-interactive";
import type { Config } from "../../utils/types";
import { activateProvider } from "./use-model-selector";

const coreMocks = vi.hoisted(() => ({
	resolveProviderConfig: vi.fn(),
	refreshProviderModelsFromSource: vi.fn(),
}));

vi.mock("@cline/core", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@cline/core")>();
	return {
		...actual,
		resolveProviderConfig: coreMocks.resolveProviderConfig,
		refreshProviderModelsFromSource: coreMocks.refreshProviderModelsFromSource,
	};
});

vi.mock("@opentui-ui/dialog/react", () => ({
	useDialogKeyboard: () => undefined,
}));
vi.mock("opentui-spinner/react", () => ({}));
vi.mock("../components/dialogs/loading-dialog", () => ({
	withLoadingDialog: async <T>(
		_dialog: unknown,
		_message: string,
		run: () => Promise<T>,
	) => await run(),
}));

const PROVIDER_MODELS: Record<string, Record<string, Llms.ModelInfo>> = {
	ollama: {
		"qwen2.5:1.5b": {
			id: "qwen2.5:1.5b",
			name: "qwen2.5:1.5b",
			capabilities: ["streaming", "tools"],
		},
		"qwen3:1.7b": {
			id: "qwen3:1.7b",
			name: "qwen3:1.7b",
			capabilities: ["streaming", "tools"],
		},
	},
	cline: {
		"claude-sonnet-4.5": {
			id: "claude-sonnet-4.5",
			name: "Claude Sonnet 4.5",
			capabilities: ["reasoning", "tools"],
		},
	},
};

function sessionConfig(overrides: Partial<Config> = {}): Config {
	return {
		providerId: "cline",
		modelId: "claude-sonnet-4.5",
		apiKey: "test-key",
		knownModels: PROVIDER_MODELS.cline,
		thinking: true,
		reasoningEffort: "high",
		...overrides,
	} as Config;
}

describe("activateProvider", () => {
	let tempDir: string;
	let manager: ProviderSettingsManager;

	beforeEach(() => {
		vi.clearAllMocks();
		tempDir = mkdtempSync(join(tmpdir(), "cline-activate-provider-"));
		manager = new ProviderSettingsManager({
			filePath: join(tempDir, "providers.json"),
		});
		coreMocks.refreshProviderModelsFromSource.mockResolvedValue(undefined);
		coreMocks.resolveProviderConfig.mockImplementation(
			async (providerId: string) => ({
				knownModels: PROVIDER_MODELS[providerId] ?? {},
			}),
		);
	});

	afterEach(() => {
		rmSync(tempDir, { recursive: true, force: true });
	});

	async function switchProvider(
		config: Config,
		providerId: string,
		modelId?: string,
		modelThinking?: boolean,
	) {
		const sessionRuntime = {
			ensureReady: vi.fn(async () => {}),
			restartWithCurrentMessages: vi.fn(async () => {}),
			updateCurrentSessionConnection: vi.fn(async () => {}),
		};
		await activateProvider(
			config,
			manager,
			providerId,
			async () => {
				await applyInteractiveModelChange({
					config,
					providerSettingsManager: manager,
					sessionRuntime,
				});
			},
			modelId,
			modelThinking,
		);
		return sessionRuntime;
	}

	function saveProvider(settings: ProviderSettings): void {
		manager.saveProviderSettings(settings, { setLastUsed: false });
	}

	it("clears a carried-over thinking level when switching to a local model without thinking support", async () => {
		saveProvider({
			provider: "cline",
			model: "claude-sonnet-4.5",
			reasoning: { enabled: true, effort: "high" },
		});
		saveProvider({
			provider: "ollama",
			model: "qwen2.5:1.5b",
			contextWindow: 32768,
		});
		const config = sessionConfig();

		const sessionRuntime = await switchProvider(
			config,
			"ollama",
			"qwen2.5:1.5b",
			false,
		);

		expect(config.providerId).toBe("ollama");
		expect(config.modelId).toBe("qwen2.5:1.5b");
		expect(config.thinking).toBe(false);
		expect(config.reasoningEffort).toBeUndefined();
		expect(manager.getProviderSettings("ollama")).toEqual({
			provider: "ollama",
			model: "qwen2.5:1.5b",
			contextWindow: 32768,
			reasoning: { enabled: false },
		});
		expect(sessionRuntime.restartWithCurrentMessages).toHaveBeenCalledOnce();
	});

	it("falls back to known model capabilities when the runtime reports none", async () => {
		saveProvider({ provider: "ollama", model: "qwen2.5:1.5b" });
		const config = sessionConfig();

		await switchProvider(config, "ollama", "qwen2.5:1.5b", undefined);

		expect(config.thinking).toBe(false);
		expect(config.reasoningEffort).toBeUndefined();
		expect(manager.getProviderSettings("ollama")?.reasoning).toEqual({
			enabled: false,
		});
	});

	it("keeps the thinking level when the local model reports thinking support", async () => {
		saveProvider({
			provider: "cline",
			model: "claude-sonnet-4.5",
			reasoning: { enabled: true, effort: "high" },
		});
		saveProvider({
			provider: "ollama",
			model: "qwen3:1.7b",
			contextWindow: 40960,
		});
		const config = sessionConfig();

		await switchProvider(config, "ollama", "qwen3:1.7b", true);

		expect(config.providerId).toBe("ollama");
		expect(config.modelId).toBe("qwen3:1.7b");
		expect(config.thinking).toBe(true);
		expect(config.reasoningEffort).toBe("high");
		expect(manager.getProviderSettings("ollama")?.reasoning).toEqual({
			enabled: true,
			effort: "high",
		});
	});

	it("clears the carried level when a provider change picks a local model", async () => {
		saveProvider({
			provider: "anthropic",
			model: "claude-sonnet-4.5",
			reasoning: { enabled: true, effort: "high" },
		});
		saveProvider({
			provider: "ollama",
			model: "qwen2.5:1.5b",
			contextWindow: 32768,
		});
		const config = sessionConfig({ providerId: "anthropic" });

		await switchProvider(config, "ollama");

		expect(config.providerId).toBe("ollama");
		expect(config.modelId).toBe("qwen2.5:1.5b");
		expect(config.thinking).toBe(false);
		expect(config.reasoningEffort).toBeUndefined();
		expect(manager.getProviderSettings("ollama")?.reasoning).toEqual({
			enabled: false,
		});
	});

	it("keeps the carried level when a provider change picks a reasoning model", async () => {
		saveProvider({
			provider: "anthropic",
			model: "claude-sonnet-4.5",
			reasoning: { enabled: true, effort: "high" },
		});
		saveProvider({ provider: "cline", model: "claude-sonnet-4.5" });
		const config = sessionConfig({ providerId: "anthropic" });

		await switchProvider(config, "cline");

		expect(config.providerId).toBe("cline");
		expect(config.modelId).toBe("claude-sonnet-4.5");
		expect(config.thinking).toBe(true);
		expect(config.reasoningEffort).toBe("high");
		expect(manager.getProviderSettings("cline")?.reasoning).toEqual({
			enabled: true,
			effort: "high",
		});
	});
});
