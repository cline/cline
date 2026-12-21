import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
	resolveIdentity: vi.fn(),
	isRetrievalEnabled: vi.fn(),
	list: vi.fn(),
	close: vi.fn(),
	retrieve: vi.fn(),
	format: vi.fn(),
	create: vi.fn(),
}))

vi.mock("@cline/core", () => ({
	resolveTrustedWorkspaceMemoryIdentity: mocks.resolveIdentity,
	SqliteProjectMemoryStore: class {
		isRetrievalEnabled = mocks.isRetrievalEnabled
		list = mocks.list
		close = mocks.close
		create = mocks.create
	},
	retrieveRelevantProjectMemory: mocks.retrieve,
}))

vi.mock("@cline/shared", () => ({
	formatUntrustedProjectMemoryContext: mocks.format,
}))

import { appendProjectMemoryPromptContext } from "./project-memory-prompt-context"

describe("appendProjectMemoryPromptContext", () => {
	const record = {
		id: "record-1", workspaceId: "workspace-a", category: "architecture",
		title: "Architecture", content: "Use modular services.", provenance: "user",
		createdAt: "2026-12-20T00:00:00.000Z", updatedAt: "2026-12-20T00:00:00.000Z",
	}

	beforeEach(() => {
		vi.clearAllMocks()
		mocks.resolveIdentity.mockReturnValue({ workspaceId: "workspace-a" })
		mocks.isRetrievalEnabled.mockReturnValue(true)
		mocks.list.mockReturnValue([record])
		mocks.retrieve.mockReturnValue({ records: [record], totalCharacters: record.title.length + record.content.length })
		mocks.format.mockReturnValue("<project_memory_context trust=\"untrusted\">notes</project_memory_context>")
	})

	it("appends selected notes only for a trusted, consented local workspace", () => {
		const result = appendProjectMemoryPromptContext({ prompt: "Fix the service", query: "service architecture", workspaceRoot: "/trusted/project", cloudTarget: "local" })
		expect(result).toContain("Fix the service")
		expect(result).toContain("trust=\"untrusted\"")
		expect(mocks.resolveIdentity).toHaveBeenCalledWith("/trusted/project")
		expect(mocks.list).toHaveBeenCalledWith("workspace-a", 500)
		expect(mocks.retrieve).toHaveBeenCalledWith("workspace-a", "service architecture", [record])
		expect(mocks.close).toHaveBeenCalled()
	})

	it("does not read records without separate retrieval consent", () => {
		mocks.isRetrievalEnabled.mockReturnValue(false)
		const prompt = "Keep this prompt unchanged"
		expect(appendProjectMemoryPromptContext({ prompt, query: "architecture", workspaceRoot: "/trusted/project", cloudTarget: "local" })).toBe(prompt)
		expect(mocks.list).not.toHaveBeenCalled()
	})

	it("does not access local memory for cloud tasks", () => {
		const prompt = "Cloud task prompt"
		expect(appendProjectMemoryPromptContext({ prompt, query: "architecture", workspaceRoot: "/trusted/project", cloudTarget: "cloud" })).toBe(prompt)
		expect(mocks.resolveIdentity).not.toHaveBeenCalled()
		expect(mocks.list).not.toHaveBeenCalled()
	})

	it("fails closed for an untrusted workspace", () => {
		mocks.resolveIdentity.mockImplementation(() => { throw new Error("Workspace is not trusted") })
		expect(() => appendProjectMemoryPromptContext({ prompt: "Prompt", query: "architecture", workspaceRoot: "/untrusted", cloudTarget: "local" })).toThrow(/not trusted/)
		expect(mocks.list).not.toHaveBeenCalled()
	})

	it("performs no writes while retrieving context", () => {
		appendProjectMemoryPromptContext({ prompt: "Prompt", query: "architecture", workspaceRoot: "/trusted/project", cloudTarget: "local" })
		expect(mocks.close).toHaveBeenCalledTimes(1)
		expect(mocks.list).toHaveBeenCalledTimes(1)
		expect(mocks.create).not.toHaveBeenCalled()
	})
})
