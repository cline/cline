import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
	registerCommand: vi.fn(),
	workspaceFolders: [{ uri: { fsPath: "/trusted/project" } }] as Array<{ uri: { fsPath: string } }>,
	showQuickPick: vi.fn(),
	showWarningMessage: vi.fn(),
	showInformationMessage: vi.fn(),
	showErrorMessage: vi.fn(),
	showInputBox: vi.fn(),
	showSaveDialog: vi.fn(),
	showWorkspaceFolderPick: vi.fn(),
	writeFile: vi.fn(),
	resolveIdentity: vi.fn(),
	isRetrievalEnabled: vi.fn(),
	setRetrievalEnabled: vi.fn(),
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
		get workspaceFolders() { return mocks.workspaceFolders },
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
		isRetrievalEnabled = mocks.isRetrievalEnabled
		setRetrievalEnabled = mocks.setRetrievalEnabled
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
		mocks.workspaceFolders = [{ uri: { fsPath: "/trusted/project" } }]
		mocks.resolveIdentity.mockReturnValue({ workspaceId: "workspace-sha256-v1:test" })
		mocks.showQuickPick.mockResolvedValue(undefined)
		mocks.showWarningMessage.mockResolvedValue(undefined)
		mocks.showInformationMessage.mockResolvedValue(undefined)
		mocks.list.mockReturnValue([])
		globalState.get.mockReturnValue(false)
		mocks.isRetrievalEnabled.mockReturnValue(false)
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

	it("requires a separate modal consent before enabling agent retrieval", async () => {
		globalState.get.mockReturnValue(true)
		mocks.isRetrievalEnabled.mockReturnValue(false)
		mocks.showQuickPick.mockResolvedValueOnce("Autoriser la consultation par l’agent")
		mocks.showWarningMessage.mockResolvedValueOnce("Autoriser")
		await mocks.commandHandler?.()
		expect(mocks.showWarningMessage).toHaveBeenCalledWith(expect.stringContaining("Autoriser explicitement l’agent"), { modal: true }, "Autoriser")
		expect(mocks.setRetrievalEnabled).toHaveBeenCalledWith("workspace-sha256-v1:test", true)
	});

	it("does not enable agent retrieval when the consent dialog is cancelled", async () => {
		globalState.get.mockReturnValue(true)
		mocks.isRetrievalEnabled.mockReturnValue(false)
		mocks.showQuickPick.mockResolvedValueOnce("Autoriser la consultation par l’agent")
		mocks.showWarningMessage.mockResolvedValueOnce(undefined)
		await mocks.commandHandler?.()
		expect(mocks.setRetrievalEnabled).not.toHaveBeenCalled()
	});

	it("allows retrieval consent to be revoked independently", async () => {
		globalState.get.mockReturnValue(true)
		mocks.isRetrievalEnabled.mockReturnValue(true)
		mocks.showQuickPick.mockResolvedValueOnce("Retirer l’autorisation de consultation par l’agent")
		await mocks.commandHandler?.()
		expect(mocks.setRetrievalEnabled).toHaveBeenCalledWith("workspace-sha256-v1:test", false)
	});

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
	const record = {
		id: "record-1",
		workspaceId: "workspace-sha256-v1:test",
		category: "architecture",
		title: "Architecture actuelle",
		content: "Application organisée en modules.",
		provenance: "user",
		createdAt: "2026-12-20T10:00:00.000Z",
		updatedAt: "2026-12-20T10:00:00.000Z",
	}

	it("updates a selected record only after both edited fields are provided", async () => {
		globalState.get.mockReturnValue(true)
		mocks.list.mockReturnValue([record])
		mocks.showQuickPick.mockResolvedValueOnce("Modifier").mockResolvedValueOnce({ label: record.title, record })
		mocks.showInputBox.mockResolvedValueOnce("Architecture révisée").mockResolvedValueOnce("Architecture modulaire documentée.")
		await mocks.commandHandler?.()
		expect(mocks.update).toHaveBeenCalledWith("workspace-sha256-v1:test", "record-1", { title: "Architecture révisée", content: "Architecture modulaire documentée." })
	})

	it("does not update a record when the edit dialog is cancelled", async () => {
		globalState.get.mockReturnValue(true)
		mocks.list.mockReturnValue([record])
		mocks.showQuickPick.mockResolvedValueOnce("Modifier").mockResolvedValueOnce({ label: record.title, record })
		mocks.showInputBox.mockResolvedValueOnce(undefined)
		await mocks.commandHandler?.()
		expect(mocks.update).not.toHaveBeenCalled()
	})

	it("deletes a selected record only after explicit modal confirmation", async () => {
		globalState.get.mockReturnValue(true)
		mocks.list.mockReturnValue([record])
		mocks.showQuickPick.mockResolvedValueOnce("Supprimer").mockResolvedValueOnce({ label: record.title, record })
		mocks.showWarningMessage.mockResolvedValueOnce("Supprimer")
		mocks.deleteMemory.mockReturnValue(true)
		await mocks.commandHandler?.()
		expect(mocks.deleteMemory).toHaveBeenCalledWith("workspace-sha256-v1:test", "record-1")
	})

	it("does not delete a record when confirmation is cancelled", async () => {
		globalState.get.mockReturnValue(true)
		mocks.list.mockReturnValue([record])
		mocks.showQuickPick.mockResolvedValueOnce("Supprimer").mockResolvedValueOnce({ label: record.title, record })
		mocks.showWarningMessage.mockResolvedValueOnce(undefined)
		await mocks.commandHandler?.()
		expect(mocks.deleteMemory).not.toHaveBeenCalled()
	})

	it("exports only the selected workspace after the user chooses a destination", async () => {
		globalState.get.mockReturnValue(true)
		const destination = { fsPath: "/exports/project-memory.json" }
		const exportPayload = { schemaVersion: 1, workspaceId: "workspace-sha256-v1:test", exportedAt: "2026-12-20T10:00:00.000Z", records: [record] }
		mocks.showQuickPick.mockResolvedValueOnce("Exporter")
		mocks.showSaveDialog.mockResolvedValueOnce(destination)
		mocks.exportMemory.mockReturnValue(exportPayload)
		await mocks.commandHandler?.()
		expect(mocks.exportMemory).toHaveBeenCalledWith("workspace-sha256-v1:test")
		expect(mocks.writeFile).toHaveBeenCalledWith(destination, expect.any(Uint8Array))
		expect(new TextDecoder().decode(mocks.writeFile.mock.calls[0][1])).toContain('"workspaceId": "workspace-sha256-v1:test"')
	})

	it("does not export or write a file when the save dialog is cancelled", async () => {
		globalState.get.mockReturnValue(true)
		mocks.showQuickPick.mockResolvedValueOnce("Exporter")
		mocks.showSaveDialog.mockResolvedValueOnce(undefined)
		await mocks.commandHandler?.()
		expect(mocks.exportMemory).not.toHaveBeenCalled()
		expect(mocks.writeFile).not.toHaveBeenCalled()
	})

	it("requires explicit workspace selection in a multi-root window and scopes trust to that folder", async () => {
		const selectedFolder = { uri: { fsPath: "/trusted/second-project" } }
		mocks.workspaceFolders = [{ uri: { fsPath: "/trusted/first-project" } }, selectedFolder]
		mocks.showWorkspaceFolderPick.mockResolvedValueOnce(selectedFolder)
		mocks.showQuickPick.mockResolvedValueOnce(undefined)
		mocks.resolveIdentity.mockReturnValueOnce({ workspaceId: "workspace-sha256-v1:second" })

		await mocks.commandHandler?.()

		expect(mocks.showWorkspaceFolderPick).toHaveBeenCalledWith({ placeHolder: "Sélectionnez le workspace concerné." })
		expect(mocks.resolveIdentity).toHaveBeenCalledWith("/trusted/second-project")
		expect(globalState.get).toHaveBeenCalledWith("bf2b.projectMemory.enabled:workspace-sha256-v1:second", false)
	})

	it("does not attempt memory access when no workspace folder is open", async () => {
		mocks.workspaceFolders = []
		await mocks.commandHandler?.()
		expect(mocks.showWarningMessage).toHaveBeenCalledWith(expect.stringContaining("ouvrez un dossier"))
		expect(mocks.resolveIdentity).not.toHaveBeenCalled()
		expect(mocks.list).not.toHaveBeenCalled()
	})

	it("disables memory for the selected workspace without deleting stored records", async () => {
		globalState.get.mockReturnValue(true)
		mocks.showQuickPick.mockResolvedValueOnce("Désactiver")

		await mocks.commandHandler?.()

		expect(globalState.update).toHaveBeenCalledWith("bf2b.projectMemory.enabled:workspace-sha256-v1:test", false)
		expect(mocks.setRetrievalEnabled).toHaveBeenCalledWith("workspace-sha256-v1:test", false)
		expect(mocks.deleteMemory).not.toHaveBeenCalled()
		expect(mocks.close).not.toHaveBeenCalled()
	})

})
