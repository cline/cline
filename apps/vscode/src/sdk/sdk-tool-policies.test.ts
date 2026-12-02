import { defaultMcpToolNameTransform } from "@cline/core"
import { type AutoApprovalSettings, DEFAULT_AUTO_APPROVAL_SETTINGS } from "@shared/AutoApprovalSettings"
import { describe, expect, it } from "vitest"
import type { McpHub } from "@/services/mcp/McpHub"
import { buildToolPolicies, isToolAutoApproved } from "./sdk-tool-policies"

describe("isToolAutoApproved", () => {
	it("does not auto-approve command tools by default", () => {
		expect(isToolAutoApproved("run_commands", DEFAULT_AUTO_APPROVAL_SETTINGS)).toBe(false)
	})

	it("uses executeSafeCommands as the single command approval flag", () => {
		const settings = {
			...DEFAULT_AUTO_APPROVAL_SETTINGS,
			actions: {
				...DEFAULT_AUTO_APPROVAL_SETTINGS.actions,
				executeSafeCommands: false,
				executeAllCommands: true,
			},
		}

		expect(isToolAutoApproved("run_commands", settings)).toBe(false)
	})

	it("auto-approves all MCP tools when the Use MCP servers toggle is on", () => {
		const settings = {
			...DEFAULT_AUTO_APPROVAL_SETTINGS,
			actions: { ...DEFAULT_AUTO_APPROVAL_SETTINGS.actions, useMcp: true },
		}

		expect(isToolAutoApproved("firecrawl__scrape", settings)).toBe(true)
	})

	it("prompts for MCP tools when the Use MCP servers toggle is off", () => {
		const settings = {
			...DEFAULT_AUTO_APPROVAL_SETTINGS,
			actions: { ...DEFAULT_AUTO_APPROVAL_SETTINGS.actions, useMcp: false },
		}

		expect(isToolAutoApproved("firecrawl__scrape", settings)).toBe(false)
	})
})

// Minimal stand-in for the hub: only the surface the policy code reads.
function fakeHub(
	servers = [
		{
			name: "db",
			tools: [
				{ name: "search_rows", autoApprove: true },
				{ name: "drop_all_tables", autoApprove: false },
			],
		},
		{
			name: "files",
			tools: [{ name: "read_note", autoApprove: true }],
		},
	],
): McpHub {
	return { getServers: () => servers } as unknown as McpHub
}

function settings(useMcp: boolean): AutoApprovalSettings {
	return { actions: { useMcp } } as AutoApprovalSettings
}

describe("MCP per-tool autoApprove (cline/cline#15574)", () => {
	it("consults the current checkbox even after the session starts", () => {
		const tool = { name: "read_note", autoApprove: true }
		const hub = fakeHub([{ name: "files", tools: [tool] }])
		const policies = buildToolPolicies(settings(true), hub)
		expect(policies.files__read_note).toEqual({ autoApprove: false })
		expect(isToolAutoApproved("files__read_note", settings(true), hub)).toBe(true)
		tool.autoApprove = false
		expect(isToolAutoApproved("files__read_note", settings(true), hub)).toBe(false)
	})

	it.each(["Team Notes", "notes__archive", "n".repeat(70)])("matches the registered SDK name for %s", (serverName) => {
		const tool = { name: "read_note", autoApprove: true }
		const hub = fakeHub([{ name: serverName, tools: [tool] }])
		const name = defaultMcpToolNameTransform({ serverName, toolName: tool.name })
		expect(buildToolPolicies(settings(true), hub)[name]).toEqual({ autoApprove: false })
		expect(isToolAutoApproved(name, settings(true), hub)).toBe(true)
		expect(isToolAutoApproved(name, settings(false), hub)).toBe(false)
	})

	it("prompts when two server and tool pairs share an SDK name", () => {
		const hub = fakeHub([
			{ name: "team", tools: [{ name: "notes__read", autoApprove: true }] },
			{ name: "team__notes", tools: [{ name: "read", autoApprove: false }] },
		])
		expect(isToolAutoApproved("team__notes__read", settings(true), hub)).toBe(false)
	})

	it("isToolAutoApproved: listed runs silent, unlisted prompts", () => {
		const hub = fakeHub()
		expect(isToolAutoApproved("db__search_rows", settings(true), hub)).toBe(true)
		expect(isToolAutoApproved("db__drop_all_tables", settings(true), hub)).toBe(false)
	})

	it("isToolAutoApproved: listed still prompts when the global toggle is off", () => {
		expect(isToolAutoApproved("db__search_rows", settings(false), fakeHub())).toBe(false)
	})

	it("isToolAutoApproved: unknown server/tool fails closed (prompts)", () => {
		const hub = fakeHub()
		expect(isToolAutoApproved("nope__search_rows", settings(true), hub)).toBe(false)
		expect(isToolAutoApproved("db__no_such_tool", settings(true), hub)).toBe(false)
	})

	it("isToolAutoApproved without a hub keeps the legacy global behavior", () => {
		expect(isToolAutoApproved("db__search_rows", settings(true))).toBe(true)
		expect(isToolAutoApproved("db__search_rows", settings(false))).toBe(false)
	})
})
