import { describe, expect, it } from "vitest";
import {
	resolveProviderRequestHeaders,
	resolveProviderRequestHeadersWithUserAgent,
} from "./request-headers";

function jwtWithPayload(payload: Record<string, unknown>): string {
	return `header.${Buffer.from(JSON.stringify(payload), "utf8").toString("base64url")}.sig`;
}

describe("resolveProviderRequestHeaders", () => {
	it("adds required Cline billing headers after stored, config, and session layers", () => {
		const headers = resolveProviderRequestHeaders({
			providerId: "cline",
			sessionId: "sess-1",
			source: "cli",
			defaultSource: "core",
			client: {
				name: "cline-cli",
				version: "3.0.38",
			},
			coreVersion: "0.2.0",
			headers: {
				stored: {
					"X-CLIENT-TYPE": "stored-client",
					"x-stored": "stored",
					"x-shared": "stored-loses",
				},
				config: {
					"X-Task-ID": "config-task",
					"x-config": "config",
					"x-shared": "config-wins",
				},
				session: {
					"X-CLIENT-VERSION": "session-version",
					"x-session": "session",
				},
			},
		});

		expect(headers).toMatchObject({
			"HTTP-Referer": "https://cline.bot",
			"X-Title": "Cline",
			"User-Agent": "Cline/3.0.38",
			"X-IS-MULTIROOT": "false",
			"X-CLIENT-TYPE": "cline-cli",
			"X-CLIENT-VERSION": "3.0.38",
			"X-PLATFORM": "cli",
			"X-PLATFORM-VERSION": "3.0.38",
			"X-CORE-VERSION": "0.2.0",
			"X-Task-ID": "sess-1",
			"x-config": "config",
			"x-session": "session",
			"x-shared": "config-wins",
			"x-stored": "stored",
		});
	});

	it("uses host client context for Cline billing headers when provided", () => {
		const headers = resolveProviderRequestHeaders({
			providerId: "cline-pass",
			sessionId: "sess-vscode",
			source: "core",
			defaultSource: "core",
			client: {
				name: "VSCode Extension",
				version: "9.9.9",
				platform: "Visual Studio Code",
				platformVersion: "1.103.0",
				isMultiRoot: true,
			},
			coreVersion: "0.2.0",
		});

		expect(headers).toMatchObject({
			"User-Agent": "Cline/9.9.9",
			"X-IS-MULTIROOT": "true",
			"X-CLIENT-TYPE": "VSCode Extension",
			"X-CLIENT-VERSION": "9.9.9",
			"X-PLATFORM": "Visual Studio Code",
			"X-PLATFORM-VERSION": "1.103.0",
			"X-CORE-VERSION": "0.2.0",
			"X-Task-ID": "sess-vscode",
		});
	});

	it("adds OpenAI Codex headers and derives the account id from the access token", () => {
		const token = jwtWithPayload({
			"https://api.openai.com/auth": {
				chatgpt_account_id: "acct-derived",
			},
		});

		const headers = resolveProviderRequestHeaders({
			providerId: "openai-codex",
			sessionId: "sess-codex",
			defaultSource: "cli",
			coreVersion: "0.2.0",
			openAiCodex: {
				accessToken: token,
				userAgentVersion: "3.0.38",
			},
			headers: {
				stored: {
					originator: "stored-originator",
					"x-stored": "stored",
				},
				config: {
					session_id: "config-session",
					"x-config": "config",
				},
			},
		});

		expect(headers).toMatchObject({
			originator: "cline",
			session_id: "sess-codex",
			"User-Agent": "Cline/3.0.38",
			"ChatGPT-Account-Id": "acct-derived",
			"x-config": "config",
			"x-stored": "stored",
		});
	});

	it("omits X-Task-ID when the request is not part of a session", () => {
		const headers = resolveProviderRequestHeaders({
			providerId: "cline",
			source: "vscode",
			defaultSource: "vscode",
			client: {
				name: "VSCode Extension",
				version: "4.1.16",
			},
			coreVersion: "4.1.16",
		});

		expect(headers).toMatchObject({
			"HTTP-Referer": "https://cline.bot",
			"X-Title": "Cline",
			"User-Agent": "Cline/4.1.16",
			"X-CLIENT-TYPE": "VSCode Extension",
			"X-CLIENT-VERSION": "4.1.16",
			"X-PLATFORM": "vscode",
			"X-PLATFORM-VERSION": "4.1.16",
			"X-CORE-VERSION": "4.1.16",
		});
		expect(headers && "X-Task-ID" in headers).toBe(false);
	});

	it("omits the Codex session_id when the request is not part of a session", () => {
		const headers = resolveProviderRequestHeaders({
			providerId: "openai-codex",
			defaultSource: "cli",
			coreVersion: "0.2.0",
			openAiCodex: { userAgentVersion: "3.0.38" },
		});

		expect(headers).toMatchObject({ originator: "cline" });
		expect(headers && "session_id" in headers).toBe(false);
	});

	it("preserves existing precedence for providers without required headers", () => {
		expect(
			resolveProviderRequestHeaders({
				providerId: "anthropic",
				sessionId: "sess-plain",
				defaultSource: "cli",
				coreVersion: "0.2.0",
				headers: {
					stored: { "x-stored": "stored" },
					config: { "x-config": "config" },
				},
			}),
		).toEqual({ "x-config": "config" });

		expect(
			resolveProviderRequestHeaders({
				providerId: "anthropic",
				sessionId: "sess-plain",
				defaultSource: "cli",
				coreVersion: "0.2.0",
				headers: {
					stored: { "x-stored": "stored" },
					config: { "x-config": "config" },
					session: { "x-session": "session" },
				},
			}),
		).toEqual({ "x-session": "session" });
	});

	it("leaves the User-Agent default out so a later stored layer is not shadowed", () => {
		const base = {
			providerId: "openai-compatible",
			defaultSource: "cli",
			coreVersion: "0.2.0",
			client: { version: "3.0.76" },
		};
		const hubHeaders = resolveProviderRequestHeaders(base);
		expect(hubHeaders).toBeUndefined();

		expect(
			resolveProviderRequestHeadersWithUserAgent({
				...base,
				headers: {
					stored: { "uSeR-aGeNt": "LocalProxy/1.0", "x-trace": "fixture" },
					config: hubHeaders,
				},
			}),
		).toEqual({ "uSeR-aGeNt": "LocalProxy/1.0", "x-trace": "fixture" });
	});

	it("identifies Go conversations and the client while preserving custom headers", () => {
		for (const sessionId of ["conversation-a", "conversation-b"]) {
			expect(
				resolveProviderRequestHeaders({
					providerId: "opencode-go",
					sessionId,
					defaultSource: "desktop",
					coreVersion: "0.0.82",
					client: { version: "1.2.3" },
					headers: {
						stored: { "x-stored": "kept", "x-opencode-session": "stale" },
						config: { "x-config": "kept" },
						session: { "x-session": "kept" },
					},
				}),
			).toEqual({
				"x-opencode-session": sessionId,
				"User-Agent": "Cline/1.2.3",
				"x-stored": "kept",
				"x-config": "kept",
				"x-session": "kept",
			});
		}
	});
});

describe("resolveProviderRequestHeadersWithUserAgent", () => {
	it("identifies Cline to every other provider by the client version", () => {
		for (const providerId of ["openai-compatible", "bedrock", "vertex"]) {
			expect(
				resolveProviderRequestHeadersWithUserAgent({
					providerId,
					defaultSource: "cli",
					coreVersion: "0.2.0",
					client: { version: "3.0.76" },
				}),
			).toEqual({ "User-Agent": "Cline/3.0.76" });
		}

		expect(
			resolveProviderRequestHeadersWithUserAgent({
				providerId: "openai-compatible",
				defaultSource: "cli",
				coreVersion: "0.2.0",
				client: { version: "  " },
			}),
		).toEqual({ "User-Agent": "Cline/0.2.0" });
	});

	it.each([
		"stored",
		"config",
		"session",
	] as const)("keeps a %s User-Agent in any letter case", (layer) => {
		for (const name of ["User-Agent", "user-agent", "uSeR-aGeNt"]) {
			expect(
				resolveProviderRequestHeadersWithUserAgent({
					providerId: "openai-compatible",
					defaultSource: "cli",
					coreVersion: "0.2.0",
					client: { version: "3.0.76" },
					headers: { [layer]: { [name]: "my-proxy/1.0", "x-trace": "kept" } },
				}),
			).toEqual({ [name]: "my-proxy/1.0", "x-trace": "kept" });
		}
	});

	it("adds the default under stored headers that carry no User-Agent", () => {
		expect(
			resolveProviderRequestHeadersWithUserAgent({
				providerId: "openai-compatible",
				defaultSource: "cli",
				coreVersion: "0.2.0",
				client: { version: "3.0.76" },
				headers: { stored: { "x-trace": "fixture" } },
			}),
		).toEqual({ "User-Agent": "Cline/3.0.76", "x-trace": "fixture" });
	});

	it("replaces a blank User-Agent with the default", () => {
		for (const value of ["", "   "]) {
			expect(
				resolveProviderRequestHeadersWithUserAgent({
					providerId: "openai-compatible",
					defaultSource: "cli",
					coreVersion: "0.2.0",
					client: { version: "3.0.76" },
					headers: { stored: { "user-agent": value, "x-trace": "fixture" } },
				}),
			).toEqual({ "User-Agent": "Cline/3.0.76", "x-trace": "fixture" });
		}
	});

	it("keeps the required User-Agent for providers that set one", () => {
		expect(
			resolveProviderRequestHeadersWithUserAgent({
				providerId: "cline",
				defaultSource: "cli",
				coreVersion: "0.2.0",
				client: { version: "3.0.76" },
			}),
		).toMatchObject({ "User-Agent": "Cline/3.0.76" });
	});
});
