import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AcpAgent } from "./acpAgent";

const ENV_KEYS = [
	"CLINE_PROVIDER_SETTINGS_PATH",
	"CLINE_API_KEY",
	"CLINE_PROVIDER",
] as const;

const savedEnv = new Map<string, string | undefined>();

function writeProviderSettings(state: unknown): string {
	const dir = mkdtempSync(path.join(tmpdir(), "acp-session-auth-"));
	const filePath = path.join(dir, "providers.json");
	writeFileSync(filePath, JSON.stringify(state, null, 2));
	return filePath;
}

/**
 * The connection is only used to push session updates; the auth gate under
 * test never touches it.
 */
function newAgent(): AcpAgent {
	return new AcpAgent({} as never);
}

describe("AcpAgent.isSessionReady", () => {
	beforeEach(() => {
		for (const key of ENV_KEYS) {
			savedEnv.set(key, process.env[key]);
			delete process.env[key];
		}
	});

	afterEach(() => {
		for (const key of ENV_KEYS) {
			const value = savedEnv.get(key);
			if (value === undefined) {
				delete process.env[key];
			} else {
				process.env[key] = value;
			}
		}
		savedEnv.clear();
	});

	it("accepts a local provider configured through `cline auth`", () => {
		process.env.CLINE_PROVIDER_SETTINGS_PATH = writeProviderSettings({
			version: 1,
			lastUsedProvider: "ollama",
			providers: {
				ollama: {
					settings: {
						provider: "ollama",
						model: "qwen4:latest",
						baseUrl: "http://192.168.1.10:11434",
					},
					updatedAt: new Date().toISOString(),
					tokenSource: "manual",
				},
			},
		});

		const agent = newAgent();

		expect(() => agent.isSessionReady()).not.toThrow();
	});

	it("accepts a BYOK provider configured through `cline auth`", () => {
		process.env.CLINE_PROVIDER_SETTINGS_PATH = writeProviderSettings({
			version: 1,
			lastUsedProvider: "openrouter",
			providers: {
				openrouter: {
					settings: {
						provider: "openrouter",
						model: "anthropic/claude-sonnet-4.6",
						apiKey: "sk-or-test",
					},
					updatedAt: new Date().toISOString(),
					tokenSource: "manual",
				},
			},
		});

		const agent = newAgent();

		expect(() => agent.isSessionReady()).not.toThrow();
	});

	it("still asks for authentication when no provider is configured", () => {
		process.env.CLINE_PROVIDER_SETTINGS_PATH = writeProviderSettings({
			version: 1,
			providers: {},
		});

		const agent = newAgent();

		expect(() => agent.isSessionReady()).toThrow(
			/Call authenticate before starting a session/,
		);
	});

	it("does not treat an empty provider entry as configured", () => {
		process.env.CLINE_PROVIDER_SETTINGS_PATH = writeProviderSettings({
			version: 1,
			lastUsedProvider: "ollama",
			providers: {
				ollama: {
					settings: { provider: "ollama" },
					updatedAt: new Date().toISOString(),
					tokenSource: "manual",
				},
			},
		});

		const agent = newAgent();

		expect(() => agent.isSessionReady()).toThrow(
			/Call authenticate before starting a session/,
		);
	});
});
