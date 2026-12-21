import { type AgentTool, createTool } from "@cline/shared";
import { z } from "zod";
import { isMcpToolVisibleToModel } from "./apps";
import type { McpToolDescriptor, McpToolProvider } from "./types";

export interface CreateProgressiveMcpToolsOptions {
	serverNames: readonly string[];
	provider: McpToolProvider;
	timeoutMs?: number;
	retryable?: boolean;
	maxRetries?: number;
	defaultDiscoveryLimit?: number;
}

interface IndexedMcpTool {
	serverName: string;
	descriptor: McpToolDescriptor;
	searchText: string;
}

const DEFAULT_DISCOVERY_LIMIT = 10;
const MAX_DISCOVERY_LIMIT = 50;

const discoverInputSchema = z.object({
	query: z
		.string()
		.optional()
		.describe(
			"Keyword(s) to match against MCP tool names and descriptions (e.g. 'git commit' or 'read file'). Omit to list top tools.",
		),
	serverName: z
		.string()
		.optional()
		.describe("Optional MCP server name filter."),
	limit: z
		.number()
		.int()
		.min(1)
		.max(MAX_DISCOVERY_LIMIT)
		.optional()
		.describe("Maximum number of tool schemas to return (default: 10)."),
});

const batchCallItemSchema = z.object({
	serverName: z.string().min(1).describe("Target MCP server name."),
	toolName: z.string().min(1).describe("Exact MCP tool name."),
	arguments: z
		.record(z.string(), z.unknown())
		.optional()
		.describe("JSON arguments matching the tool's inputSchema."),
});

const executeInputSchema = z.object({
	calls: z
		.array(batchCallItemSchema)
		.min(1)
		.describe("One or more MCP tool calls to execute."),
	parallel: z
		.boolean()
		.optional()
		.describe("Execute calls concurrently when independent (default: false)."),
});

function scoreToolMatch(
	entry: IndexedMcpTool,
	terms: readonly string[],
): number {
	if (terms.length === 0) {
		return 1;
	}
	const nameLower = entry.descriptor.name.toLowerCase();
	let score = 0;
	for (const term of terms) {
		if (nameLower === term) {
			score += 5;
		} else if (nameLower.includes(term)) {
			score += 3;
		} else if (entry.searchText.includes(term)) {
			score += 1;
		}
	}
	return score;
}

/**
 * Create progressive MCP discovery and batch-execution tools.
 *
 * Instead of eagerly injecting every MCP tool's full JSON schema into every
 * LLM turn, this exposes two constant-size meta-tools:
 * - `discover_mcp_tools`: on-demand keyword/server lookup returning full `inputSchema`s.
 * - `execute_mcp_tools`: executes one or more MCP tool calls in a single turn.
 */
export function createProgressiveMcpTools(
	options: CreateProgressiveMcpToolsOptions,
): AgentTool[] {
	const defaultLimit = options.defaultDiscoveryLimit ?? DEFAULT_DISCOVERY_LIMIT;
	const allowedServers = new Set(options.serverNames);

	const loadIndex = async (
		serverFilter?: string,
	): Promise<IndexedMcpTool[]> => {
		const targets = serverFilter
			? allowedServers.has(serverFilter)
				? [serverFilter]
				: []
			: [...options.serverNames];

		const perServer = await Promise.all(
			targets.map(async (serverName) => {
				const descriptors = await options.provider.listTools(serverName);
				return descriptors
					.filter(isMcpToolVisibleToModel)
					.map((descriptor) => ({
						serverName,
						descriptor,
						searchText:
							`${serverName} ${descriptor.name} ${descriptor.description ?? ""}`.toLowerCase(),
					}));
			}),
		);
		return perServer.flat();
	};

	const discoverTool = createTool<unknown, unknown>({
		name: "discover_mcp_tools",
		resultPolicy: "cache-oversized",
		description: `Search and hydrate schemas on demand for MCP tools across configured servers (${options.serverNames.join(", ") || "none"}). Call this before execute_mcp_tools when you need a tool's exact name or inputSchema.`,
		inputSchema: z.toJSONSchema(discoverInputSchema) as Record<string, unknown>,
		timeoutMs: options.timeoutMs,
		retryable: options.retryable,
		maxRetries: options.maxRetries,
		execute: async (rawInput: unknown) => {
			const input = discoverInputSchema.parse(rawInput ?? {});
			const terms = (input.query ?? "")
				.trim()
				.toLowerCase()
				.split(/\s+/)
				.filter(Boolean);
			const limit = input.limit ?? defaultLimit;
			const index = await loadIndex(input.serverName);

			const ranked = index
				.map((entry) => ({ entry, score: scoreToolMatch(entry, terms) }))
				.filter((item) => item.score > 0)
				.sort((a, b) => b.score - a.score)
				.slice(0, limit)
				.map(({ entry }) => ({
					serverName: entry.serverName,
					toolName: entry.descriptor.name,
					description: entry.descriptor.description ?? "",
					inputSchema: entry.descriptor.inputSchema,
				}));

			return {
				totalAvailable: index.length,
				returned: ranked.length,
				tools: ranked,
			};
		},
	});

	const executeTool = createTool<unknown, unknown>({
		name: "execute_mcp_tools",
		resultPolicy: "cache-oversized",
		description:
			"Execute one or a batch of MCP tool calls in a single turn. Use discover_mcp_tools first to inspect tool names and input schemas.",
		inputSchema: z.toJSONSchema(executeInputSchema) as Record<string, unknown>,
		timeoutMs: options.timeoutMs,
		retryable: options.retryable,
		maxRetries: options.maxRetries,
		execute: async (rawInput: unknown, context) => {
			const input = executeInputSchema.parse(rawInput);

			const runSingle = async (
				call: z.infer<typeof batchCallItemSchema>,
			): Promise<{
				serverName: string;
				toolName: string;
				ok: boolean;
				result?: unknown;
				error?: string;
			}> => {
				if (!allowedServers.has(call.serverName)) {
					return {
						serverName: call.serverName,
						toolName: call.toolName,
						ok: false,
						error: `Unknown MCP server: ${call.serverName}`,
					};
				}
				try {
					const result = await options.provider.callTool({
						serverName: call.serverName,
						toolName: call.toolName,
						arguments: call.arguments,
						context,
					});
					return {
						serverName: call.serverName,
						toolName: call.toolName,
						ok: true,
						result,
					};
				} catch (error) {
					return {
						serverName: call.serverName,
						toolName: call.toolName,
						ok: false,
						error: error instanceof Error ? error.message : String(error),
					};
				}
			};

			if (input.parallel) {
				const results = await Promise.all(input.calls.map(runSingle));
				return { results };
			}

			const results = [];
			for (const call of input.calls) {
				results.push(await runSingle(call));
			}
			return { results };
		},
	});

	return [discoverTool, executeTool];
}
