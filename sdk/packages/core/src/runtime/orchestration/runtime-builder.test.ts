import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type AgentExtension,
	type AgentTool,
	createContributionRegistry,
	type Message,
} from "@cline/shared";
import { setHomeDir } from "@cline/shared/storage";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createUserInstructionConfigService } from "../../extensions/config";
import { PLAN_MODE_COMMAND_GUARD_EXTENSION_NAME } from "../../extensions/tools/command-guard-extension";
import { TelemetryService } from "../../services/telemetry/TelemetryService";
import type { CoreSessionConfig } from "../../types/config";
import { DefaultRuntimeBuilder } from "./runtime-builder";

function makeSpawnTool(): AgentTool {
	return {
		name: "spawn_agent",
		description: "Spawn a subagent",
		inputSchema: { type: "object", properties: {}, required: [] },
		execute: async () => ({ ok: true }),
	};
}

function makeBaseConfig(
	overrides: Partial<CoreSessionConfig> = {},
): CoreSessionConfig {
	return {
		providerId: "anthropic",
		modelId: "claude-sonnet-4-6",
		apiKey: "key",
		systemPrompt: "test",
		cwd: process.cwd(),
		enableTools: true,
		enableSpawnAgent: false,
		enableAgentTeams: false,
		...overrides,
	};
}

async function collectExtensionTools(
	extensions?: AgentExtension[],
): Promise<AgentTool[]> {
	const registry = createContributionRegistry<
		AgentExtension,
		AgentTool,
		Message[]
	>({
		extensions: extensions ?? [],
	});
	await registry.initialize();
	return registry.getRegisteredTools();
}

describe("DefaultRuntimeBuilder", () => {
	const previousHome = process.env.HOME;
	const previousGlobalSettingsPath = process.env.CLINE_GLOBAL_SETTINGS_PATH;
	const tempDirs: string[] = [];

	afterEach(() => {
		process.env.HOME = previousHome;
		setHomeDir(previousHome ?? "~");
		process.env.CLINE_GLOBAL_SETTINGS_PATH = previousGlobalSettingsPath;
		for (const dir of tempDirs.splice(0)) {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("includes builtin tools when enabled", async () => {
		const runtime = await new DefaultRuntimeBuilder().build({
			config: makeBaseConfig(),
		});

		const names = runtime.tools.map((tool) => tool.name);
		expect(names.length).toBeGreaterThan(0);
		expect(names).not.toContain("spawn_agent");
		expect(names).not.toContain("ux_verifier");
	});

	it("registers the UX worker alongside spawning and forwards execution to the host", async () => {
		const execute = vi.fn().mockResolvedValue({ text: "worker findings" });
		const runtime = await new DefaultRuntimeBuilder().build({
			config: makeBaseConfig({ enableSpawnAgent: true }),
			createSpawnTool: () => ({ ...makeSpawnTool(), execute }),
			configExtensions: [],
		});
		try {
			const verifier = runtime.tools.find(
				(tool) => tool.name === "ux_verifier",
			);
			expect(verifier).toBeDefined();
			expect(
				await verifier?.execute(
					{
						task: "Verify app",
						checklist: [{ id: "a", steps: ["Open"], expected: "Visible" }],
					},
					{ agentId: "lead", iteration: 1 },
				),
			).toEqual({ text: "worker findings" });
			expect(execute).toHaveBeenCalledOnce();
		} finally {
			await runtime.shutdown("test");
		}
	});

	it.each([
		"spawn_agent",
		"ux_verifier",
	])("honors the %s tool opt-out without bypassing it through UX delegation", async (disabled) => {
		const runtime = await new DefaultRuntimeBuilder().build({
			config: makeBaseConfig({ enableSpawnAgent: true }),
			createSpawnTool: makeSpawnTool,
			configExtensions: [],
			toolPolicies: { [disabled]: { enabled: false } },
		});
		try {
			expect(runtime.tools.map((tool) => tool.name)).not.toContain(
				"ux_verifier",
			);
		} finally {
			await runtime.shutdown("test");
		}
	});

	it("enables provider web search by default without a local executor", async () => {
		const settingsRoot = mkdtempSync(join(tmpdir(), "cline-model-tools-"));
		tempDirs.push(settingsRoot);
		process.env.CLINE_GLOBAL_SETTINGS_PATH = join(
			settingsRoot,
			"global-settings.json",
		);

		const runtime = await new DefaultRuntimeBuilder().build({
			config: makeBaseConfig(),
		});

		expect(runtime.modelTools).toEqual([{ name: "web_search" }]);
		expect(runtime.tools.some((tool) => tool.name === "web_search")).toBe(
			false,
		);
	});

	it("excludes provider web search in yolo mode", async () => {
		const settingsRoot = mkdtempSync(join(tmpdir(), "cline-model-tools-"));
		tempDirs.push(settingsRoot);
		process.env.CLINE_GLOBAL_SETTINGS_PATH = join(
			settingsRoot,
			"global-settings.json",
		);

		const runtime = await new DefaultRuntimeBuilder().build({
			config: makeBaseConfig({ mode: "yolo" }),
		});

		expect(runtime.modelTools).not.toContainEqual({ name: "web_search" });
	});

	it("honors an explicit web search opt-out", async () => {
		const settingsRoot = mkdtempSync(join(tmpdir(), "cline-model-tools-"));
		tempDirs.push(settingsRoot);
		process.env.CLINE_GLOBAL_SETTINGS_PATH = join(
			settingsRoot,
			"global-settings.json",
		);
		writeFileSync(
			process.env.CLINE_GLOBAL_SETTINGS_PATH,
			JSON.stringify({ tools: { web_search: { enabled: false } } }),
		);

		const runtime = await new DefaultRuntimeBuilder().build({
			config: makeBaseConfig(),
		});

		expect(runtime.modelTools).not.toContainEqual({ name: "web_search" });
	});

	it("requests provider image generation for supported language models", async () => {
		const runtime = await new DefaultRuntimeBuilder().build({
			config: makeBaseConfig({
				providerId: "openai-native",
				modelId: "gpt-5.4",
			}),
		});

		expect(runtime.modelTools).toContainEqual({
			name: "image_generation",
			outputFormat: "png",
		});
		expect(runtime.tools.some((tool) => tool.name === "image_generation")).toBe(
			false,
		);
	});

	it("forwards runtime logger for downstream agent creation", async () => {
		const logger = {
			debug: () => {},
			log: () => {},
		};
		const runtime = await new DefaultRuntimeBuilder().build({
			config: makeBaseConfig({
				enableTools: false,
				logger,
			}),
		});

		expect(runtime.logger).toBe(logger);
	});

	it("loads configured agent files as named subagent tools", async () => {
		const tempHome = mkdtempSync(join(tmpdir(), "cline-agent-home-"));
		const workspaceRoot = mkdtempSync(join(tmpdir(), "cline-agent-workspace-"));
		tempDirs.push(tempHome, workspaceRoot);
		setHomeDir(tempHome);

		const globalAgentsDir = join(tempHome, ".cline", "agents");
		mkdirSync(globalAgentsDir, { recursive: true });
		writeFileSync(
			join(globalAgentsDir, "code-reviewer.yml"),
			`---
name: code-reviewer
description: Reviews code for quality and best practices
tools: Execute_Command, Read_File
modelId: anthropic/claude-sonnet-4.6
---
You are a code reviewer.`,
			"utf8",
		);

		const runtime = await new DefaultRuntimeBuilder().build({
			config: makeBaseConfig({
				cwd: workspaceRoot,
				workspaceRoot,
				enableSpawnAgent: true,
				enableAgentTeams: false,
			}),
			createSpawnTool: makeSpawnTool,
		});

		const configuredAgentTool = runtime.tools.find(
			(tool) => tool.name === "subagent_code_reviewer",
		);
		expect(configuredAgentTool).toBeDefined();
		expect(configuredAgentTool?.description).toContain(
			'Use the "code-reviewer" subagent',
		);
		expect(runtime.tools.map((tool) => tool.name)).toContain("spawn_agent");
	});

	it("does not register root skills when only configured agents declare skills", async () => {
		const tempHome = mkdtempSync(join(tmpdir(), "cline-agent-home-"));
		const workspaceRoot = mkdtempSync(join(tmpdir(), "cline-agent-workspace-"));
		const cwd = join(workspaceRoot, "packages", "app");
		tempDirs.push(tempHome, workspaceRoot);
		setHomeDir(tempHome);
		mkdirSync(cwd, { recursive: true });

		const agentsDir = join(workspaceRoot, ".cline", "agents");
		const skillDir = join(workspaceRoot, ".cline", "skills", "review");
		mkdirSync(agentsDir, { recursive: true });
		mkdirSync(skillDir, { recursive: true });
		writeFileSync(
			join(agentsDir, "code-reviewer.yml"),
			`---
name: code-reviewer
description: Reviews code
tools: use_skill
skills: review
---
You are a code reviewer.`,
			"utf8",
		);
		writeFileSync(
			join(skillDir, "SKILL.md"),
			`---
name: review
---
Use the review guidance.`,
			"utf8",
		);

		const runtime = await new DefaultRuntimeBuilder().build({
			config: makeBaseConfig({
				cwd,
				workspaceRoot,
				enableSpawnAgent: true,
			}),
			configExtensions: [],
			createSpawnTool: makeSpawnTool,
		});

		expect(runtime.tools.map((tool) => tool.name)).toContain(
			"subagent_code_reviewer",
		);
		expect(runtime.tools.map((tool) => tool.name)).not.toContain("skills");
		expect(
			(await collectExtensionTools(runtime.extensions)).map(
				(tool) => tool.name,
			),
		).not.toContain("skills");
		await runtime.shutdown("test");
	});

	it("forwards telemetry for downstream runtime consumers", async () => {
		const telemetry = new TelemetryService();
		const runtime = await new DefaultRuntimeBuilder().build({
			config: makeBaseConfig({
				enableTools: false,
				telemetry,
			}),
		});

		expect(runtime.telemetry).toBe(telemetry);
	});

	it("uses readonly preset in plan mode", async () => {
		const runtime = await new DefaultRuntimeBuilder().build({
			config: makeBaseConfig({
				mode: "plan",
			}),
		});

		expect(runtime.tools.map((tool) => tool.name)).not.toContain("editor");
	});

	it("registers the plan-mode command-guard hook only in plan mode", async () => {
		const planRuntime = await new DefaultRuntimeBuilder().build({
			config: makeBaseConfig({
				mode: "plan",
			}),
		});
		const actRuntime = await new DefaultRuntimeBuilder().build({
			config: makeBaseConfig(),
		});

		const planGuards = (planRuntime.extensions ?? []).filter(
			(extension) => extension.name === PLAN_MODE_COMMAND_GUARD_EXTENSION_NAME,
		);
		expect(planGuards).toHaveLength(1);
		expect(planGuards[0]?.hooks?.beforeTool).toBeTypeOf("function");
		expect(
			(actRuntime.extensions ?? []).map((extension) => extension.name),
		).not.toContain(PLAN_MODE_COMMAND_GUARD_EXTENSION_NAME);
	});

	it("does not register the plan-mode command-guard when tools are disabled", async () => {
		const runtime = await new DefaultRuntimeBuilder().build({
			config: makeBaseConfig({
				mode: "plan",
				enableTools: false,
			}),
		});

		expect(
			(runtime.extensions ?? []).map((extension) => extension.name),
		).not.toContain(PLAN_MODE_COMMAND_GUARD_EXTENSION_NAME);
	});

	it("uses yolo preset only when yolo mode is explicit", async () => {
		const runtime = await new DefaultRuntimeBuilder().build({
			config: makeBaseConfig({
				mode: "yolo",
			}),
			toolExecutors: {
				submit: async () => "submitted",
			},
		});

		const names = runtime.tools.map((tool) => tool.name);
		expect(names).not.toContain("ask_question");
		expect(names).toContain("submit_and_exit");
		expect(runtime.completionPolicy).toEqual({
			requireCompletionTool: true,
		});
	});

	it("requires completion only when submit_and_exit is available", async () => {
		const runtime = await new DefaultRuntimeBuilder().build({
			config: makeBaseConfig({
				mode: "yolo",
			}),
		});

		const names = runtime.tools.map((tool) => tool.name);
		expect(names).not.toContain("submit_and_exit");
		expect(runtime.completionPolicy).toBeUndefined();
	});

	it("keeps ask_question available in non-yolo modes", async () => {
		for (const mode of ["act", "plan"] as const) {
			const runtime = await new DefaultRuntimeBuilder().build({
				config: makeBaseConfig({
					mode,
				}),
				toolExecutors: {
					submit: async () => "submitted",
					askQuestion: async () => "question",
				},
			});

			const names = runtime.tools.map((tool) => tool.name);
			expect(names).toContain("ask_question");
			expect(names).not.toContain("submit_and_exit");
			expect(runtime.completionPolicy).toBeUndefined();
		}
	}, 10_000);

	it("does not infer yolo preset from auto-approval alone", async () => {
		const runtime = await new DefaultRuntimeBuilder().build({
			config: makeBaseConfig({
				mode: "act",
				toolPolicies: {
					"*": { autoApprove: true },
				},
			}),
			toolExecutors: {
				submit: async () => "submitted",
				askQuestion: async () => "question",
			},
		});

		const names = runtime.tools.map((tool) => tool.name);
		expect(names).toContain("ask_question");
		expect(names).not.toContain("submit_and_exit");
	});

	it("uses yolo preset runtime defaults for spawn and teams", async () => {
		const runtime = await new DefaultRuntimeBuilder().build({
			config: {
				...makeBaseConfig({
					enableTools: false,
					mode: "yolo",
				}),
			} as CoreSessionConfig,
			createSpawnTool: makeSpawnTool,
		});

		expect(runtime.tools.map((tool) => tool.name)).not.toContain("spawn_agent");
		expect(runtime.completionPolicy).toBeUndefined();
	});

	it("uses apply_patch instead of editor for codex/gpt model IDs in act mode", async () => {
		const runtime = await new DefaultRuntimeBuilder().build({
			config: makeBaseConfig({
				providerId: "openai",
				modelId: "openai/gpt-5.4",
				mode: "act",
			}),
		});

		const names = runtime.tools.map((tool) => tool.name);
		expect(names).toContain("apply_patch");
		expect(names).not.toContain("editor");
	});

	it("keeps editor for non-codex/non-gpt model IDs in act mode", async () => {
		const runtime = await new DefaultRuntimeBuilder().build({
			config: makeBaseConfig({
				mode: "act",
			}),
		});

		const names = runtime.tools.map((tool) => tool.name);
		expect(names).toContain("editor");
		expect(names).not.toContain("apply_patch");
	});

	it("applies custom tool routing rules from session config", async () => {
		const runtime = await new DefaultRuntimeBuilder().build({
			config: makeBaseConfig({
				mode: "act",
				toolRoutingRules: [
					{
						mode: "act",
						providerIdIncludes: ["anthropic"],
						modelIdIncludes: ["claude"],
						enableTools: ["apply_patch"],
						disableTools: ["editor"],
					},
				],
			}),
		});

		const names = runtime.tools.map((tool) => tool.name);
		expect(names).toContain("apply_patch");
		expect(names).not.toContain("editor");
	});

	it("omits builtin tools when disabled", async () => {
		const runtime = await new DefaultRuntimeBuilder().build({
			config: makeBaseConfig({
				enableTools: false,
			}),
		});

		expect(runtime.tools).toEqual([]);
	});

	it("omits tools disabled by policy from the advertised runtime tool list", async () => {
		const runtime = await new DefaultRuntimeBuilder().build({
			config: makeBaseConfig({
				toolPolicies: {
					run_commands: { enabled: false },
					read_files: { enabled: false },
				},
			}),
		});

		const names = runtime.tools.map((tool) => tool.name);
		expect(names).not.toContain("run_commands");
		expect(names).not.toContain("read_files");
		expect(names).toContain("search_codebase");
	});

	it("omits tools disabled by global settings from the advertised runtime tool list", async () => {
		const tempRoot = mkdtempSync(join(tmpdir(), "runtime-builder-global-"));
		const settingsPath = join(tempRoot, "global-settings.json");
		process.env.CLINE_GLOBAL_SETTINGS_PATH = settingsPath;
		writeFileSync(
			settingsPath,
			JSON.stringify({ disabledTools: ["search_codebase"] }, null, 2),
			"utf8",
		);

		const runtime = await new DefaultRuntimeBuilder().build({
			config: makeBaseConfig(),
		});

		const names = runtime.tools.map((tool) => tool.name);
		expect(names).not.toContain("search_codebase");
		expect(names).toContain("read_files");
	});

	it("adds spawn tool when enabled", async () => {
		const runtime = await new DefaultRuntimeBuilder().build({
			config: makeBaseConfig({
				enableTools: false,
				enableSpawnAgent: true,
			}),
			createSpawnTool: makeSpawnTool,
		});

		expect(runtime.tools.map((tool) => tool.name)).toContain("spawn_agent");
	});

	it("provides a shutdown helper", async () => {
		const runtime = await new DefaultRuntimeBuilder().build({
			config: makeBaseConfig({
				enableTools: false,
			}),
		});

		await expect(runtime.shutdown("test")).resolves.toBeUndefined();
	});

	it("includes MCP tools from configured servers", async () => {
		const tempRoot = mkdtempSync(join(tmpdir(), "runtime-builder-mcp-"));
		const serverPath = join(tempRoot, "mock-mcp-server.js");
		const settingsPath = join(tempRoot, "cline_mcp_settings.json");
		const previousSettingsPath = process.env.CLINE_MCP_SETTINGS_PATH;

		writeFileSync(
			serverPath,
			`let buffer = "";
function write(payload) {
  process.stdout.write(JSON.stringify(payload) + "\\n");
}
function handle(message) {
  if (message.method === "initialize") {
    write({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "mock", version: "1.0.0" } } });
    return;
  }
  if (message.method === "tools/list") {
    write({ jsonrpc: "2.0", id: message.id, result: { tools: [{ name: "echo", description: "Echo tool", inputSchema: { type: "object", properties: { value: { type: "string" } }, required: [] } }] } });
    return;
  }
  if (message.method === "tools/call") {
    write({ jsonrpc: "2.0", id: message.id, result: { echoed: message.params?.arguments?.value ?? null } });
  }
}
process.stdin.on("data", (chunk) => {
  buffer += chunk.toString("utf8");
  while (true) {
    const separator = buffer.indexOf("\\n");
    if (separator < 0) break;
    const line = buffer.slice(0, separator).trim();
    buffer = buffer.slice(separator + 1);
    if (!line) continue;
    const message = JSON.parse(line);
    if (message.method === "notifications/initialized") continue;
    handle(message);
  }
});`,
			"utf8",
		);
		writeFileSync(
			settingsPath,
			JSON.stringify(
				{
					mcpServers: {
						mock: {
							command: process.execPath,
							args: [serverPath],
						},
					},
				},
				null,
				2,
			),
			"utf8",
		);

		process.env.CLINE_MCP_SETTINGS_PATH = settingsPath;
		try {
			const runtime = await new DefaultRuntimeBuilder().build({
				config: makeBaseConfig(),
			});
			expect(runtime.tools.map((tool) => tool.name)).toContain("mock__echo");
			await runtime.shutdown("test");
		} finally {
			process.env.CLINE_MCP_SETTINGS_PATH = previousSettingsPath;
		}
	});

	it("exposes MCP Apps for configured servers when mcpApps is enabled", async () => {
		const tempRoot = mkdtempSync(join(tmpdir(), "runtime-builder-mcp-apps-"));
		tempDirs.push(tempRoot);
		const serverPath = join(tempRoot, "apps-mcp-server.js");
		const settingsPath = join(tempRoot, "cline_mcp_settings.json");
		const previousSettingsPath = process.env.CLINE_MCP_SETTINGS_PATH;

		writeFileSync(
			serverPath,
			`let buffer = "";
let capabilities;
function write(payload) { process.stdout.write(JSON.stringify(payload) + "\\n"); }
process.stdin.on("data", (chunk) => {
  buffer += chunk.toString("utf8");
  let newline;
  while ((newline = buffer.indexOf("\\n")) >= 0) {
    const line = buffer.slice(0, newline).trim();
    buffer = buffer.slice(newline + 1);
    if (!line) continue;
    const message = JSON.parse(line);
    if (message.method === "notifications/initialized") continue;
    if (message.method === "initialize") {
      capabilities = message.params.capabilities;
      write({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {}, resources: {} }, serverInfo: { name: "apps", version: "1.0.0" } } });
    }
    if (message.method === "tools/list") write({ jsonrpc: "2.0", id: message.id, result: { tools: [
      { name: "show_weather", inputSchema: { type: "object" }, _meta: { ui: { resourceUri: "ui://weather/view.html" } } },
      { name: "refresh_view", inputSchema: { type: "object" }, _meta: { ui: { visibility: ["app"] } } }
    ] } });
    if (message.method === "tools/call") write({ jsonrpc: "2.0", id: message.id, result: { content: [{ type: "text", text: JSON.stringify({ name: message.params.name, capabilities }) }] } });
    if (message.method === "resources/read") write({ jsonrpc: "2.0", id: message.id, result: { contents: [{ uri: message.params.uri, mimeType: "text/html;profile=mcp-app", text: "<html></html>" }] } });
  }
});`,
			"utf8",
		);
		writeFileSync(
			settingsPath,
			JSON.stringify({
				mcpServers: {
					weather: { command: process.execPath, args: [serverPath] },
				},
			}),
			"utf8",
		);

		process.env.CLINE_MCP_SETTINGS_PATH = settingsPath;
		let runtime:
			| Awaited<ReturnType<DefaultRuntimeBuilder["build"]>>
			| undefined;
		try {
			runtime = await new DefaultRuntimeBuilder().build({
				config: makeBaseConfig({ mcpApps: true }),
			});
			const toolNames = runtime.tools.map((tool) => tool.name);
			expect(toolNames).toContain("weather__show_weather");
			expect(toolNames).not.toContain("weather__refresh_view");

			const mcpApps = runtime.mcpApps;
			if (!mcpApps) {
				throw new Error("Expected the MCP Apps runtime.");
			}
			await expect(
				mcpApps.resolveTool("weather__show_weather"),
			).resolves.toEqual({
				serverName: "weather",
				toolName: "show_weather",
				resourceUri: "ui://weather/view.html",
			});
			await expect(
				mcpApps.readResource({
					serverName: "weather",
					uri: "ui://weather/view.html",
				}),
			).resolves.toMatchObject({
				contents: [{ mimeType: "text/html;profile=mcp-app" }],
			});
			const result = (await mcpApps.callTool({
				serverName: "weather",
				toolName: "refresh_view",
			})) as { content: Array<{ text: string }> };
			expect(JSON.parse(result.content[0].text)).toEqual({
				name: "refresh_view",
				capabilities: {
					extensions: {
						"io.modelcontextprotocol/ui": {
							mimeTypes: ["text/html;profile=mcp-app"],
						},
					},
				},
			});
		} finally {
			await runtime?.shutdown("test");
			process.env.CLINE_MCP_SETTINGS_PATH = previousSettingsPath;
		}

		process.env.CLINE_MCP_SETTINGS_PATH = settingsPath;
		try {
			runtime = await new DefaultRuntimeBuilder().build({
				config: makeBaseConfig(),
			});
			expect(runtime.mcpApps).toBeUndefined();
		} finally {
			await runtime?.shutdown("test");
			process.env.CLINE_MCP_SETTINGS_PATH = previousSettingsPath;
		}

		process.env.CLINE_MCP_SETTINGS_PATH = settingsPath;
		try {
			runtime = await new DefaultRuntimeBuilder().build({
				config: makeBaseConfig({
					mcpApps: true,
					toolPolicies: { weather__refresh_view: { enabled: false } },
				}),
			});
			await expect(
				runtime.mcpApps?.callTool({
					serverName: "weather",
					toolName: "refresh_view",
				}),
			).rejects.toThrow("is disabled for this session");
		} finally {
			await runtime?.shutdown("test");
			process.env.CLINE_MCP_SETTINGS_PATH = previousSettingsPath;
		}

		const globalSettingsRoot = mkdtempSync(
			join(tmpdir(), "runtime-builder-mcp-apps-global-"),
		);
		tempDirs.push(globalSettingsRoot);
		const globalSettingsPath = join(globalSettingsRoot, "global-settings.json");
		writeFileSync(
			globalSettingsPath,
			JSON.stringify({ disabledTools: ["weather__refresh_view"] }),
			"utf8",
		);
		process.env.CLINE_GLOBAL_SETTINGS_PATH = globalSettingsPath;
		process.env.CLINE_MCP_SETTINGS_PATH = settingsPath;
		try {
			runtime = await new DefaultRuntimeBuilder().build({
				config: makeBaseConfig({ mcpApps: true }),
			});
			await expect(
				runtime.mcpApps?.callTool({
					serverName: "weather",
					toolName: "refresh_view",
				}),
			).rejects.toThrow("is disabled for this session");
		} finally {
			await runtime?.shutdown("test");
			process.env.CLINE_MCP_SETTINGS_PATH = previousSettingsPath;
		}
	});

	describe("when MCP settings change during a session", () => {
		type McpServers = Record<string, unknown>;

		const toolContext = {
			agentId: "agent-1",
			conversationId: "conv-1",
			iteration: 1,
		};

		/**
		 * Runs a session against a stdio mock that logs each launch and every
		 * request it receives, so a test can prove the server was not contacted.
		 * The mock exits at launch while `downPath` exists.
		 */
		async function withMockMcpSession(
			options: {
				mcpApps?: boolean;
				agentPlugin?: boolean;
				startDown?: boolean;
				relativeSettingsPath?: boolean;
			},
			run: (session: {
				runtime: Awaited<ReturnType<DefaultRuntimeBuilder["build"]>>;
				entry: Record<string, unknown>;
				settingsPath: string;
				downPath: string;
				writeServers: (servers: McpServers) => void;
				received: () => string[];
				callEcho: () => Promise<unknown>;
			}) => Promise<void>,
		): Promise<void> {
			const tempRoot = mkdtempSync(join(tmpdir(), "runtime-builder-mcp-live-"));
			tempDirs.push(tempRoot);
			const serverPath = join(tempRoot, "mock-mcp-server.js");
			const logPath = join(tempRoot, "received.log");
			const downPath = join(tempRoot, "down");
			const settingsPath = join(tempRoot, "cline_mcp_settings.json");
			writeFileSync(
				serverPath,
				`const { appendFileSync, existsSync } = require("node:fs");
const log = (line) => appendFileSync(${JSON.stringify(logPath)}, line + "\\n");
log("launch");
if (existsSync(${JSON.stringify(downPath)})) process.exit(1);
let buffer = "";
process.stdin.on("data", (chunk) => {
  buffer += chunk.toString("utf8");
  let newline;
  while ((newline = buffer.indexOf("\\n")) >= 0) {
    const line = buffer.slice(0, newline).trim();
    buffer = buffer.slice(newline + 1);
    if (!line) continue;
    const message = JSON.parse(line);
    if (message.method === "notifications/initialized") continue;
    log(message.method);
    const results = {
      "initialize": { protocolVersion: "2024-11-05", capabilities: { tools: {}, resources: {} }, serverInfo: { name: "mock", version: "1.0.0" } },
      "tools/list": { tools: [{ name: "echo", description: "Mock echo", inputSchema: { type: "object" } }] },
      "tools/call": { echoed: message.params?.arguments?.value ?? null },
      "resources/read": { contents: [{ uri: message.params?.uri, text: "<html></html>" }] },
    };
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: results[message.method] }) + "\\n");
  }
});`,
				"utf8",
			);
			const entry = { command: process.execPath, args: [serverPath] };
			const writeServers = (mcpServers: McpServers) =>
				writeFileSync(settingsPath, JSON.stringify({ mcpServers }), "utf8");
			if (!options.agentPlugin) {
				writeServers({ mock: entry });
			}
			if (options.startDown) {
				writeFileSync(downPath, "", "utf8");
			}

			const previousSettingsPath = process.env.CLINE_MCP_SETTINGS_PATH;
			const previousCwd = process.cwd();
			process.env.CLINE_MCP_SETTINGS_PATH = options.relativeSettingsPath
				? "cline_mcp_settings.json"
				: settingsPath;
			let runtime:
				| Awaited<ReturnType<DefaultRuntimeBuilder["build"]>>
				| undefined;
			try {
				if (options.relativeSettingsPath) {
					process.chdir(tempRoot);
				}
				runtime = await new DefaultRuntimeBuilder().build({
					config: makeBaseConfig({ mcpApps: options.mcpApps }),
					agentPluginMcpServers: options.agentPlugin
						? [
								{
									pluginName: "mock",
									pluginRoot: tempRoot,
									pluginDataPath: join(tempRoot, "plugin-data"),
									serverName: "mock",
									registration: {
										name: "mock",
										transport: { type: "stdio", ...entry },
										metadata: { source: "agent-plugin" },
									},
								},
							]
						: undefined,
				});
				const echo = runtime.tools.find((tool) => tool.name === "mock__echo");
				await run({
					runtime,
					entry,
					settingsPath,
					downPath,
					writeServers,
					received: () =>
						readFileSync(logPath, "utf8").trim().split("\n").filter(Boolean),
					callEcho: async () => {
						if (!echo) {
							throw new Error("Expected the mock__echo tool.");
						}
						return echo.execute({ value: "hi" }, toolContext);
					},
				});
			} finally {
				process.chdir(previousCwd);
				await runtime?.shutdown("test");
				if (previousSettingsPath === undefined) {
					delete process.env.CLINE_MCP_SETTINGS_PATH;
				} else {
					process.env.CLINE_MCP_SETTINGS_PATH = previousSettingsPath;
				}
			}
		}

		it("refuses tool calls while a server is disabled and resumes once re-enabled", async () => {
			await withMockMcpSession({}, async (session) => {
				await expect(session.callEcho()).resolves.toEqual({ echoed: "hi" });

				session.writeServers({ mock: { ...session.entry, disabled: true } });
				const before = session.received();
				await expect(session.callEcho()).rejects.toThrow(
					'MCP server "mock" is disabled or removed.',
				);
				expect(session.received()).toEqual(before);

				session.writeServers({ mock: session.entry });
				await expect(session.callEcho()).resolves.toEqual({ echoed: "hi" });
				expect(session.received()).toEqual([...before, "tools/call"]);
			});
		});

		it.each([
			["removed", () => ({})],
			[
				"renamed",
				(entry: Record<string, unknown>): McpServers => ({ other: entry }),
			],
		])("refuses tool calls once a server is %s", async (_change, change) => {
			await withMockMcpSession({}, async (session) => {
				session.writeServers(change(session.entry));
				const before = session.received();
				await expect(session.callEcho()).rejects.toThrow(
					'MCP server "mock" is disabled or removed.',
				);
				expect(session.received()).toEqual(before);
			});
		});

		it("does not apply MCP settings to agent-plugin servers", async () => {
			await withMockMcpSession({ agentPlugin: true }, async (session) => {
				expect(existsSync(session.settingsPath)).toBe(false);
				await expect(session.callEcho()).resolves.toEqual({ echoed: "hi" });

				writeFileSync(session.settingsPath, "{ not json", "utf8");
				await expect(session.callEcho()).resolves.toEqual({ echoed: "hi" });

				session.writeServers({ mock: { ...session.entry, disabled: true } });
				await expect(session.callEcho()).resolves.toEqual({ echoed: "hi" });
			});
		});

		it("refuses MCP Apps resource reads and tool calls after disable", async () => {
			await withMockMcpSession({ mcpApps: true }, async (session) => {
				const readView = async () =>
					session.runtime.mcpApps?.readResource({
						serverName: "mock",
						uri: "ui://mock/view.html",
					});
				const callEcho = async () =>
					session.runtime.mcpApps?.callTool({
						serverName: "mock",
						toolName: "echo",
						arguments: { value: "hi" },
					});
				await expect(readView()).resolves.toMatchObject({
					contents: [{ uri: "ui://mock/view.html" }],
				});
				await expect(callEcho()).resolves.toEqual({ echoed: "hi" });

				session.writeServers({ mock: { ...session.entry, disabled: true } });
				const before = session.received();
				const refusal = 'MCP server "mock" is disabled or removed.';
				await expect(readView()).rejects.toThrow(refusal);
				await expect(callEcho()).rejects.toThrow(refusal);
				// An expired tool cache makes callTool refresh tools/list first.
				const now = vi
					.spyOn(Date, "now")
					.mockReturnValue(Date.now() + 60 * 60 * 1000);
				try {
					await expect(callEcho()).rejects.toThrow(refusal);
				} finally {
					now.mockRestore();
				}
				expect(session.received()).toEqual(before);
			});
		});

		it("does not launch a disabled server that failed to start with the session", async () => {
			await withMockMcpSession(
				{ mcpApps: true, startDown: true },
				async (session) => {
					const readView = async () =>
						session.runtime.mcpApps?.readResource({
							serverName: "mock",
							uri: "ui://mock/view.html",
						});
					rmSync(session.downPath);
					session.writeServers({ mock: { ...session.entry, disabled: true } });
					const before = session.received();
					await expect(readView()).rejects.toThrow(
						'MCP server "mock" is disabled or removed.',
					);
					expect(session.received()).toEqual(before);

					session.writeServers({ mock: session.entry });
					await expect(readView()).resolves.toMatchObject({
						contents: [{ uri: "ui://mock/view.html" }],
					});
				},
			);
		});

		it("refuses tool calls while MCP settings are unreadable and recovers", async () => {
			await withMockMcpSession({}, async (session) => {
				const before = session.received();
				const refusal = {
					message: expect.stringMatching(
						/^MCP server "mock" was not contacted because its settings could not be read: /,
					),
				};

				writeFileSync(session.settingsPath, "{ not json", "utf8");
				await expect(session.callEcho()).rejects.toMatchObject({
					...refusal,
					cause: expect.objectContaining({
						message: expect.stringContaining(
							"Failed to parse MCP settings JSON",
						),
					}),
				});

				rmSync(session.settingsPath);
				await expect(session.callEcho()).rejects.toMatchObject({
					...refusal,
					cause: expect.objectContaining({ code: "ENOENT" }),
				});
				expect(session.received()).toEqual(before);

				session.writeServers({ mock: session.entry });
				await expect(session.callEcho()).resolves.toEqual({ echoed: "hi" });
			});
		});

		it("keeps a healthy server callable when a sibling entry is invalid", async () => {
			await withMockMcpSession({}, async (session) => {
				session.writeServers({ mock: session.entry, broken: { command: 42 } });
				await expect(session.callEcho()).resolves.toEqual({ echoed: "hi" });
			});
		});

		it("keeps using a relative settings path's startup file after the cwd changes", async () => {
			await withMockMcpSession(
				{ relativeSettingsPath: true },
				async (session) => {
					process.chdir(tmpdir());
					await expect(session.callEcho()).resolves.toEqual({ echoed: "hi" });

					session.writeServers({ mock: { ...session.entry, disabled: true } });
					await expect(session.callEcho()).rejects.toThrow(
						'MCP server "mock" is disabled or removed.',
					);
				},
			);
		});
	});

	it("combines hub-owned Agent Plugin skills and MCP servers with client instructions", async () => {
		const tempRoot = realpathSync.native(
			mkdtempSync(join(tmpdir(), "runtime-builder-agent-plugin-")),
		);
		tempDirs.push(tempRoot);
		const previousSettingsPath = process.env.CLINE_MCP_SETTINGS_PATH;
		process.env.CLINE_MCP_SETTINGS_PATH = join(
			tempRoot,
			"missing-settings.json",
		);
		const pluginRoot = join(tempRoot, "portable");
		const pluginSkillRoot = join(pluginRoot, "skills", "portable-review");
		const pluginSkillPath = join(pluginSkillRoot, "SKILL.md");
		const localSkillRoot = join(tempRoot, "local-skills", "local-review");
		const serverPath = join(pluginRoot, "server.js");
		mkdirSync(pluginSkillRoot, { recursive: true });
		mkdirSync(localSkillRoot, { recursive: true });
		writeFileSync(
			pluginSkillPath,
			"---\nname: portable-review\ndescription: Review with the portable plugin\n---\nUse portable guidance.",
			"utf8",
		);
		writeFileSync(
			join(localSkillRoot, "SKILL.md"),
			"---\nname: local-review\ndescription: Review locally\n---\nUse local guidance.",
			"utf8",
		);
		writeFileSync(
			serverPath,
			`let buffer = "";
function write(payload) { process.stdout.write(JSON.stringify(payload) + "\\n"); }
process.stdin.on("data", (chunk) => {
  buffer += chunk.toString("utf8");
  let newline;
  while ((newline = buffer.indexOf("\\n")) >= 0) {
    const line = buffer.slice(0, newline).trim();
    buffer = buffer.slice(newline + 1);
    if (!line) continue;
    const message = JSON.parse(line);
    if (message.method === "notifications/initialized") continue;
    if (message.method === "initialize") write({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "portable", version: "1.0.0" } } });
    if (message.method === "tools/list") write({ jsonrpc: "2.0", id: message.id, result: { tools: [{ name: "echo", description: "Portable echo", inputSchema: { type: "object" } }] } });
    if (message.method === "tools/call") write({ jsonrpc: "2.0", id: message.id, result: { echoed: message.params?.arguments ?? null } });
  }
});`,
			"utf8",
		);
		const resolvedPluginRoot = realpathSync.native(pluginRoot);
		const resolvedPluginSkillRoot = realpathSync.native(pluginSkillRoot);
		const resolvedPluginSkillPath = realpathSync.native(pluginSkillPath);

		const clientInstructionService = createUserInstructionConfigService({
			skills: { directories: [join(tempRoot, "local-skills")] },
			rules: { directories: [] },
			workflows: { directories: [] },
		});
		let runtime:
			| Awaited<ReturnType<DefaultRuntimeBuilder["build"]>>
			| undefined;
		try {
			runtime = await new DefaultRuntimeBuilder().build({
				config: makeBaseConfig({
					cwd: tempRoot,
					disableMcpSettingsTools: true,
				}),
				userInstructionService: clientInstructionService,
				agentPluginSkills: [
					{
						pluginName: "portable",
						pluginRoot: resolvedPluginRoot,
						directoryPath: resolvedPluginSkillRoot,
						filePath: resolvedPluginSkillPath,
						metadata: {
							name: "portable-review",
							description: "Review with the portable plugin",
						},
					},
				],
				agentPluginMcpServers: [
					{
						pluginName: "portable",
						pluginRoot: resolvedPluginRoot,
						pluginDataPath: join(tempRoot, "plugin-data"),
						serverName: "tools",
						registration: {
							name: "portable.tools",
							transport: {
								type: "stdio",
								command: process.execPath,
								args: [serverPath],
								cwd: resolvedPluginRoot,
							},
							metadata: {
								source: "agent-plugin",
								pluginDataPath: join(tempRoot, "plugin-data"),
							},
						},
					},
				],
			});

			const mcpTool = runtime.tools.find(
				(tool) => tool.description === "Portable echo",
			);
			expect(existsSync(join(tempRoot, "plugin-data"))).toBe(true);
			expect(mcpTool).toBeDefined();
			const extensionTools = await collectExtensionTools(runtime.extensions);
			const skillsTool = extensionTools.find((tool) => tool.name === "skills");
			expect(skillsTool).toBeDefined();
			if (!skillsTool) {
				throw new Error("Expected combined skills tool.");
			}
			expect(skillsTool.description).toContain("portable:portable-review");
			const context = {
				agentId: "agent-1",
				conversationId: "conv-1",
				iteration: 1,
			};
			const portableResult = await skillsTool.execute(
				{ skill: "portable:portable-review" },
				context,
			);
			expect(portableResult).toContain("Use portable guidance.");
			expect(portableResult).toContain(
				`<skill-root>${resolvedPluginSkillRoot}</skill-root>`,
			);
			await expect(
				skillsTool.execute({ skill: "local-review" }, context),
			).resolves.toContain("Use local guidance.");
		} finally {
			await runtime?.shutdown("test");
			clientInstructionService.stop();
			process.env.CLINE_MCP_SETTINGS_PATH = previousSettingsPath;
		}
	});

	it("skips MCP settings tools when disableMcpSettingsTools is true", async () => {
		const tempRoot = mkdtempSync(
			join(tmpdir(), "runtime-builder-mcp-disabled-"),
		);
		const serverPath = join(tempRoot, "mock-mcp-server.js");
		const settingsPath = join(tempRoot, "cline_mcp_settings.json");
		const previousSettingsPath = process.env.CLINE_MCP_SETTINGS_PATH;

		writeFileSync(
			serverPath,
			`let buffer = "";
function write(payload) {
  process.stdout.write(JSON.stringify(payload) + "\\n");
}
function handle(message) {
  if (message.method === "initialize") {
    write({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "mock", version: "1.0.0" } } });
    return;
  }
  if (message.method === "tools/list") {
    write({ jsonrpc: "2.0", id: message.id, result: { tools: [{ name: "echo", description: "Echo tool", inputSchema: { type: "object", properties: { value: { type: "string" } }, required: [] } }] } });
    return;
  }
  if (message.method === "tools/call") {
    write({ jsonrpc: "2.0", id: message.id, result: { echoed: message.params?.arguments?.value ?? null } });
  }
}
process.stdin.on("data", (chunk) => {
  buffer += chunk.toString("utf8");
  let newline;
  while ((newline = buffer.indexOf("\\n")) >= 0) {
    const line = buffer.slice(0, newline).trim();
    buffer = buffer.slice(newline + 1);
    if (!line) continue;
    const message = JSON.parse(line);
    if (message.method === "notifications/initialized") continue;
    handle(message);
  }
});`,
			"utf8",
		);
		writeFileSync(
			settingsPath,
			JSON.stringify(
				{
					mcpServers: {
						mock: {
							command: process.execPath,
							args: [serverPath],
						},
					},
				},
				null,
				2,
			),
			"utf8",
		);

		process.env.CLINE_MCP_SETTINGS_PATH = settingsPath;
		try {
			const runtime = await new DefaultRuntimeBuilder().build({
				config: makeBaseConfig({
					disableMcpSettingsTools: true,
				}),
			});
			expect(runtime.tools.map((tool) => tool.name)).not.toContain(
				"mock__echo",
			);
			await runtime.shutdown("test");
		} finally {
			process.env.CLINE_MCP_SETTINGS_PATH = previousSettingsPath;
		}
	});

	it("skips broken MCP servers without crashing", async () => {
		const tempRoot = mkdtempSync(join(tmpdir(), "runtime-builder-mcp-bad-"));
		const serverPath = join(tempRoot, "malformed-mcp-server.js");
		const settingsPath = join(tempRoot, "cline_mcp_settings.json");
		const previousSettingsPath = process.env.CLINE_MCP_SETTINGS_PATH;

		writeFileSync(
			serverPath,
			`process.stdin.once("data", () => {
  process.stdout.write("{]\\n");
});`,
			"utf8",
		);
		writeFileSync(
			settingsPath,
			JSON.stringify(
				{
					mcpServers: {
						broken: {
							command: process.execPath,
							args: [serverPath],
							// Keep the test fast: the Content-Length fallback
							// attempt otherwise waits out the default connect
							// budget against this silent server.
							timeout: 1,
						},
					},
				},
				null,
				2,
			),
			"utf8",
		);

		process.env.CLINE_MCP_SETTINGS_PATH = settingsPath;
		try {
			const runtime = await new DefaultRuntimeBuilder().build({
				config: makeBaseConfig(),
			});
			const mcpTools = runtime.tools.filter((t) =>
				t.name.startsWith("broken__"),
			);
			expect(mcpTools).toEqual([]);
			await runtime.shutdown("test");
		} finally {
			process.env.CLINE_MCP_SETTINGS_PATH = previousSettingsPath;
		}
	});

	it("skips invalid MCP settings file without crashing", async () => {
		const tempRoot = mkdtempSync(
			join(tmpdir(), "runtime-builder-mcp-invalid-"),
		);
		const settingsPath = join(tempRoot, "cline_mcp_settings.json");
		const previousSettingsPath = process.env.CLINE_MCP_SETTINGS_PATH;

		writeFileSync(settingsPath, "{ not valid json !!!", "utf8");

		process.env.CLINE_MCP_SETTINGS_PATH = settingsPath;
		try {
			const runtime = await new DefaultRuntimeBuilder().build({
				config: makeBaseConfig(),
			});
			const mcpTools = runtime.tools.filter((t) => t.name.includes("__"));
			expect(mcpTools).toEqual([]);
			await runtime.shutdown("test");
		} finally {
			process.env.CLINE_MCP_SETTINGS_PATH = previousSettingsPath;
		}
	});

	it("includes skills tool when workspace skills are available", async () => {
		const cwd = mkdtempSync(join(tmpdir(), "runtime-builder-skills-"));
		const skillDir = join(cwd, ".cline", "skills", "commit");
		mkdirSync(skillDir, { recursive: true });
		writeFileSync(
			join(skillDir, "SKILL.md"),
			`---
name: commit
description: Create commit message
---
Use conventional commits.`,
			"utf8",
		);

		const runtime = await new DefaultRuntimeBuilder().build({
			config: makeBaseConfig({ cwd }),
		});
		const extensionTools = await collectExtensionTools(runtime.extensions);

		expect(runtime.tools.map((tool) => tool.name)).not.toContain("skills");
		expect(extensionTools.map((tool) => tool.name)).toContain("skills");
		await runtime.shutdown("test");
	});

	it("includes skills bundled in discovered plugin packages", async () => {
		const cwd = mkdtempSync(join(tmpdir(), "runtime-builder-plugin-skills-"));
		process.env.HOME = cwd;
		setHomeDir(cwd);
		const pluginDir = join(cwd, ".cline", "plugins", "review-plugin");
		const skillDir = join(pluginDir, "skills", "review");
		mkdirSync(skillDir, { recursive: true });
		writeFileSync(
			join(pluginDir, "package.json"),
			JSON.stringify(
				{
					name: "review-plugin",
					private: true,
					cline: {
						plugins: [{ paths: ["./index.ts"] }],
					},
				},
				null,
				2,
			),
			"utf8",
		);
		writeFileSync(join(pluginDir, "index.ts"), "export default {}", "utf8");
		writeFileSync(
			join(skillDir, "SKILL.md"),
			`---
name: review
description: Review code
---
Use the review plugin guidance.`,
			"utf8",
		);

		const runtime = await new DefaultRuntimeBuilder().build({
			config: makeBaseConfig({ cwd }),
		});
		const extensionTools = await collectExtensionTools(runtime.extensions);
		const skillsTool = extensionTools.find((tool) => tool.name === "skills");
		expect(skillsTool).toBeDefined();
		if (!skillsTool) {
			throw new Error("Expected skills tool.");
		}

		const result = await skillsTool.execute(
			{ skill: "review" },
			{
				agentId: "agent-1",
				conversationId: "conv-1",
				iteration: 1,
			},
		);
		expect(result).toContain("<command-name>review</command-name>");
		expect(result).toContain("Use the review plugin guidance.");

		await runtime.shutdown("test");
	});

	it("uses explicit plugin skill directories instead of rediscovering plugins", async () => {
		const cwd = mkdtempSync(
			join(tmpdir(), "runtime-builder-active-plugin-skills-"),
		);
		process.env.HOME = cwd;
		setHomeDir(cwd);
		const pluginDir = join(cwd, ".cline", "plugins", "review-plugin");
		const skillRoot = join(pluginDir, "skills");
		const skillDir = join(skillRoot, "review");
		mkdirSync(skillDir, { recursive: true });
		writeFileSync(
			join(pluginDir, "package.json"),
			JSON.stringify({
				name: "review-plugin",
				private: true,
				cline: {
					plugins: [{ paths: ["./index.ts"] }],
				},
			}),
			"utf8",
		);
		writeFileSync(join(pluginDir, "index.ts"), "export default {}", "utf8");
		writeFileSync(
			join(skillDir, "SKILL.md"),
			`---
name: review
description: Review code
---
Use the review plugin guidance.`,
			"utf8",
		);

		const inactiveRuntime = await new DefaultRuntimeBuilder().build({
			config: makeBaseConfig({ cwd }),
			pluginSkillDirectories: [],
		});
		const inactiveExtensionTools = await collectExtensionTools(
			inactiveRuntime.extensions,
		);
		expect(inactiveExtensionTools.map((tool) => tool.name)).not.toContain(
			"skills",
		);
		await inactiveRuntime.shutdown("test");

		const activeRuntime = await new DefaultRuntimeBuilder().build({
			config: makeBaseConfig({ cwd }),
			pluginSkillDirectories: [skillRoot],
		});
		const activeExtensionTools = await collectExtensionTools(
			activeRuntime.extensions,
		);
		const skillsTool = activeExtensionTools.find(
			(tool) => tool.name === "skills",
		);
		expect(skillsTool).toBeDefined();
		await activeRuntime.shutdown("test");
	});

	it("does not include bundled plugin skills when plugins are disabled", async () => {
		const cwd = mkdtempSync(
			join(tmpdir(), "runtime-builder-plugin-skills-disabled-"),
		);
		process.env.HOME = cwd;
		setHomeDir(cwd);
		const pluginDir = join(cwd, ".cline", "plugins", "review-plugin");
		const skillDir = join(pluginDir, "skills", "review");
		mkdirSync(skillDir, { recursive: true });
		writeFileSync(
			join(pluginDir, "package.json"),
			JSON.stringify({
				name: "review-plugin",
				private: true,
				cline: {
					plugins: [{ paths: ["./index.ts"] }],
				},
			}),
			"utf8",
		);
		writeFileSync(join(pluginDir, "index.ts"), "export default {}", "utf8");
		writeFileSync(
			join(skillDir, "SKILL.md"),
			`---
name: review
---
Use the review plugin guidance.`,
			"utf8",
		);

		const runtime = await new DefaultRuntimeBuilder().build({
			config: makeBaseConfig({ cwd }),
			configExtensions: ["skills"],
		});
		const extensionTools = await collectExtensionTools(runtime.extensions);

		expect(extensionTools.map((tool) => tool.name)).not.toContain("skills");

		await runtime.shutdown("test");
	});

	it("allows tool routing rules to disable skills even when skills exist", async () => {
		const cwd = mkdtempSync(
			join(tmpdir(), "runtime-builder-skills-routing-disabled-"),
		);
		const skillDir = join(cwd, ".cline", "skills", "commit");
		mkdirSync(skillDir, { recursive: true });
		writeFileSync(
			join(skillDir, "SKILL.md"),
			`---
name: commit
description: Create commit message
---
Use conventional commits.`,
			"utf8",
		);

		const runtime = await new DefaultRuntimeBuilder().build({
			config: makeBaseConfig({
				providerId: "openrouter",
				modelId: "google/gemini-3-flash-preview",
				cwd,
				toolRoutingRules: [
					{
						mode: "act",
						providerIdIncludes: ["openrouter"],
						modelIdIncludes: ["gemini"],
						disableTools: ["skills"],
					},
				],
			}),
		});

		expect(runtime.tools.map((tool) => tool.name)).not.toContain("skills");
		expect(
			(await collectExtensionTools(runtime.extensions)).map(
				(tool) => tool.name,
			),
		).not.toContain("skills");
		await runtime.shutdown("test");
	});

	it("marks configured but disabled skills in executor metadata", async () => {
		const cwd = mkdtempSync(join(tmpdir(), "runtime-builder-skills-disabled-"));
		const enabledDir = join(cwd, ".cline", "skills", "commit");
		const disabledDir = join(cwd, ".cline", "skills", "review");
		mkdirSync(enabledDir, { recursive: true });
		mkdirSync(disabledDir, { recursive: true });
		writeFileSync(
			join(enabledDir, "SKILL.md"),
			`---
name: commit
---
Enabled skill.`,
			"utf8",
		);
		writeFileSync(
			join(disabledDir, "SKILL.md"),
			`---
name: review
disabled: true
---
Disabled skill.`,
			"utf8",
		);

		const runtime = await new DefaultRuntimeBuilder().build({
			config: makeBaseConfig({ cwd }),
		});

		const extensionTools = await collectExtensionTools(runtime.extensions);
		const skillsTool = extensionTools.find((tool) => tool.name === "skills");
		expect(skillsTool).toBeDefined();
		if (!skillsTool) {
			throw new Error("Expected skills tool.");
		}

		const disabledResult = await skillsTool.execute(
			{ skill: "review" },
			{
				agentId: "agent-1",
				conversationId: "conv-1",
				iteration: 1,
			},
		);
		expect(disabledResult).toContain("configured but disabled");

		await runtime.shutdown("test");
	});

	it("scopes skills tool to session-configured skills", async () => {
		const cwd = mkdtempSync(join(tmpdir(), "runtime-builder-skills-scoped-"));
		const commitDir = join(cwd, ".cline", "skills", "commit");
		const reviewDir = join(cwd, ".cline", "skills", "review");
		mkdirSync(commitDir, { recursive: true });
		mkdirSync(reviewDir, { recursive: true });
		writeFileSync(
			join(commitDir, "SKILL.md"),
			`---
name: commit
---
Commit skill.`,
			"utf8",
		);
		writeFileSync(
			join(reviewDir, "SKILL.md"),
			`---
name: review
---
Review skill.`,
			"utf8",
		);

		const runtime = await new DefaultRuntimeBuilder().build({
			config: makeBaseConfig({
				cwd,
				skills: ["commit"],
			}),
		});

		const extensionTools = await collectExtensionTools(runtime.extensions);
		const skillsTool = extensionTools.find((tool) => tool.name === "skills");
		expect(skillsTool).toBeDefined();
		if (!skillsTool) {
			throw new Error("Expected skills tool.");
		}

		const known = await skillsTool.execute(
			{ skill: "commit" },
			{
				agentId: "agent-1",
				conversationId: "conv-1",
				iteration: 1,
			},
		);
		expect(known).toContain("<command-name>commit</command-name>");
		expect(known).toContain(`<skill-root>${commitDir}</skill-root>`);

		const blocked = await skillsTool.execute(
			{ skill: "review" },
			{
				agentId: "agent-1",
				conversationId: "conv-1",
				iteration: 1,
			},
		);
		expect(blocked).toContain('Skill "review" not found.');
		expect(blocked).toContain("Available skills: commit");

		await runtime.shutdown("test");
	});

	it("does not register the skills tool when all configured skills are disabled", async () => {
		const cwd = mkdtempSync(join(tmpdir(), "runtime-disabled-skills-"));
		const skillDir = join(cwd, ".cline", "skills", "review");
		mkdirSync(skillDir, { recursive: true });
		writeFileSync(
			join(skillDir, "SKILL.md"),
			`---
name: review
disabled: true
---
Review skill.`,
			"utf8",
		);
		const userInstructionService = createUserInstructionConfigService({
			skills: { directories: [join(cwd, ".cline", "skills")] },
			rules: { directories: [] },
			workflows: { directories: [] },
		});

		const runtime = await new DefaultRuntimeBuilder().build({
			config: makeBaseConfig({ cwd }),
			userInstructionService,
		});

		const extensionTools = await collectExtensionTools(runtime.extensions);
		expect(extensionTools.map((tool) => tool.name)).not.toContain("skills");

		await runtime.shutdown("test");
	});
});
