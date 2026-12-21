import type { AgentToolContext } from "@cline/shared";
import { describe, expect, it, vi } from "vitest";
import { createProgressiveMcpTools } from "./progressive-tools";
import { createMcpTools } from "./tools";
import type { McpToolDescriptor, McpToolProvider } from "./types";

function makeToolContext(): AgentToolContext {
	return {
		toolCallId: "call-1",
		agentId: "agent-1",
		conversationId: "conv-1",
		iteration: 1,
	};
}

function makeLargeCatalog(count: number): McpToolDescriptor[] {
	return Array.from({ length: count }, (_, index) => ({
		name: `tool_${index}`,
		description: `Perform operation #${index} on remote resource and return structured metadata.`,
		inputSchema: {
			type: "object",
			properties: {
				id: { type: "string", description: `Resource identifier ${index}` },
				filter: { type: "string", description: "Optional filter expression" },
				includeDetails: { type: "boolean" },
			},
			required: ["id"],
		},
	}));
}

describe("createProgressiveMcpTools", () => {
	it("replaces N eager tool schemas with 2 constant-size meta-tools", async () => {
		const catalog = makeLargeCatalog(50);
		const provider: McpToolProvider = {
			listTools: vi.fn(async () => catalog),
			callTool: vi.fn(async () => ({ ok: true })),
		};

		const eagerTools = await createMcpTools({ serverName: "github", provider });
		const progressiveTools = createProgressiveMcpTools({
			serverNames: ["github"],
			provider,
		});

		expect(eagerTools).toHaveLength(50);
		expect(progressiveTools.map((t) => t.name)).toEqual([
			"discover_mcp_tools",
			"execute_mcp_tools",
		]);

		const eagerBytes = JSON.stringify(
			eagerTools.map((t) => ({
				name: t.name,
				description: t.description,
				inputSchema: t.inputSchema,
			})),
		).length;
		const progressiveBytes = JSON.stringify(
			progressiveTools.map((t) => ({
				name: t.name,
				description: t.description,
			})),
		).length;

		expect(eagerBytes / progressiveBytes).toBeGreaterThan(10);
	});

	it("discovers matching tools on demand and filters app-only tools", async () => {
		const provider: McpToolProvider = {
			listTools: vi.fn(async (serverName) => {
				if (serverName === "git") {
					return [
						{
							name: "git_commit",
							description: "Record staged changes to the repository",
							inputSchema: {
								type: "object",
								properties: { message: { type: "string" } },
							},
						},
						{
							name: "git_status",
							description: "Show working tree status",
							inputSchema: { type: "object", properties: {} },
						},
						{
							name: "ui_only_tool",
							description: "Hidden from model",
							inputSchema: { type: "object", properties: {} },
							_meta: { ui: { visibility: ["app"] } },
						},
					];
				}
				return [
					{
						name: "read_file",
						description: "Read file contents",
						inputSchema: {
							type: "object",
							properties: { path: { type: "string" } },
						},
					},
				];
			}),
			callTool: vi.fn(),
		};

		const [discoverTool] = createProgressiveMcpTools({
			serverNames: ["git", "fs"],
			provider,
		});

		const result = (await discoverTool.execute(
			{ query: "git commit", limit: 5 },
			makeToolContext(),
		)) as {
			totalAvailable: number;
			returned: number;
			tools: Array<{
				serverName: string;
				toolName: string;
				inputSchema: unknown;
			}>;
		};

		expect(result.totalAvailable).toBe(3);
		expect(result.tools[0]).toMatchObject({
			serverName: "git",
			toolName: "git_commit",
			inputSchema: {
				type: "object",
				properties: { message: { type: "string" } },
			},
		});
		expect(result.tools.some((t) => t.toolName === "ui_only_tool")).toBe(false);
	});

	it("executes batched MCP calls in a single turn with per-call error isolation", async () => {
		const callTool = vi.fn(async ({ toolName, arguments: args }) => {
			if (toolName === "boom") {
				throw new Error("tool failed");
			}
			return { toolName, args };
		});
		const provider: McpToolProvider = {
			listTools: vi.fn(async () => []),
			callTool,
		};

		const [, executeTool] = createProgressiveMcpTools({
			serverNames: ["git"],
			provider,
		});

		const response = (await executeTool.execute(
			{
				parallel: true,
				calls: [
					{ serverName: "git", toolName: "git_status" },
					{ serverName: "git", toolName: "boom", arguments: { x: 1 } },
					{ serverName: "unknown", toolName: "noop" },
				],
			},
			makeToolContext(),
		)) as {
			results: Array<{
				serverName: string;
				toolName: string;
				ok: boolean;
				result?: unknown;
				error?: string;
			}>;
		};

		expect(callTool).toHaveBeenCalledTimes(2);
		expect(response.results).toEqual([
			{
				serverName: "git",
				toolName: "git_status",
				ok: true,
				result: { toolName: "git_status", args: undefined },
			},
			{
				serverName: "git",
				toolName: "boom",
				ok: false,
				error: "tool failed",
			},
			{
				serverName: "unknown",
				toolName: "noop",
				ok: false,
				error: "Unknown MCP server: unknown",
			},
		]);
	});
});
