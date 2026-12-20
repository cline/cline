import * as vscode from "vscode"
import {
	SqliteProjectMemoryStore,
	resolveTrustedWorkspaceMemoryIdentity,
	type ProjectMemoryCategory,
	type ProjectMemoryRecord,
} from "@cline/core"
import type { ClineMemento } from "@/shared/storage/ClineStorage"

const COMMAND_ID = "cline.bf2b.manageProjectMemory"
const CATEGORIES: ProjectMemoryCategory[] = [
	"architecture",
	"technical-decision",
	"project-convention",
	"completed-task",
	"known-issue",
]

function enabledKey(workspaceId: string): string {
	return "bf2b.projectMemory.enabled:" + workspaceId
}

/**
 * VS Code-specific command adapter. UI access stays in the host layer;
 * persistent consent is delegated to the shared Cline storage abstraction.
 */
export function registerProjectMemoryCommands(globalState: ClineMemento): vscode.Disposable {
	const store = new SqliteProjectMemoryStore()
	const command = vscode.commands.registerCommand(COMMAND_ID, async () => {
		const folders = vscode.workspace.workspaceFolders ?? []
		if (folders.length === 0) {
			void vscode.window.showWarningMessage("BF2B : ouvrez un dossier avant d’utiliser la mémoire du projet.")
			return
		}

		const folder = folders.length === 1
			? folders[0]
			: await vscode.window.showWorkspaceFolderPick({ placeHolder: "Sélectionnez le workspace concerné." })
		if (!folder) return

		let workspaceId: string
		try {
			workspaceId = resolveTrustedWorkspaceMemoryIdentity(folder.uri.fsPath).workspaceId
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error)
			void vscode.window.showWarningMessage("BF2B : mémoire indisponible — " + message)
			return
		}

		const enabled = globalState.get<boolean>(enabledKey(workspaceId), false)
		const retrievalEnabled = enabled && store.isRetrievalEnabled(workspaceId)
		const actions = enabled
			? [
				"Consulter",
				"Ajouter",
				"Modifier",
				"Supprimer",
				"Exporter",
				retrievalEnabled ? "Retirer l’autorisation de consultation par l’agent" : "Autoriser la consultation par l’agent",
				"Désactiver",
			]
			: ["Activer"]
		const action = await vscode.window.showQuickPick(actions, {
			placeHolder: enabled
				? "Mémoire locale activée pour ce workspace"
				: "Mémoire locale désactivée par défaut",
		})
		if (!action) return

		if (action === "Activer") {
			const confirmation = await vscode.window.showWarningMessage(
				"Activer la mémoire technique locale pour ce workspace ? Seules les informations que vous ajoutez explicitement seront enregistrées. Aucun contenu ne sera synchronisé à distance.",
				{ modal: true },
				"Activer",
			)
			if (confirmation === "Activer") {
				await globalState.update(enabledKey(workspaceId), true)
				void vscode.window.showInformationMessage("BF2B : mémoire locale activée pour ce workspace.")
			}
			return
		}

		if (action === "Désactiver") {
			await globalState.update(enabledKey(workspaceId), false)
			store.setRetrievalEnabled(workspaceId, false)
			void vscode.window.showInformationMessage("BF2B : mémoire désactivée et consultation par l’agent révoquée. Les données existantes sont conservées.")
			return
		}

		if (!enabled) return
		try {
			if (action === "Autoriser la consultation par l’agent") {
				const confirmation = await vscode.window.showWarningMessage(
					"Autoriser explicitement l’agent à consulter les notes locales pertinentes de ce workspace pour enrichir vos demandes ? Les notes resteront des données non fiables, limitées à ce workspace. Aucun contenu ne sera créé automatiquement.",
					{ modal: true },
					"Autoriser",
				)
				if (confirmation === "Autoriser") {
					store.setRetrievalEnabled(workspaceId, true)
					void vscode.window.showInformationMessage("BF2B : consultation par l’agent autorisée pour ce workspace.")
				}
				return
			}
			if (action === "Retirer l’autorisation de consultation par l’agent") {
				store.setRetrievalEnabled(workspaceId, false)
				void vscode.window.showInformationMessage("BF2B : consultation par l’agent désactivée.")
				return
			}
			if (action === "Ajouter") {
				const category = (await vscode.window.showQuickPick(CATEGORIES, { placeHolder: "Catégorie de mémoire" })) as ProjectMemoryCategory | undefined
				if (!category) return
				const title = await vscode.window.showInputBox({
					prompt: "Titre (160 caractères maximum)",
					ignoreFocusOut: true,
					validateInput: (value) => !value.trim() || value.trim().length > 160 ? "Saisissez un titre de 1 à 160 caractères." : undefined,
				})
				if (title === undefined) return
				const content = await vscode.window.showInputBox({
					prompt: "Contenu technique (4 000 caractères maximum)",
					ignoreFocusOut: true,
					validateInput: (value) => !value.trim() || value.trim().length > 4000 ? "Saisissez un contenu de 1 à 4 000 caractères." : undefined,
				})
				if (content === undefined) return
				store.create(workspaceId, { category, title, content, provenance: "user" })
				void vscode.window.showInformationMessage("BF2B : information ajoutée à la mémoire locale.")
				return
			}

			const records = store.list(workspaceId)
			if (action === "Consulter") {
				const selected = await pickRecord(records)
				if (selected) {
					void vscode.window.showInformationMessage(
						selected.title + "\n\n" + selected.content + "\n\nCatégorie : " + selected.category + " | Source : " + selected.provenance,
						{ modal: true },
						"Fermer",
					)
				}
				return
			}

			if (action === "Exporter") {
				const destination = await vscode.window.showSaveDialog({
					saveLabel: "Exporter la mémoire",
					defaultUri: vscode.Uri.file("bf2b-project-memory.json"),
					filters: { JSON: ["json"] },
				})
				if (!destination) return
				const data = store.export(workspaceId)
				await vscode.workspace.fs.writeFile(destination, new TextEncoder().encode(JSON.stringify(data, null, 2) + "\n"))
				void vscode.window.showInformationMessage("BF2B : export JSON enregistré.")
				return
			}

			const selected = await pickRecord(records)
			if (!selected) return
			if (action === "Supprimer") {
				const confirmation = await vscode.window.showWarningMessage(
					"Supprimer définitivement cette information de la mémoire du workspace ?",
					{ modal: true },
					"Supprimer",
				)
				if (confirmation === "Supprimer" && store.delete(workspaceId, selected.id)) {
					void vscode.window.showInformationMessage("BF2B : information supprimée.")
				}
				return
			}

			if (action === "Modifier") {
				const title = await vscode.window.showInputBox({
					prompt: "Modifier le titre",
					value: selected.title,
					ignoreFocusOut: true,
					validateInput: (value) => !value.trim() || value.trim().length > 160 ? "Saisissez un titre de 1 à 160 caractères." : undefined,
				})
				if (title === undefined) return
				const content = await vscode.window.showInputBox({
					prompt: "Modifier le contenu",
					value: selected.content,
					ignoreFocusOut: true,
					validateInput: (value) => !value.trim() || value.trim().length > 4000 ? "Saisissez un contenu de 1 à 4 000 caractères." : undefined,
				})
				if (content === undefined) return
				store.update(workspaceId, selected.id, { title, content })
				void vscode.window.showInformationMessage("BF2B : information mise à jour.")
			}
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error)
			void vscode.window.showErrorMessage("BF2B : opération mémoire impossible — " + message)
		}
	})

	return vscode.Disposable.from(command, { dispose: () => store.close() })
}

async function pickRecord(records: ProjectMemoryRecord[]): Promise<ProjectMemoryRecord | undefined> {
	if (records.length === 0) {
		void vscode.window.showInformationMessage("BF2B : aucune information enregistrée pour ce workspace.")
		return undefined
	}
	const item = await vscode.window.showQuickPick(
		records.map((record) => ({
			label: record.title,
			description: record.category,
			detail: record.updatedAt + " · " + record.provenance,
			record,
		})),
		{ placeHolder: "Sélectionnez une information" },
	)
	return item?.record
}
