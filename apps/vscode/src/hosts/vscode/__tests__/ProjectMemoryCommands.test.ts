import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
	registerCommand: vi.fn(),
	showQuickPick: vi.fn(),
	showWarningMessage: vi.fn(),
	showInformationMessage: vi.fn(),
	showErrorMessage: vi.fn(),
	showInputBox: vi.fn(),
	showSaveDialog: vi.fn(),
	showWorkspaceFolderPick: vi.fn(),
	writeFile: vi.fn(),
	resolveIdentity: vi.fn(),
	create: vi.fn(),
	list: vi.fn(),
	exportMemory: vi.fn(),
	deleteMemory: vi.fn(),
	update: vi.fn(),
	close: vi.fn(),
	storeInstance: undefined as any,
	commandHandler: undefined as ((...args: any[]) => Promise<void>) | undefined,
}))

vi.mock("vscode", () => ({
	commands: {
		registerCommand: mocks.registerCommand.mockImplementation((_id: string, handler: (...args: any[]) => Promise<void>) => {
			mocks.commandHandler = handler
			return { dispose: vi.fn() }
		}),
	},
	workspace: {
		workspaceFolders: [{ uri: { fsPath: "/trusted/project" } }],
		fs: { writeFile: mocks.writeFile },
	},
	window: {
		showQuickPick: mocks.showQuickPick,
		showWarningMessage: mocks.showWarningMessage,
		showInformationMessage: mocks.showInformationMessage,
		showErrorMessage: mocks.showErrorMessage,
		showInputBox: mocks.showInputBox,
		showSaveDialog: mocks.showSaveDialog,
		showWorkspaceFolderPick: mocks.showWorkspaceFolderPick,
	},
	Uri: { file: (path: string) => ({ fsPath: path }) },
	Disposable: { from: (...items: unknown[]) => ({ items, dispose: vi.fn() }) },
}))

vi.mock("@cline/core", () => ({
	SqliteProjectMemoryStore: class {
		constructor() {
			mocks.storeInstance = this
		}
		create = mocks.create
		list = mocks.list
		export = mocks.exportMemory
		delete = mocks.deleteMemory
		update = mocks.update
		close = mocks.close
	},
	resolveTrustedWorkspaceMemoryIdentity: mocks.resolveIdentity,
}))

import { registerProjectMemoryCommands } from "../ProjectMemoryCommands"

describe("ProjectMemoryCommands", () => {
	const globalState = {
		get: vi.fn(),
		update: vi.fn(),
	}

	beforeEach(() => {
		vi.clearAllMocks()
		mocks.commandHandler = undefined
		mocks.storeInstance = undefined
		mocks.resolveIdentity.mockReturnValue({ workspaceId: "workspace-sha256-v1:test" })
		mocks.showQuickPick.mockResolvedValue(undefined)
		mocks.showWarningMessage.mockResolvedValue(undefined)
		mocks.showInformationMessage.mockResolvedValue(undefined)
		mocks.list.mockReturnValue([])
		globalState.get.mockReturnValue(false)
		globalState.update.mockResolvedValue(undefined)
		registerProjectMemoryCommands(globalState as any)
	})

	it("registers the command and requires explicit confirmation to enable memory", async () => {
		mocks.showQuickPick.mockResolvedValueOnce("Activer")
		mocks.showWarningMessage.mockResolvedValueOnce("Activer")

		await mocks.commandHandler?.()

		expect(mocks.registerCommand).toHaveBeenCalledWith("cline.bf2b.manageProjectMemory", expect.any(Function))
		expect(globalState.update).toHaveBeenCalledWith("bf2b.projectMemory.enabled:workspace-sha256-v1:test", true)
		expect(mocks.create).not.toHaveBeenCalled()
	})

	it("fails closed when the workspace is not trusted", async () => {
		mocks.resolveIdentity.mockImplementation(() => {
			throw new Error("Workspace is not trusted")
		})

		await mocks.commandHandler?.()

		expect(mocks.showWarningMessage).toHaveBeenCalledWith(expect.stringContaining("mémoire indisponible"))
		expect(mocks.showQuickPick).not.toHaveBeenCalled()
		expect(mocks.list).not.toHaveBeenCalled()
	})

	it("does not expose memory actions while the workspace preference is disabled", async () => {
		mocks.showQuickPick.mockResolvedValueOnce(undefined)

		await mocks.commandHandler?.()

		expect(mocks.showQuickPick).toHaveBeenCalledWith(["Activer"], expect.any(Object))
		expect(mocks.list).not.toHaveBeenCalled()
		expect(mocks.create).not.toHaveBeenCalled()
	})

	it("creates only explicitly user-authored records in an enabled workspace", async () => {
		globalState.get.mockReturnValue(true)
		mocks.showQuickPick
			.mockResolvedValueOnce("Ajouter")
			.mockResolvedValueOnce("architecture")
		mocks.showInputBox
			.mockResolvedValueOnce("Architecture actuelle")
			.mockResolvedValueOnce("Application organisée en modules.")

		await mocks.commandHandler?.()

		expect(mocks.create).toHaveBeenCalledWith("workspace-sha256-v1:test", {
			category: "architecture",
			title: "Architecture actuelle",
			content: "Application organisée en modules.",
			provenance: "user",
		})
	})

	it("closes the store when the command disposable is disposed", () => {
		const disposable = registerProjectMemoryCommands(globalState as any) as any
		disposable.dispose()
		expect(mocks.close).toHaveBeenCalled()
	})
})
