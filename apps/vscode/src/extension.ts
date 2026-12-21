// The module 'vscode' contains the VS Code extensibility API
// Import the module and reference it with the alias vscode in your code below

import assert from "node:assert"
import { disableCurrentDirectoryExecutableSearch } from "@cline/shared"
import * as vscode from "vscode"
import { Logger } from "@/shared/services/Logger"
import { sendAccountButtonClickedEvent } from "./core/controller/ui/subscribeToAccountButtonClicked"
import { sendChatButtonClickedEvent } from "./core/controller/ui/subscribeToChatButtonClicked"
import { sendHistoryButtonClickedEvent } from "./core/controller/ui/subscribeToHistoryButtonClicked"
import { sendMarketplaceButtonClickedEvent } from "./core/controller/ui/subscribeToMarketplaceButtonClicked"
import { sendMcpButtonClickedEvent } from "./core/controller/ui/subscribeToMcpButtonClicked"
import { sendSettingsButtonClickedEvent } from "./core/controller/ui/subscribeToSettingsButtonClicked"
import { sendWorktreesButtonClickedEvent } from "./core/controller/ui/subscribeToWorktreesButtonClicked"
import { WebviewProvider } from "./core/webview"
import { BrowserSession } from "./services/browser/BrowserSession"
import { formatResponsiveInspectionReport, formatVisualInspectionReport, getNavigationFailureDetails } from "./services/browser/ResponsiveInspection"
import { createClineAPI } from "./exports"
import "./utils/path" // necessary to have access to String.prototype.toPosix
import path from "node:path"
import type { ExtensionContext } from "vscode"
import { HostProvider } from "@/hosts/host-provider"
import { vscodeHostBridgeClient } from "@/hosts/vscode/hostbridge/client/host-grpc-client"
import { createStorageContext } from "@/shared/storage/storage-context"
import { readTextFromClipboard, writeTextToClipboard } from "@/utils/env"
import { initialize, tearDown } from "./common"
import { addToCline } from "./core/controller/commands/addToCline"
import { explainWithCline } from "./core/controller/commands/explainWithCline"
import { fixWithCline } from "./core/controller/commands/fixWithCline"
import { improveWithCline } from "./core/controller/commands/improveWithCline"
import { sendAddToInputEvent } from "./core/controller/ui/subscribeToAddToInput"
import { sendShowWebviewEvent } from "./core/controller/ui/subscribeToShowWebview"
import { HookDiscoveryCache } from "./core/hooks/HookDiscoveryCache"
import { migrateOpenAiCompatibleBaseUrlToV1 } from "./core/storage/openai-base-url-migration"
import {
	cleanupMcpMarketplaceCatalogFromGlobalState,
	cleanupOldApiKey,
	migrateCustomInstructionsToGlobalRules,
	migrateTaskHistoryToFile,
	migrateWelcomeViewCompleted,
	migrateWorkspaceToGlobalStorage,
} from "./core/storage/state-migrations"
import { analyzeProject, analyzeProjectArchitecture, analyzeProjectTests, createDevelopmentPlan, createTddScenarioPlan, diagnoseProjectCode, formatCodeDiagnosticReport, formatDevelopmentPlan, formatIntelligentDiagnosticReport, formatProjectAnalysisReport, formatProjectArchitectureReport, formatTddScenarioPlan, formatTestIntelligenceReport, formatProjectCoverageReport, analyzeProjectCoverage, prioritizeCodeDiagnostic, workspaceResolver } from "./core/workspace"
import { findMatchingNotebookCell, getContextForCommand, showWebview } from "./hosts/vscode/commandUtils"
import { registerProjectMemoryCommands } from "./hosts/vscode/ProjectMemoryCommands"
import { abortCommitGeneration, generateCommitMsg } from "./hosts/vscode/commit-message-generator"
import { registerClineOutputChannel } from "./hosts/vscode/hostbridge/env/debugLog"
import {
	disposeVscodeCommentReviewController,
	getVscodeCommentReviewController,
} from "./hosts/vscode/review/VscodeCommentReviewController"
import { DIFF_VIEW_URI_SCHEME, diffContentProvider } from "./hosts/vscode/VscodeDiffContentProvider"
import { EDIT_PREVIEW_URI_SCHEME, editPreviewContentProvider, VscodeEditPreview } from "./hosts/vscode/VscodeEditPreview"
import { VscodeWebviewProvider } from "./hosts/vscode/VscodeWebviewProvider"
import { exportVSCodeStorageToSharedFiles } from "./hosts/vscode/vscode-to-file-migration"
import { ExtensionRegistryInfo } from "./registry"
import { AuthService, LogoutReason } from "./sdk/auth-service"
import { telemetryService } from "./services/telemetry"
import type { RolloutBundleActivation } from "./services/telemetry/rollout-metadata"
import { LG_TASK_URI_PATH, SharedUriHandler, TASK_URI_PATH } from "./services/uri/SharedUriHandler"
import { ShowMessageType } from "./shared/proto/host/window"
import { fileExistsAtPath } from "./utils/fs"

export async function reportRolloutActivation(input: RolloutBundleActivation): Promise<void> {
	await telemetryService.captureRolloutBundleActivated(input)
}

// This method is called when the VS Code extension is activated.
// NOTE: This is VS Code specific - services that should be registered
// for all-platform should be registered in common.ts.
export async function activate(context: vscode.ExtensionContext) {
	const activationStartTime = performance.now()

	// Before anything spawns with the workspace as cwd (rg, git, hooks, MCP).
	disableCurrentDirectoryExecutableSearch()

	// 1. Set up HostProvider for VSCode
	// IMPORTANT: This must be done before any service can be registered
	setupHostProvider(context)

	// 2. Clean up legacy data patterns within VSCode's native storage.
	// Moves workspace→global keys, task history→file, custom instructions→rules, etc.
	// Must run BEFORE the file export so we copy clean state.
	await cleanupLegacyVSCodeStorage(context)

	// 3. One-time export of VSCode's native storage to shared file-backed stores.
	// After this, all platforms (VSCode, CLI, JetBrains) read from ~/.cline/data/.
	const workspacePath = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath
	const storageContext = createStorageContext({ workspacePath })
	await exportVSCodeStorageToSharedFiles(context, storageContext)
	migrateOpenAiCompatibleBaseUrlToV1(storageContext)

	// 4. Register services and perform common initialization
	// IMPORTANT: Must be done after host provider is setup and migrations are complete
	const webview = (await initialize(storageContext)) as VscodeWebviewProvider

	// 5. Register services and commands specific to VS Code
	// Initialize hook discovery cache for performance optimization
	HookDiscoveryCache.getInstance().initialize(
		// biome-ignore lint/suspicious/noExplicitAny: Adapt VSCode ExtensionContext to generic interface
		context as any,
		(dir: string) => {
			try {
				const pattern = new vscode.RelativePattern(dir, "*")
				const watcher = vscode.workspace.createFileSystemWatcher(pattern)
				// Ensure watcher is disposed when extension is deactivated
				context.subscriptions.push(watcher)
				// Adapt VSCode FileSystemWatcher to generic interface
				return {
					onDidCreate: (listener: () => void) => watcher.onDidCreate(listener),
					onDidChange: (listener: () => void) => watcher.onDidChange(listener),
					onDidDelete: (listener: () => void) => watcher.onDidDelete(listener),
					dispose: () => watcher.dispose(),
				}
			} catch {
				return null
			}
		},
		(callback: () => void) => {
			// Adapt VSCode Disposable to generic interface
			const disposable = vscode.workspace.onDidChangeWorkspaceFolders(callback)
			context.subscriptions.push(disposable)
			return disposable
		},
	)

	// A folder added to the window may not be trusted yet, so show the trust view for it.
	context.subscriptions.push(vscode.workspace.onDidChangeWorkspaceFolders(() => webview.controller.postStateToWebview()))

	context.subscriptions.push(
		vscode.window.registerWebviewViewProvider(VscodeWebviewProvider.SIDEBAR_ID, webview, {
			webviewOptions: { retainContextWhenHidden: true },
		}),
	)

	// NOTE: Commands must be added to the internal registry before registering them with VSCode
	const { commands } = ExtensionRegistryInfo

	const bf2bProjectIntelligenceOutput = vscode.window.createOutputChannel("BF2B Project Intelligence")
	context.subscriptions.push(registerProjectMemoryCommands(storageContext.globalState))
	context.subscriptions.push(bf2bProjectIntelligenceOutput)
	context.subscriptions.push(
		vscode.commands.registerCommand(commands.Bf2bAnalyzeProject, async () => {
			const workspaceFolder = vscode.workspace.workspaceFolders?.[0]
			if (!workspaceFolder) {
				void vscode.window.showWarningMessage("BF2B Project Intelligence : ouvrez un dossier avant de lancer l’analyse.")
				return
			}

			try {
				const report = await vscode.window.withProgress(
					{ location: vscode.ProgressLocation.Notification, title: "BF2B : analyse du projet en lecture seule…", cancellable: false },
					async () => {
						const [projectReport, architectureReport, diagnosticReport, testReport] = await Promise.all([
							analyzeProject(workspaceFolder.uri.fsPath),
							analyzeProjectArchitecture(workspaceFolder.uri.fsPath),
							diagnoseProjectCode(workspaceFolder.uri.fsPath),
							analyzeProjectTests(workspaceFolder.uri.fsPath),
						])
						return { projectReport, architectureReport, diagnosticReport, testReport, prioritizedDiagnosticReport: prioritizeCodeDiagnostic(diagnosticReport) }
					},
				)
				bf2bProjectIntelligenceOutput.clear()
				bf2bProjectIntelligenceOutput.appendLine(formatProjectAnalysisReport(report.projectReport))
				bf2bProjectIntelligenceOutput.appendLine("")
				bf2bProjectIntelligenceOutput.appendLine(formatProjectArchitectureReport(report.architectureReport))
				bf2bProjectIntelligenceOutput.appendLine("")
				bf2bProjectIntelligenceOutput.appendLine(formatCodeDiagnosticReport(report.diagnosticReport))
				bf2bProjectIntelligenceOutput.appendLine("")
				bf2bProjectIntelligenceOutput.appendLine(formatIntelligentDiagnosticReport(report.prioritizedDiagnosticReport))
				bf2bProjectIntelligenceOutput.appendLine("")
				bf2bProjectIntelligenceOutput.appendLine(formatTestIntelligenceReport(report.testReport))
				bf2bProjectIntelligenceOutput.show(true)
				void vscode.window.showInformationMessage(`BF2B : analyse terminée — ${report.projectReport.filesScanned} fichiers, ${report.projectReport.languages.length} langages, ${report.architectureReport.localImports} relations internes, ${report.diagnosticReport.findings.length} constats et ${report.testReport.testFileCount} fichiers de test détectés.`)
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error)
				void vscode.window.showErrorMessage(`BF2B : échec de l’analyse du projet — ${message}`)
			}
		}),
	)

	context.subscriptions.push(
		vscode.commands.registerCommand(commands.Bf2bPlanDevelopment, async () => {
			const workspaceFolder = vscode.workspace.workspaceFolders?.[0]
			if (!workspaceFolder) {
				void vscode.window.showWarningMessage("BF2B Project Intelligence : ouvrez un dossier avant de préparer un plan.")
				return
			}

			const request = await vscode.window.showInputBox({
				prompt: "Décrivez la fonctionnalité ou l'amélioration à planifier.",
				placeHolder: "Ex. : Ajouter une authentification sécurisée avec gestion des rôles",
				ignoreFocusOut: true,
				validateInput: (value) => value.trim().length === 0 ? "La demande ne peut pas être vide." : undefined,
			})
			if (request === undefined) {
				return
			}

			try {
				const plan = await vscode.window.withProgress(
					{ location: vscode.ProgressLocation.Notification, title: "BF2B : préparation du plan de développement en lecture seule…", cancellable: false },
					async () => {
						const [projectReport, architectureReport, diagnosticReport] = await Promise.all([
							analyzeProject(workspaceFolder.uri.fsPath),
							analyzeProjectArchitecture(workspaceFolder.uri.fsPath),
							diagnoseProjectCode(workspaceFolder.uri.fsPath),
						])
						return createDevelopmentPlan({
							request,
							project: projectReport,
							architecture: architectureReport,
							diagnostics: prioritizeCodeDiagnostic(diagnosticReport),
						})
					},
				)

				bf2bProjectIntelligenceOutput.clear()
				bf2bProjectIntelligenceOutput.appendLine(formatDevelopmentPlan(plan))
				bf2bProjectIntelligenceOutput.show(true)
				void vscode.window.showInformationMessage("BF2B : plan de développement préparé. Aucune modification du projet n'a été effectuée.")
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error)
				void vscode.window.showErrorMessage(`BF2B : impossible de préparer le plan — ${message}`)
			}
		}),
	)


	context.subscriptions.push(
		vscode.commands.registerCommand(commands.Bf2bPlanTddScenarios, async () => {
			const workspaceFolder = vscode.workspace.workspaceFolders?.[0]
			if (!workspaceFolder) {
				void vscode.window.showWarningMessage("BF2B Project Intelligence : ouvrez un dossier avant de préparer des scénarios TDD.")
				return
			}

			const request = await vscode.window.showInputBox({
				prompt: "Décrivez la fonctionnalité à couvrir par des scénarios de test.",
				placeHolder: "Ex. : Sécuriser la connexion et vérifier les permissions par rôle",
				ignoreFocusOut: true,
				validateInput: (value) => value.trim().length === 0 ? "La demande ne peut pas être vide." : undefined,
			})
			if (request === undefined) {
				return
			}

			try {
				const plan = await vscode.window.withProgress(
					{ location: vscode.ProgressLocation.Notification, title: "BF2B : préparation des scénarios TDD en lecture seule…", cancellable: false },
					async () => {
						const testReport = await analyzeProjectTests(workspaceFolder.uri.fsPath)
						return createTddScenarioPlan({
							request,
							projectName: testReport.projectName,
							testFrameworks: testReport.testFrameworks,
							unmatchedSourceFiles: testReport.unmatchedSourceFiles,
						})
					},
				)

				bf2bProjectIntelligenceOutput.clear()
				bf2bProjectIntelligenceOutput.appendLine(formatTddScenarioPlan(plan))
				bf2bProjectIntelligenceOutput.show(true)
				void vscode.window.showInformationMessage(`BF2B : ${plan.scenarios.length} scénarios TDD proposés. Aucun test exécuté et aucun fichier modifié.`)
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error)
				void vscode.window.showErrorMessage(`BF2B : impossible de préparer les scénarios TDD — ${message}`)
			}
		}),
	)

	context.subscriptions.push(
		vscode.commands.registerCommand(commands.Bf2bAnalyzeTestCoverage, async () => {
			const workspaceFolder = vscode.workspace.workspaceFolders?.[0]
			if (!workspaceFolder) {
				void vscode.window.showWarningMessage("BF2B Project Intelligence : ouvrez un dossier avant d’analyser la couverture des tests.")
				return
			}

			try {
				const report = await vscode.window.withProgress(
					{ location: vscode.ProgressLocation.Notification, title: "BF2B : analyse de la couverture existante en lecture seule…", cancellable: false },
					async () => analyzeProjectCoverage(workspaceFolder.uri.fsPath),
				)
				bf2bProjectIntelligenceOutput.clear()
				bf2bProjectIntelligenceOutput.appendLine(formatProjectCoverageReport(report))
				bf2bProjectIntelligenceOutput.show(true)
				if (report.format === "none") {
					void vscode.window.showInformationMessage("BF2B : aucun rapport de couverture compatible détecté. Aucun test n’a été exécuté.")
				} else {
					void vscode.window.showInformationMessage(`BF2B : couverture analysée — lignes ${report.lines.percentage ?? "N/D"} %, ${report.files.length} fichiers. Aucun test exécuté.`)
				}
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error)
				void vscode.window.showErrorMessage(`BF2B : échec de l’analyse de couverture — ${message}`)
			}
		}),
	)

	context.subscriptions.push(
		vscode.commands.registerCommand(commands.Bf2bRunRepairValidation, async () => {
			try {
				const controller = WebviewProvider.getInstance().controller
				const requiredCheckIds = controller.getActiveControlledRepairRequiredCheckIds()
				if (requiredCheckIds.length === 0) {
					void vscode.window.showInformationMessage("BF2B : aucune réparation contrôlée active avec des validations requises.")
					return
				}
				const checkId = await vscode.window.showQuickPick(requiredCheckIds, {
					placeHolder: "Sélectionnez le contrôle requis à exécuter",
					ignoreFocusOut: true,
				})
				if (!checkId) return
				const command = await vscode.window.showInputBox({
					prompt: `Saisissez la commande exacte pour le contrôle « ${checkId} ».` ,
					placeHolder: "Ex. : bun test",
					ignoreFocusOut: true,
					validateInput: (value) => !value.trim() ? "La commande ne peut pas être vide." : value.trim().length > 1000 ? "La commande dépasse 1 000 caractères." : undefined,
				})
				if (command === undefined) return
				const check = await controller.runActiveControlledRepairValidation(checkId, command)
				bf2bProjectIntelligenceOutput.appendLine(`Validation ${check.id}: ${check.status}${check.exitCode === undefined ? "" : ` (exit ${check.exitCode})`}`)
				if (check.detail) bf2bProjectIntelligenceOutput.appendLine(check.detail)
				bf2bProjectIntelligenceOutput.show(true)
				if (check.status === "passed") {
					void vscode.window.showInformationMessage(`BF2B : validation « ${check.id} » réussie.`)
				} else {
					void vscode.window.showWarningMessage(`BF2B : validation « ${check.id} » enregistrée avec le statut ${check.status}.`)
				}
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error)
				void vscode.window.showErrorMessage(`BF2B : impossible d’exécuter la validation — ${message}`)
			}
		}),
	)


	context.subscriptions.push(
		vscode.commands.registerCommand(commands.Bf2bInspectVisual, async () => {
			const urlInput = await vscode.window.showInputBox({
				prompt: "URL HTTP(S) à capturer dans un navigateur dédié.",
				placeHolder: "http://localhost:3000",
				ignoreFocusOut: true,
				validateInput: (value) => {
					try {
						const url = new URL(value.trim())
						return url.protocol === "http:" || url.protocol === "https:" ? undefined : "Seules les URL HTTP et HTTPS sont acceptées."
					} catch { return "Saisissez une URL HTTP ou HTTPS valide." }
				},
			})
			if (urlInput === undefined) return
			const referenceSource = await vscode.window.showInputBox({
				prompt: "Référence facultative (URL Figma ou chemin). Elle sera enregistrée sans téléchargement.",
				placeHolder: "https://www.figma.com/file/…",
				ignoreFocusOut: true,
			})
			if (referenceSource === undefined) return
			const references = referenceSource.trim() ? [{ label: "Design reference", source: referenceSource.trim() }] : []
			const url = new URL(urlInput.trim())
			const session = new BrowserSession(WebviewProvider.getInstance().controller.stateManager)
			const outputDirectory = path.join(context.globalStorageUri.fsPath, "visual-inspections", new Date().toISOString().replace(/[:.]/g, "-"))
			try {
				await vscode.window.withProgress(
					{ location: vscode.ProgressLocation.Notification, title: "BF2B : capture des preuves visuelles…", cancellable: false },
					async () => {
						await session.launchBrowser()
						const navigation = await session.navigateToUrl(url.toString())
						const navigationFailure = getNavigationFailureDetails(navigation)
						if (navigationFailure) throw new Error("Navigation failed; visual captures were not started. " + navigationFailure)
						const report = await session.captureVisualInspection([
							{ name: "mobile", width: 375, height: 812 },
							{ name: "mobile-large", width: 430, height: 932 },
							{ name: "tablet", width: 768, height: 1024 },
							{ name: "desktop", width: 1366, height: 768 },
							{ name: "desktop-wide", width: 1920, height: 1080 },
						], outputDirectory, references)
						bf2bProjectIntelligenceOutput.clear()
						bf2bProjectIntelligenceOutput.appendLine("URL capturée : " + url.toString())
						bf2bProjectIntelligenceOutput.appendLine(formatVisualInspectionReport(report))
						bf2bProjectIntelligenceOutput.show(true)
						if (report.failedCaptureCount > 0) {
							void vscode.window.showWarningMessage("BF2B : " + report.successfulCaptureCount + " capture(s) réussie(s), " + report.failedCaptureCount + " échec(s). Consultez le rapport.")
						} else {
							void vscode.window.showInformationMessage("BF2B : " + report.successfulCaptureCount + " capture(s) visuelle(s) enregistrée(s) dans " + outputDirectory + ".")
						}
					},
				)
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error)
				void vscode.window.showErrorMessage("BF2B : capture visuelle impossible — " + message)
			} finally {
				await session.closeBrowser().catch((error) => Logger.warn("BF2B visual browser cleanup failed:", error))
			}
		}),
	)
	context.subscriptions.push(
		vscode.commands.registerCommand(commands.Bf2bInspectResponsive, async () => {
			const urlInput = await vscode.window.showInputBox({
				prompt: "URL HTTP(S) à inspecter dans un navigateur dédié.",
				placeHolder: "http://localhost:3000",
				ignoreFocusOut: true,
				validateInput: (value) => {
					try {
						const url = new URL(value.trim())
						return url.protocol === "http:" || url.protocol === "https:" ? undefined : "Seules les URL HTTP et HTTPS sont acceptées."
					} catch {
						return "Saisissez une URL HTTP ou HTTPS valide."
					}
				},
			})
			if (urlInput === undefined) return
			const url = new URL(urlInput.trim())
			const session = new BrowserSession(WebviewProvider.getInstance().controller.stateManager)
			try {
				await vscode.window.withProgress(
					{ location: vscode.ProgressLocation.Notification, title: "BF2B : inspection responsive du navigateur…", cancellable: false },
					async () => {
						await session.launchBrowser()
						const navigation = await session.navigateToUrl(url.toString())
						const navigationFailure = getNavigationFailureDetails(navigation)
						if (navigationFailure) {
							throw new Error("Navigation failed; responsive measurements were not started. " + navigationFailure)
						}
						const report = await session.inspectResponsivePage([
							{ name: "mobile", width: 375, height: 812 },
							{ name: "mobile-large", width: 430, height: 932 },
							{ name: "tablet", width: 768, height: 1024 },
							{ name: "desktop", width: 1366, height: 768 },
						{ name: "desktop-wide", width: 1920, height: 1080 },
						])
						bf2bProjectIntelligenceOutput.clear()
						bf2bProjectIntelligenceOutput.appendLine(`URL inspectée : ${url.toString()}`)
						bf2bProjectIntelligenceOutput.appendLine(formatResponsiveInspectionReport(report))
						bf2bProjectIntelligenceOutput.show(true)
						if (report.overflowingViewportCount > 0) {
							void vscode.window.showWarningMessage(`BF2B : débordement horizontal détecté sur ${report.overflowingViewportCount} résolution(s).`)
						} else {
							void vscode.window.showInformationMessage("BF2B : aucun débordement horizontal détecté sur les résolutions testées.")
						}
					},
				)
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error)
				void vscode.window.showErrorMessage(`BF2B : inspection responsive impossible — ${message}`)
			} finally {
				await session.closeBrowser().catch((error) => Logger.warn("BF2B responsive browser cleanup failed:", error))
			}
		}),
	)

	context.subscriptions.push(
		vscode.commands.registerCommand(commands.Bf2bGenerateRepairReport, async () => {
			try {
				const result = WebviewProvider.getInstance().controller.finishActiveControlledRepairAttemptReport()
				bf2bProjectIntelligenceOutput.clear()
				bf2bProjectIntelligenceOutput.appendLine(result.report)
				bf2bProjectIntelligenceOutput.show(true)
				if (result.loop.status === "succeeded") {
					void vscode.window.showInformationMessage("BF2B : rapport généré — toutes les validations requises sont réussies.")
				} else {
					void vscode.window.showWarningMessage(`BF2B : rapport généré avec le statut ${result.loop.status}. Consultez le canal de sortie.`)
				}
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error)
				void vscode.window.showErrorMessage(`BF2B : rapport non généré — ${message}`)
			}
		}),
	)

	context.subscriptions.push(
		vscode.commands.registerCommand(commands.PlusButton, async () => {
			const sidebarInstance = WebviewProvider.getInstance()
			telemetryService.captureNewTaskClicked("activity_bar_plus", !!sidebarInstance.controller.task)
			await sidebarInstance.controller.clearTask()
			await sidebarInstance.controller.postStateToWebview()
			await sendChatButtonClickedEvent()
		}),
	)
	context.subscriptions.push(vscode.commands.registerCommand(commands.McpButton, () => sendMcpButtonClickedEvent()))
	context.subscriptions.push(
		vscode.commands.registerCommand(commands.MarketplaceButton, () => sendMarketplaceButtonClickedEvent()),
	)
	context.subscriptions.push(vscode.commands.registerCommand(commands.SettingsButton, () => sendSettingsButtonClickedEvent()))
	context.subscriptions.push(vscode.commands.registerCommand(commands.HistoryButton, () => sendHistoryButtonClickedEvent()))
	context.subscriptions.push(vscode.commands.registerCommand(commands.AccountButton, () => sendAccountButtonClickedEvent()))
	context.subscriptions.push(vscode.commands.registerCommand(commands.WorktreesButton, () => sendWorktreesButtonClickedEvent()))

	context.subscriptions.push(vscode.workspace.registerTextDocumentContentProvider(DIFF_VIEW_URI_SCHEME, diffContentProvider))

	// Edit previews use a separate, mutable provider (content set programmatically and
	// re-rendered via onDidChange) so the diff's right side can play the simulated
	// streaming animation. See VscodeEditPreview.
	context.subscriptions.push(
		vscode.workspace.registerTextDocumentContentProvider(EDIT_PREVIEW_URI_SCHEME, editPreviewContentProvider),
	)

	const handleUri = async (uri: vscode.Uri) => {
		const url = decodeURIComponent(uri.toString())
		const uriPath = getUriPath(url)
		const isTaskUri = uriPath === TASK_URI_PATH || uriPath === LG_TASK_URI_PATH

		if (isTaskUri) {
			await openClineSidebarForTaskUri()
		}

		let success = await SharedUriHandler.handleUri(url)

		// Task deeplinks can race with first-time sidebar initialization.
		if (!success && isTaskUri) {
			await openClineSidebarForTaskUri()
			success = await SharedUriHandler.handleUri(url)
		}

		if (!success) {
			Logger.warn("Extension URI handler: Failed to process URI:", uri.toString())
		}
	}
	context.subscriptions.push(vscode.window.registerUriHandler({ handleUri }))

	// Debug-harness affordance: VSCode only delivers real vscode:// URIs to the
	// registered handler above, which the harness can't synthesize. When running
	// under browser-capture (debug harness) mode, expose the same handler on
	// globalThis so the harness can deliver simulated OAuth callbacks via
	// `ext.evaluate`. Gated on CLINE_CAPTURE_BROWSER so it never ships in prod.
	if (process.env.CLINE_CAPTURE_BROWSER === "1" || process.env.CLINE_CAPTURE_BROWSER === "true") {
		;(globalThis as Record<string, unknown>).__clineHandleUri = (url: string) => SharedUriHandler.handleUri(url)
	}

	// Register size testing commands in development mode
	if (IS_DEV) {
		vscode.commands.executeCommand("setContext", "cline.isDevMode", IS_DEV)
		// Use dynamic import to avoid loading the module in production
		import("./dev/commands/tasks")
			.then((module) => {
				const devTaskCommands = module.registerTaskCommands(webview.controller)
				context.subscriptions.push(...devTaskCommands)
				Logger.log("[Cline Dev] Dev mode activated & dev commands registered")
			})
			.catch((error) => {
				Logger.log(`[Cline Dev] Failed to register dev commands: ${error}`)
			})
	}

	context.subscriptions.push(
		vscode.commands.registerCommand(commands.TerminalOutput, async () => {
			const terminal = vscode.window.activeTerminal
			if (!terminal) {
				return
			}

			// Save current clipboard content
			const tempCopyBuffer = await readTextFromClipboard()

			try {
				// Copy the *existing* terminal selection (without selecting all)
				await vscode.commands.executeCommand("workbench.action.terminal.copySelection")

				// Get copied content
				const terminalContents = (await readTextFromClipboard()).trim()

				// Restore original clipboard content
				await writeTextToClipboard(tempCopyBuffer)

				if (!terminalContents) {
					// No terminal content was copied (either nothing selected or some error)
					return
				}
				// Ensure the sidebar view is visible but preserve editor focus
				await showWebview(true)

				await sendAddToInputEvent(`Terminal output:\n\`\`\`\n${terminalContents}\n\`\`\``)

				Logger.log("addSelectedTerminalOutputToChat", terminalContents, terminal.name)
			} catch (error) {
				// Ensure clipboard is restored even if an error occurs
				await writeTextToClipboard(tempCopyBuffer)
				Logger.error("Error getting terminal contents:", error)
				HostProvider.window.showMessage({
					type: ShowMessageType.ERROR,
					message: "Failed to get terminal contents",
				})
			}
		}),
	)

	// Register code action provider
	context.subscriptions.push(
		vscode.languages.registerCodeActionsProvider(
			"*",
			new (class implements vscode.CodeActionProvider {
				public static readonly providedCodeActionKinds = [vscode.CodeActionKind.QuickFix, vscode.CodeActionKind.Refactor]

				provideCodeActions(
					_document: vscode.TextDocument,
					_range: vscode.Range,
					context: vscode.CodeActionContext,
				): vscode.CodeAction[] {
					// NOTE: These commands must NOT carry `arguments`. Commands with arguments are
					// routed through VS Code's CommandsConverter cache, whose entries are disposed
					// when the code action list is disposed - executing the action then fails with
					// "Actual command not found, wanted to execute ...". The handlers recover the
					// range (selection, expanded around the cursor when empty) and intersecting
					// diagnostics themselves via getContextForCommand.
					const actions: vscode.CodeAction[] = []

					// Add to Cline (Always available)
					const addAction = new vscode.CodeAction("Add to Cline", vscode.CodeActionKind.QuickFix)
					addAction.command = {
						command: commands.AddToChat,
						title: "Add to Cline",
					}
					actions.push(addAction)

					// Explain with Cline (Always available)
					const explainAction = new vscode.CodeAction("Explain with Cline", vscode.CodeActionKind.RefactorExtract) // Using a refactor kind
					explainAction.command = {
						command: commands.ExplainCode,
						title: "Explain with Cline",
					}
					actions.push(explainAction)

					// Improve with Cline (Always available)
					const improveAction = new vscode.CodeAction("Improve with Cline", vscode.CodeActionKind.RefactorRewrite) // Using a refactor kind
					improveAction.command = {
						command: commands.ImproveCode,
						title: "Improve with Cline",
					}
					actions.push(improveAction)

					// Fix with Cline (Only if diagnostics exist)
					if (context.diagnostics.length > 0) {
						const fixAction = new vscode.CodeAction("Fix with Cline", vscode.CodeActionKind.QuickFix)
						fixAction.isPreferred = true
						fixAction.command = {
							command: commands.FixWithCline,
							title: "Fix with Cline",
						}
						actions.push(fixAction)
					}
					return actions
				}
			})(),
			{
				providedCodeActionKinds: [
					vscode.CodeActionKind.QuickFix,
					vscode.CodeActionKind.RefactorExtract,
					vscode.CodeActionKind.RefactorRewrite,
				],
			},
		),
	)

	// Register the command handlers
	context.subscriptions.push(
		vscode.commands.registerCommand(commands.AddToChat, async (range?: vscode.Range, diagnostics?: vscode.Diagnostic[]) => {
			const context = await getContextForCommand(range, diagnostics)
			if (!context) {
				return
			}
			await addToCline(context.controller, context.commandContext)
		}),
	)
	context.subscriptions.push(
		vscode.commands.registerCommand(commands.FixWithCline, async (range: vscode.Range, diagnostics: vscode.Diagnostic[]) => {
			const context = await getContextForCommand(range, diagnostics)
			if (!context) {
				return
			}
			await fixWithCline(context.controller, context.commandContext)
		}),
	)
	context.subscriptions.push(
		vscode.commands.registerCommand(commands.ExplainCode, async (range: vscode.Range) => {
			const context = await getContextForCommand(range)
			if (!context) {
				return
			}
			await explainWithCline(context.controller, context.commandContext)
		}),
	)
	context.subscriptions.push(
		vscode.commands.registerCommand(commands.ImproveCode, async (range: vscode.Range) => {
			const context = await getContextForCommand(range)
			if (!context) {
				return
			}
			await improveWithCline(context.controller, context.commandContext)
		}),
	)

	context.subscriptions.push(
		vscode.commands.registerCommand(commands.FocusChatInput, async (preserveEditorFocus = false) => {
			const webview = WebviewProvider.getInstance() as VscodeWebviewProvider

			// Show the webview
			const webviewView = webview.getWebview()
			if (webviewView) {
				if (preserveEditorFocus) {
					// Only make webview visible without forcing focus
					webviewView.show(false)
				} else {
					// Show and force focus (default behavior for explicit focus actions)
					webviewView.show(true)
				}
			}

			// Send show webview event with preserveEditorFocus flag
			sendShowWebviewEvent(preserveEditorFocus)
			telemetryService.captureButtonClick("command_focusChatInput", webview.controller?.task?.ulid)
		}),
	)

	// Register Jupyter Notebook command handlers
	const NOTEBOOK_EDIT_INSTRUCTIONS = `Special considerations for using replace_in_file on *.ipynb files:
* Jupyter notebook files are JSON format with specific structure for source code cells
* Source code in cells is stored as JSON string arrays ending with explicit \\n characters and commas
* Always match the exact JSON format including quotes, commas, and escaped newlines.`

	// Helper to get notebook context for Jupyter commands
	async function getNotebookCommandContext(range?: vscode.Range, diagnostics?: vscode.Diagnostic[]) {
		const activeNotebook = vscode.window.activeNotebookEditor
		if (!activeNotebook) {
			HostProvider.window.showMessage({
				type: ShowMessageType.ERROR,
				message: "No active Jupyter notebook found. Please open a .ipynb file first.",
			})
			return null
		}

		const ctx = await getContextForCommand(range, diagnostics)
		if (!ctx) {
			return null
		}

		const filePath = ctx.commandContext.filePath || ""
		let cellJson: string | null = null
		if (activeNotebook.notebook.cellCount > 0) {
			const cellIndex = activeNotebook.notebook.cellAt(activeNotebook.selection.start).index
			cellJson = await findMatchingNotebookCell(filePath, cellIndex)
		}

		return { ...ctx, cellJson }
	}

	context.subscriptions.push(
		vscode.commands.registerCommand(
			commands.JupyterGenerateCell,
			async (range?: vscode.Range, diagnostics?: vscode.Diagnostic[]) => {
				const userPrompt = await showJupyterPromptInput(
					"Generate Notebook Cell",
					"Enter your prompt for generating notebook cell (press Enter to confirm & Esc to cancel)",
				)
				if (!userPrompt) return

				const ctx = await getNotebookCommandContext(range, diagnostics)
				if (!ctx) return

				const notebookContext = `User prompt: ${userPrompt}
Insert a new Jupyter notebook cell above or below the current cell based on user prompt.
${NOTEBOOK_EDIT_INSTRUCTIONS}

Current Notebook Cell Context (JSON, sanitized of image data):
\`\`\`json
${ctx.cellJson || "{}"}
\`\`\``

				await addToCline(ctx.controller, ctx.commandContext, notebookContext)
			},
		),
	)

	context.subscriptions.push(
		vscode.commands.registerCommand(
			commands.JupyterExplainCell,
			async (range?: vscode.Range, diagnostics?: vscode.Diagnostic[]) => {
				const ctx = await getNotebookCommandContext(range, diagnostics)
				if (!ctx) return

				const notebookContext = ctx.cellJson
					? `\n\nCurrent Notebook Cell Context (JSON, sanitized of image data):\n\`\`\`json\n${ctx.cellJson}\n\`\`\``
					: undefined

				await explainWithCline(ctx.controller, ctx.commandContext, notebookContext)
			},
		),
	)

	context.subscriptions.push(
		vscode.commands.registerCommand(
			commands.JupyterImproveCell,
			async (range?: vscode.Range, diagnostics?: vscode.Diagnostic[]) => {
				const userPrompt = await showJupyterPromptInput(
					"Improve Notebook Cell",
					"Enter your prompt for improving the current notebook cell (press Enter to confirm & Esc to cancel)",
				)
				if (!userPrompt) return

				const ctx = await getNotebookCommandContext(range, diagnostics)
				if (!ctx) return

				const notebookContext = `User prompt: ${userPrompt}
${NOTEBOOK_EDIT_INSTRUCTIONS}

Current Notebook Cell Context (JSON, sanitized of image data):
\`\`\`json
${ctx.cellJson || "{}"}
\`\`\``

				await improveWithCline(ctx.controller, ctx.commandContext, notebookContext)
			},
		),
	)

	// Register the openWalkthrough command handler
	context.subscriptions.push(
		vscode.commands.registerCommand(commands.Walkthrough, async () => {
			await vscode.commands.executeCommand("workbench.action.openWalkthrough", `${context.extension.id}#ClineWalkthrough`)
			telemetryService.captureButtonClick("command_openWalkthrough")
		}),
	)

	// Register the generateGitCommitMessage command handler
	context.subscriptions.push(
		vscode.commands.registerCommand(commands.GenerateCommit, async (scm) => {
			generateCommitMsg(webview.controller, scm)
		}),
		vscode.commands.registerCommand(commands.AbortCommit, () => {
			abortCommitGeneration()
		}),
	)

	// Listen for secrets changes (cross-window login/logout sync).
	// NOTE: Credentials now live in providers.json (single source of truth).
	// This listener catches legacy secrets.json writes from older windows and
	// triggers a re-read from providers.json via restoreRefreshTokenAndRetrieveAuthInfo().
	const unsubSecrets = storageContext.secrets.onDidChange((event) => {
		if (event.key === "cline:clineAccountId") {
			const secretValue = storageContext.secrets.get<string>(event.key)
			const activeWebview = WebviewProvider.getVisibleInstance()
			const controller = activeWebview?.controller

			const authService = AuthService.getInstance(controller)
			if (secretValue) {
				// Secret was added or updated - restore auth info (login from another window)
				authService?.restoreRefreshTokenAndRetrieveAuthInfo()
			} else {
				// Secret was removed - handle logout for all windows
				authService?.handleDeauth(LogoutReason.CROSS_WINDOW_SYNC)
			}
		}
	})
	context.subscriptions.push({ dispose: unsubSecrets })

	Logger.log(`[Cline] extension activated in ${performance.now() - activationStartTime} ms`)

	return createClineAPI(webview.controller)
}

async function showJupyterPromptInput(title: string, placeholder: string): Promise<string | undefined> {
	return new Promise((resolve) => {
		const quickPick = vscode.window.createQuickPick()
		quickPick.title = title
		quickPick.placeholder = placeholder
		quickPick.ignoreFocusOut = true

		// Allow free text input
		quickPick.canSelectMany = false

		let userInput = ""

		quickPick.onDidChangeValue((value) => {
			userInput = value
			// Update items to show the current input
			if (value) {
				quickPick.items = [
					{
						label: "$(check) Use this prompt",
						detail: value,
						alwaysShow: true,
					},
				]
			} else {
				quickPick.items = []
			}
		})

		quickPick.onDidAccept(() => {
			if (userInput) {
				resolve(userInput)
				quickPick.hide()
			}
		})

		quickPick.onDidHide(() => {
			if (!userInput) {
				resolve(undefined)
			}
			quickPick.dispose()
		})

		quickPick.show()
	})
}

function setupHostProvider(context: ExtensionContext) {
	const outputChannel = registerClineOutputChannel(context)
	outputChannel.appendLine("[Cline] Setting up VS Code host...")

	const createWebview = () => new VscodeWebviewProvider(context)
	const createEditPreview = () => new VscodeEditPreview()
	const createCommentReview = () => getVscodeCommentReviewController()

	const getCallbackUrl = async (path: string, _preferredPort?: number) => {
		const scheme = vscode.env.uriScheme || "vscode"
		const callbackUri = vscode.Uri.parse(`${scheme}://${context.extension.id}${path}`)

		if (vscode.env.uiKind === vscode.UIKind.Web) {
			// In VS Code Web (Codespaces, code serve-web), vscode:// URIs redirect to the
			// desktop app instead of staying in the browser. Use asExternalUri to convert
			// to a web-reachable HTTPS URL that routes back to the extension's URI handler.
			const externalUri = await vscode.env.asExternalUri(callbackUri)
			return externalUri.toString(true)
		}

		// In regular desktop VS Code, use the vscode:// URI protocol handler directly.
		return callbackUri.toString(true)
	}
	HostProvider.initialize(
		createWebview,
		createEditPreview,
		createCommentReview,
		vscodeHostBridgeClient,
		() => {}, // No-op logger, logging is handled via HostProvider.env.debugLog
		getCallbackUrl,
		getBinaryLocation,
		context.extensionUri.fsPath,
		context.globalStorageUri.fsPath,
	)
}

function getUriPath(url: string): string | undefined {
	try {
		return new URL(url).pathname
	} catch {
		return undefined
	}
}

async function openClineSidebarForTaskUri(): Promise<void> {
	const sidebarWaitTimeoutMs = 3000
	const sidebarWaitIntervalMs = 50

	await vscode.commands.executeCommand(`${ExtensionRegistryInfo.views.Sidebar}.focus`)

	const startedAt = Date.now()
	while (Date.now() - startedAt < sidebarWaitTimeoutMs) {
		if (WebviewProvider.getVisibleInstance()) {
			return
		}
		await new Promise((resolve) => setTimeout(resolve, sidebarWaitIntervalMs))
	}

	Logger.warn("Task URI handling timed out waiting for Cline sidebar visibility")
}

async function getBinaryLocation(name: string): Promise<string> {
	// The only binary currently supported is the rg binary from the VSCode installation.
	if (!name.startsWith("rg")) {
		throw new Error(`Binary '${name}' is not supported`)
	}

	const checkPath = async (pkgFolder: string) => {
		const fullPathResult = workspaceResolver.resolveWorkspacePath(
			vscode.env.appRoot,
			path.join(pkgFolder, name),
			"Services.ripgrep.getBinPath",
		)
		const fullPath = typeof fullPathResult === "string" ? fullPathResult : fullPathResult.absolutePath
		return (await fileExistsAtPath(fullPath)) ? fullPath : undefined
	}

	// VS Code 1.122.0 (microsoft/vscode#317978 et al.) migrated from @vscode/ripgrep
	// to @vscode/ripgrep-universal, which ships per-platform/arch subdirectories.
	// Probe the new layout first; fall back to the legacy paths for ≤1.121.x.
	const platformArch = `${process.platform}-${process.arch}`
	const binPath =
		(await checkPath(`node_modules/@vscode/ripgrep-universal/bin/${platformArch}/`)) ||
		(await checkPath(`node_modules.asar.unpacked/@vscode/ripgrep-universal/bin/${platformArch}/`)) ||
		(await checkPath("node_modules/@vscode/ripgrep/bin/")) ||
		(await checkPath("node_modules/vscode-ripgrep/bin")) ||
		(await checkPath("node_modules.asar.unpacked/vscode-ripgrep/bin/")) ||
		(await checkPath("node_modules.asar.unpacked/@vscode/ripgrep/bin/"))
	if (!binPath) {
		throw new Error("Could not find ripgrep binary")
	}
	return binPath
}

// This method is called when your extension is deactivated
export async function deactivate() {
	// Dispose Non-VSCode-specific services
	try {
		await tearDown()
	} finally {
		// VSCode-specific services
		disposeVscodeCommentReviewController()
	}
}

// TODO: Find a solution for automatically removing DEV related content from production builds.
//  This type of code is fine in production to keep. We just will want to remove it from production builds
//  to bring down built asset sizes.
//
// This is a workaround to reload the extension when the source code changes
// since vscode doesn't support hot reload for extensions
const IS_DEV = process.env.IS_DEV === "true"
const DEV_WORKSPACE_FOLDER = process.env.DEV_WORKSPACE_FOLDER

// Set up development mode file watcher
if (IS_DEV) {
	assert(DEV_WORKSPACE_FOLDER, "DEV_WORKSPACE_FOLDER must be set in development")
	const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(DEV_WORKSPACE_FOLDER, "src/**/*"))

	watcher.onDidChange(({ scheme, path }) => {
		Logger.info(`${scheme} ${path} changed. Reloading VSCode...`)

		vscode.commands.executeCommand("workbench.action.reloadWindow")
	})
}

// VSCode-specific storage migrations
async function cleanupLegacyVSCodeStorage(context: ExtensionContext): Promise<void> {
	try {
		await cleanupOldApiKey(context)
		// Migrate is not done if the new storage does not have the lastShownAnnouncementId flag
		const hasMigrated = context.globalState.get("lastShownAnnouncementId")
		if (hasMigrated !== undefined) {
			return
		}

		Logger.info("[VS Code Storage Migrations] Starting")

		// Migrate custom instructions to global Cline rules (one-time cleanup)
		await migrateCustomInstructionsToGlobalRules(context)

		// Migrate welcomeViewCompleted setting based on existing API keys (one-time cleanup)
		await migrateWelcomeViewCompleted(context)

		// Migrate workspace storage values back to global storage (reverting previous migration)
		await migrateWorkspaceToGlobalStorage(context)

		// Ensure taskHistory.json exists and migrate legacy state (runs once)
		await migrateTaskHistoryToFile(context)

		// Clean up MCP marketplace catalog from global state (moved to disk cache)
		await cleanupMcpMarketplaceCatalogFromGlobalState(context)

		// lastShownAnnouncementId will be set when announcement is shown
		// after activation so we don't need to set it here.

		Logger.info("[VS Code Storage Migrations] Completed")
	} catch (error) {
		Logger.warn(`[VS Code Storage Migrations] Failed${error instanceof Error ? `: ${error.message}` : ""}`)
	}
}
