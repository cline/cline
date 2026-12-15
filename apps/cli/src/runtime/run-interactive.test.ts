import { afterEach, describe, expect, it, vi } from "vitest";
import type { Config } from "../utils/types";
import {
	applyInteractiveModelChange,
	assertHistorySessionIsDeletable,
	resolveModelChangeConnectionUpdate,
	resolveReasoningForModelChange,
	resumeInteractiveSession,
} from "./run-interactive";

describe("assertHistorySessionIsDeletable", () => {
	it("rejects deleting the active interactive session", () => {
		expect(() => assertHistorySessionIsDeletable("sess_1", "sess_1")).toThrow(
			"Cannot delete the active session",
		);
	});

	it("allows deleting another or pre-startup session", () => {
		expect(() =>
			assertHistorySessionIsDeletable("sess_1", "sess_2"),
		).not.toThrow();
		expect(() => assertHistorySessionIsDeletable("sess_1", "")).not.toThrow();
	});
});

describe("resolveReasoningForModelChange", () => {
	it("persists disabled reasoning only when thinking is explicitly false", () => {
		expect(
			resolveReasoningForModelChange(
				{ thinking: false, reasoningEffort: undefined },
				{ reasoning: { enabled: true, effort: "high" } },
			),
		).toEqual({ enabled: false });
	});

	it("persists enabled reasoning with the selected effort", () => {
		expect(
			resolveReasoningForModelChange(
				{ thinking: true, reasoningEffort: "low" },
				{ reasoning: { enabled: false } },
			),
		).toEqual({ enabled: true, effort: "low" });
	});

	it("persists enabled reasoning when thinking is explicitly true without effort", () => {
		expect(
			resolveReasoningForModelChange(
				{ thinking: true, reasoningEffort: undefined },
				{ reasoning: { enabled: false } },
			),
		).toEqual({ enabled: true });
	});

	it("preserves existing reasoning when thinking is unset", () => {
		expect(
			resolveReasoningForModelChange(
				{ thinking: undefined, reasoningEffort: undefined },
				{ reasoning: { enabled: true, effort: "medium" } },
			),
		).toEqual({ enabled: true, effort: "medium" });
	});
});

function modelChangeFixture() {
	const config = {
		providerId: "openai-compatible",
		modelId: "custom-model",
		apiKey: "new-key",
		thinking: undefined,
		reasoningEffort: undefined,
	} as Config;
	const existingSettings = {
		provider: "openai-compatible",
		apiKey: "new-key",
		baseUrl: "https://example.com/v1",
		headers: { "X-Custom-Header": "custom-value" },
		client: "openai-compatible" as const,
		protocol: "openai-chat" as const,
		model: "old-model",
	};
	const getProviderSettings = vi.fn(() => existingSettings);
	const saveProviderSettings = vi.fn(() => ({
		version: 1 as const,
		providers: {},
		modes: {},
	}));
	return {
		config,
		existingSettings,
		getProviderSettings,
		saveProviderSettings,
	};
}

describe("resolveModelChangeConnectionUpdate", () => {
	it("carries endpoint, headers, and provider-specific settings into the live session update", () => {
		const { config, existingSettings } = modelChangeFixture();

		const update = resolveModelChangeConnectionUpdate(
			config,
			existingSettings,
			undefined,
		);

		expect(update).toEqual(
			expect.objectContaining({
				providerId: "openai-compatible",
				modelId: "custom-model",
				apiKey: "new-key",
				baseUrl: "https://example.com/v1",
				headers: { "X-Custom-Header": "custom-value" },
				providerConfig: expect.objectContaining({
					providerId: "openai-compatible",
					modelId: "custom-model",
					apiKey: "new-key",
					baseUrl: "https://example.com/v1",
					headers: { "X-Custom-Header": "custom-value" },
				}),
			}),
		);
	});

	it("carries the selected thinking level into the connection update", () => {
		const { config, existingSettings } = modelChangeFixture();
		config.thinking = true;
		config.reasoningEffort = "medium";

		const update = resolveModelChangeConnectionUpdate(
			config,
			existingSettings,
			{ enabled: true, effort: "medium" },
		);

		expect(update).toEqual(
			expect.objectContaining({
				thinking: true,
				reasoningEffort: "medium",
			}),
		);
	});
});

describe("applyInteractiveModelChange", () => {
	it("applies the complete connection update and lets the runtime restart when idle", async () => {
		const { config, getProviderSettings, saveProviderSettings } =
			modelChangeFixture();
		const ensureReady = vi.fn(async () => {});
		const applyModelConnectionChange = vi.fn(async () => ({
			restartDeferred: false,
		}));

		const result = await applyInteractiveModelChange({
			config,
			providerSettingsManager: {
				getProviderSettings,
				saveProviderSettings,
			},
			sessionRuntime: {
				ensureReady,
				applyModelConnectionChange,
			},
		});

		expect(saveProviderSettings).toHaveBeenCalledWith({
			provider: "openai-compatible",
			apiKey: "new-key",
			baseUrl: "https://example.com/v1",
			headers: { "X-Custom-Header": "custom-value" },
			client: "openai-compatible",
			protocol: "openai-chat",
			model: "custom-model",
		});
		expect(ensureReady).toHaveBeenCalledOnce();
		expect(applyModelConnectionChange).toHaveBeenCalledWith(
			expect.objectContaining({
				providerId: "openai-compatible",
				modelId: "custom-model",
				apiKey: "new-key",
				baseUrl: "https://example.com/v1",
				headers: { "X-Custom-Header": "custom-value" },
				providerConfig: expect.objectContaining({
					providerId: "openai-compatible",
					modelId: "custom-model",
				}),
			}),
		);
		expect(result).toEqual({ restartDeferred: false });
	});

	it("reports a deferred restart while a turn keeps running", async () => {
		const { config, getProviderSettings, saveProviderSettings } =
			modelChangeFixture();
		const applyModelConnectionChange = vi.fn(async () => ({
			restartDeferred: true,
		}));

		const result = await applyInteractiveModelChange({
			config,
			providerSettingsManager: {
				getProviderSettings,
				saveProviderSettings,
			},
			sessionRuntime: {
				ensureReady: vi.fn(async () => {}),
				applyModelConnectionChange,
			},
		});

		expect(applyModelConnectionChange).toHaveBeenCalledOnce();
		expect(result).toEqual({ restartDeferred: true });
	});
});

describe("resumeInteractiveSession", () => {
	const originalAgentResume = process.env.CLINE_HOOK_AGENT_RESUME;

	afterEach(() => {
		if (originalAgentResume === undefined) {
			delete process.env.CLINE_HOOK_AGENT_RESUME;
		} else {
			process.env.CLINE_HOOK_AGENT_RESUME = originalAgentResume;
		}
	});

	it("starts the selected session directly without ensuring an empty session first", async () => {
		const messages = [
			{ id: "message-1", role: "user" as const, content: "hello" },
		];
		const ensureReady = vi.fn(async () => {});
		const resumeSession = vi.fn(async () => {
			expect(process.env.CLINE_HOOK_AGENT_RESUME).toBe("1");
			return messages;
		});
		const getAccumulatedUsage = vi.fn(async () => ({
			inputTokens: 12,
			outputTokens: 3,
			totalCost: 0.42,
		}));
		const sessionRuntime = {
			ensureReady,
			resumeSession,
			getAccumulatedUsage,
		};

		const result = await resumeInteractiveSession(
			sessionRuntime,
			"session-selected",
		);

		expect(ensureReady).not.toHaveBeenCalled();
		expect(resumeSession).toHaveBeenCalledOnce();
		expect(resumeSession).toHaveBeenCalledWith("session-selected");
		expect(getAccumulatedUsage).toHaveBeenCalledWith({
			inputTokens: 0,
			outputTokens: 0,
		});
		expect(result).toMatchObject({
			messages,
			totalCost: 0.42,
		});
		expect(process.env.CLINE_HOOK_AGENT_RESUME).toBe("1");
	});

	it("restores the hook state when the selected session cannot resume", async () => {
		delete process.env.CLINE_HOOK_AGENT_RESUME;
		const resumeSession = vi.fn(async () => {
			expect(process.env.CLINE_HOOK_AGENT_RESUME).toBe("1");
			throw new Error("resume failed");
		});

		await expect(
			resumeInteractiveSession(
				{
					resumeSession,
					getAccumulatedUsage: vi.fn(),
				},
				"session-missing",
			),
		).rejects.toThrow("resume failed");

		expect(process.env.CLINE_HOOK_AGENT_RESUME).toBeUndefined();
	});
});
