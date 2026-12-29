import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { RuleScope, ToggleClineRuleRequest } from "@shared/proto/cline/file"
import fs from "fs/promises"
import os from "os"
import path from "path"
import sinon from "sinon"
import { toggleClineRule } from "@/core/controller/file/toggleClineRule"
import { HostProvider } from "@/hosts/host-provider"
import { setVscodeHostProviderMock } from "@/test/host-provider-test-utils"
import { refreshClineRulesToggles } from "../cline-rules"
import { readSdkEnabledState } from "../frontmatter"
import { createRuleFile } from "../rule-helpers"

let sandbox: sinon.SinonSandbox
let workspace: string

beforeEach(async () => {
	sandbox = sinon.createSandbox()
	workspace = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "cline-create-rule-test-")))
	setVscodeHostProviderMock()
	sandbox.stub(HostProvider, "workspace").get(() => ({
		getWorkspacePaths: async () => ({ paths: [workspace] }),
	}))
})

afterEach(async () => {
	sandbox.restore()
	HostProvider.reset()
	await fs.rm(workspace, { recursive: true, force: true })
})

function createController() {
	const localToggles: Record<string, boolean> = {}
	const globalState = new Map<string, unknown>([
		["globalClineRulesToggles", {}],
		["remoteRulesToggles", {}],
	])
	const workspaceState = new Map<string, unknown>([["localClineRulesToggles", localToggles]])

	return {
		stateManager: {
			getGlobalSettingsKey: (key: string) => (globalState.get(key) ?? {}) as Record<string, boolean>,
			getWorkspaceStateKey: (key: string) => (workspaceState.get(key) ?? {}) as Record<string, boolean>,
			getGlobalStateKey: (key: string) => (globalState.get(key) ?? {}) as Record<string, boolean>,
			setGlobalState: (key: string, value: unknown) => globalState.set(key, value),
			setWorkspaceState: (key: string, value: unknown) => workspaceState.set(key, value),
		},
	}
}

describe("createRuleFile", () => {
	it("creates a workspace rule that the real refresh reports as enabled", async () => {
		const created = await createRuleFile(false, "my-rule.md", workspace, "cline")
		expect(created.filePath).toBe(path.join(workspace, ".clinerules", "my-rule.md"))
		expect(created.fileExists).toBe(false)

		const controller = createController()
		const { localToggles: refreshed } = await refreshClineRulesToggles(controller as never, workspace)

		expect(refreshed[created.filePath as string]).toBe(true)
		const storedToggles = controller.stateManager.getWorkspaceStateKey("localClineRulesToggles")
		expect(storedToggles[created.filePath as string]).toBe(true)
	})

	it("creates a rule that can be toggled off and on without losing its starter content", async () => {
		const created = await createRuleFile(false, "my-rule.md", workspace, "cline")
		const rulePath = created.filePath as string
		const initialContent = await fs.readFile(rulePath, "utf8")
		expect(initialContent).toBe("# my-rule\n")

		const controller = createController()
		await refreshClineRulesToggles(controller as never, workspace)
		const localToggles = controller.stateManager.getWorkspaceStateKey("localClineRulesToggles")
		expect(localToggles[rulePath]).toBe(true)

		await toggleClineRule(
			controller as never,
			ToggleClineRuleRequest.create({ scope: RuleScope.LOCAL, rulePath, enabled: false }),
		)
		expect(localToggles[rulePath]).toBe(false)
		expect(readSdkEnabledState(await fs.readFile(rulePath, "utf8"))).toBe(false)

		await toggleClineRule(
			controller as never,
			ToggleClineRuleRequest.create({ scope: RuleScope.LOCAL, rulePath, enabled: true }),
		)
		expect(localToggles[rulePath]).toBe(true)
		expect(readSdkEnabledState(await fs.readFile(rulePath, "utf8"))).toBe(true)
		expect(await fs.readFile(rulePath, "utf8")).toBe(initialContent)
	})

	it("keeps a new workflow file empty", async () => {
		const created = await createRuleFile(false, "my-workflow.md", workspace, "workflow")
		expect(created.fileExists).toBe(false)
		expect(await fs.readFile(created.filePath as string, "utf8")).toBe("")
	})

	it("leaves an existing rule file untouched and reports that it exists", async () => {
		const rulePath = path.join(workspace, ".clinerules", "existing.md")
		const content = "# Existing\n\nDo not overwrite me.\n"
		await fs.mkdir(path.dirname(rulePath), { recursive: true })
		await fs.writeFile(rulePath, content, "utf8")

		const created = await createRuleFile(false, "existing.md", workspace, "cline")

		expect(created.filePath).toBe(rulePath)
		expect(created.fileExists).toBe(true)
		expect(await fs.readFile(rulePath, "utf8")).toBe(content)
	})
})
