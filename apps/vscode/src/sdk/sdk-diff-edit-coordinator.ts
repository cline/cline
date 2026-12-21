import {
	type ApplyPatchExecutor,
	type ApplyPatchInput,
	computePatchChanges,
	createApplyPatchExecutor,
	createEditorExecutor,
	type EditFileInput,
	type EditorExecutor,
	PatchActionType,
} from "@cline/core"
import type { AgentToolContext } from "@cline/shared"
import { createHash } from "node:crypto"
import * as fs from "fs/promises"
import * as path from "path"
import { HostProvider } from "@/hosts/host-provider"
import type { EditPreview } from "@/integrations/editor/EditPreview"
import { Logger } from "@/shared/services/Logger"

/**
 * How long an auto-approved edit's preview stays visible after the write, so the
 * user can watch the change land without stalling the agent loop for long.
 * Manually-approved edits don't need this: the preview is open while the user decides.
 */
const AUTO_APPROVE_PREVIEW_LINGER_MS = 1_500

/**
 * Upper bound on opening a diff preview. `vscode.diff` can stall on a busy or wedged
 * workbench; the preview is purely cosmetic, so a stall must never block the approval
 * ask or eat into the edit tool's own execution timeout — the edit proceeds without it.
 */
const PREVIEW_OPEN_TIMEOUT_MS = 5_000

type EditFileSnapshot = { kind: "file"; bytes: Buffer } | { kind: "missing" } | { kind: "unknown" }

export interface SdkDiffEditCoordinatorOptions {
	/** Workspace root used to resolve relative tool paths. */
	getCwd: () => Promise<string>
	/** When Background Edit is enabled, edits apply headlessly with no preview. */
	isBackgroundEditEnabled: () => boolean
	/** Injectable for tests. Defaults to the host-registered factory. */
	createEditPreview?: () => EditPreview
	/** Injectable for tests. Defaults to the SDK's disk-writing editor executor. */
	fallbackEditorExecutor?: EditorExecutor
	/** Injectable for tests. Defaults to the SDK's disk-writing apply_patch executor. */
	fallbackApplyPatchExecutor?: ApplyPatchExecutor
	/** Test seam: overrides the auto-approve preview linger. */
	autoApprovePreviewLingerMs?: number
	/** Test seam: overrides how long a preview open may take before the edit proceeds without it. */
	previewOpenTimeoutMs?: number
	/** Injectable for tests. Defaults to opening the file via the host's showTextDocument. */
	showEditedFile?: (absolutePath: string) => Promise<void>
	/** Receives only paths whose on-disk contents changed after a successful write. */
	onAppliedEdit?: (context: AgentToolContext, changedPaths: string[], diffReference: string) => Promise<void> | void
}

interface DiffEditSession {
	/** Undefined once the preview has been displaced by a newer same-file preview. */
	preview: EditPreview | undefined
	absolutePath: string
	/** File to show after the write; differs from absolutePath for apply_patch moves. */
	revealPath: string
}

/**
 * Shows a read-only diff preview of SDK edit-tool changes (editor / apply_patch).
 *
 * The preview is a virtual-document diff — both sides are virtual, the real file is
 * never opened or modified by the preview — so opening it has no side effects,
 * rejecting an edit only closes a tab, and multiple previews (even of the same file)
 * can't interfere with each other. The actual write is always the SDK's default
 * disk-writing executor, which the overridden executors delegate to after closing
 * the preview; its results and error strings reach the model unchanged.
 *
 * Previews open at approval time (the SDK surfaces tool input only after the model's
 * stream completes, so the approval callback is the only pre-execution point with
 * full input; streaming-during-generation is not possible). Auto-approved edits get
 * a brief preview during execution instead.
 *
 * After a successful write, the edited file is opened in a regular editor tab just
 * before the preview closes, so the user is left looking at the file — the same
 * show-file-then-close-diff order the legacy DiffViewProvider used.
 */
export class SdkDiffEditCoordinator {
	private readonly sessions = new Map<string, DiffEditSession>()
	private readonly fallbackEditorExecutor: EditorExecutor
	private readonly fallbackApplyPatchExecutor: ApplyPatchExecutor
	private readonly autoApprovePreviewLingerMs: number
	private readonly previewOpenTimeoutMs: number

	constructor(private readonly options: SdkDiffEditCoordinatorOptions) {
		this.fallbackEditorExecutor = options.fallbackEditorExecutor ?? createEditorExecutor({ restrictAbsoluteToCwd: true })
		this.fallbackApplyPatchExecutor = options.fallbackApplyPatchExecutor ?? createApplyPatchExecutor({ restrictAbsoluteToCwd: true })
		this.autoApprovePreviewLingerMs = options.autoApprovePreviewLingerMs ?? AUTO_APPROVE_PREVIEW_LINGER_MS
		this.previewOpenTimeoutMs = options.previewOpenTimeoutMs ?? PREVIEW_OPEN_TIMEOUT_MS
	}

	/**
	 * Opens the diff preview for an edit tool BEFORE its approval ask is shown, so the
	 * user decides while looking at the actual change. Never throws; on any failure the
	 * approval flow proceeds without a preview and the executor still applies the edit.
	 */
	async openForApproval(toolCallId: string, toolName: string, input: unknown): Promise<void> {
		if (this.options.isBackgroundEditEnabled() || this.sessions.has(toolCallId)) {
			return
		}
		try {
			if (toolName === "editor") {
				await this.openEditorPreview(toolCallId, input as EditFileInput)
			} else if (toolName === "apply_patch") {
				await this.openPatchPreview(toolCallId, input as ApplyPatchInput)
			}
		} catch (error) {
			Logger.warn(`[SdkDiffEditCoordinator] Failed to open diff preview for ${toolName}: ${error}`)
			await this.discardPreview(toolCallId)
		}
	}

	/**
	 * The `editor` tool executor override: delegate the write to the SDK's disk executor,
	 * with the preview visible around it. Auto-approved edits (no pre-approval preview)
	 * get a brief preview that lingers shortly after the write so the user sees it land.
	 */
	async executeEditorTool(input: EditFileInput, cwd: string, context: AgentToolContext): Promise<string> {
		const toolCallId = context.toolCallId ?? ""
		const hadPreApprovalPreview = this.sessions.has(toolCallId)
		let evidence: Map<string, EditFileSnapshot> | undefined
		try {
			try {
				evidence = await this.captureEditEvidence(cwd, [resolveEditPath(cwd, input.path)])
			} catch {
				// Evidence collection is observational and must not change executor semantics.
			}
			if (!hadPreApprovalPreview && !this.options.isBackgroundEditEnabled()) {
				// Auto-approved (or hook-approved) edit: no preview was opened at approval
				// time, so show one now. Best-effort — never blocks the edit.
				try {
					await this.openEditorPreview(toolCallId, input)
				} catch (error) {
					Logger.warn(`[SdkDiffEditCoordinator] Failed to show auto-approve preview: ${error}`)
				}
			}
			const result = await this.fallbackEditorExecutor(input, cwd, context)
			await this.reportAppliedEdit(context, cwd, evidence)
			if (!hadPreApprovalPreview && this.sessions.get(toolCallId)?.preview) {
				// Keep the auto-approve preview visible briefly after the write; an abort
				// just cuts the linger short (the edit has already been applied).
				await lingerDelay(this.autoApprovePreviewLingerMs, context.signal)
			}
			if (!context.signal?.aborted) {
				await this.showEditedFile(this.livePreviewRevealPath(toolCallId))
			}
			return result
		} finally {
			await this.discardPreview(toolCallId)
		}
	}

	/**
	 * The `apply_patch` tool executor override: manually-approved patches close their
	 * approval preview before applying; auto-approved patches show a brief preview
	 * around execution, matching the `editor` tool behavior.
	 */
	async executeApplyPatchTool(input: ApplyPatchInput, cwd: string, context: AgentToolContext): Promise<string> {
		const toolCallId = context.toolCallId ?? ""
		const hadPreApprovalPreview = this.sessions.has(toolCallId)
		// The pre-approval preview is discarded before the patch applies, so remember
		// which file it showed for the post-edit reveal.
		const preApprovalRevealPath = this.livePreviewRevealPath(toolCallId)
		const evidencePaths = await this.getPatchEvidencePaths(input, cwd)
		const evidence = evidencePaths ? await this.captureEditEvidence(cwd, evidencePaths) : undefined
		try {
			if (hadPreApprovalPreview) {
				await this.discardPreview(toolCallId)
			} else if (!this.options.isBackgroundEditEnabled()) {
				try {
					await this.openPatchPreview(toolCallId, input)
				} catch (error) {
					Logger.warn(`[SdkDiffEditCoordinator] Failed to show auto-approve patch preview: ${error}`)
				}
			}

			const result = await this.fallbackApplyPatchExecutor(input, cwd, context)
			await this.reportAppliedEdit(context, cwd, evidence)
			if (!hadPreApprovalPreview && this.sessions.get(toolCallId)?.preview) {
				await lingerDelay(this.autoApprovePreviewLingerMs, context.signal)
			}
			if (!context.signal?.aborted) {
				await this.showEditedFile(preApprovalRevealPath ?? this.livePreviewRevealPath(toolCallId))
			}
			return result
		} finally {
			await this.discardPreview(toolCallId)
		}
	}

	/** Best-effort pre-write snapshot. Unknown/unreadable files never become change evidence. */
	private async captureEditEvidence(cwd: string, absolutePaths: string[]): Promise<Map<string, EditFileSnapshot>> {
		const snapshots = new Map<string, EditFileSnapshot>()
		for (const absolutePath of new Set(absolutePaths)) {
			try {
				snapshots.set(absolutePath, { kind: "file", bytes: await fs.readFile(absolutePath) })
			} catch (error) {
				snapshots.set(absolutePath, (error as NodeJS.ErrnoException).code === "ENOENT" ? { kind: "missing" } : { kind: "unknown" })
			}
		}
		return snapshots
	}

	private async getPatchEvidencePaths(input: ApplyPatchInput, cwd: string): Promise<string[] | undefined> {
		try {
			if (typeof input?.input !== "string" || !input.input.trim()) return undefined
			const { changes } = await computePatchChanges(input.input, cwd)
			const paths = new Set<string>()
			for (const [filePath, change] of Object.entries(changes)) {
				paths.add(resolveEditPath(cwd, filePath))
				if (change.movePath) paths.add(resolveEditPath(cwd, change.movePath))
			}
			return [...paths]
		} catch {
			return undefined
		}
	}

	private async reportAppliedEdit(context: AgentToolContext, cwd: string, before: Map<string, EditFileSnapshot> | undefined): Promise<void> {
		if (!before || !this.options.onAppliedEdit || !context.conversationId) return
		const changedPaths: string[] = []
		const diffHash = createHash("sha256")
		// Length-prefixed fields make the digest unambiguous even when file bytes
		// contain separator-like byte sequences.
		const updateField = (tag: string, value: Buffer) => {
			const header = Buffer.allocUnsafe(5)
			header.writeUInt8(tag.charCodeAt(0), 0)
			header.writeUInt32BE(value.length, 1)
			diffHash.update(header).update(value)
		}
		diffHash.update("BF2B_EDIT_EVIDENCE_V1\\0")
		let incompleteEvidence = false
		for (const [absolutePath, previous] of before) {
			let current: EditFileSnapshot
			try {
				current = { kind: "file", bytes: await fs.readFile(absolutePath) }
			} catch (error) {
				current = (error as NodeJS.ErrnoException).code === "ENOENT" ? { kind: "missing" } : { kind: "unknown" }
			}
			if (previous.kind === "unknown" || current.kind === "unknown") {
				incompleteEvidence = true
				continue
			}
			const unchanged = previous.kind === "missing"
				? current.kind === "missing"
				: current.kind === "file" && previous.bytes.equals(current.bytes)
			if (unchanged) continue
			const relativePath = path.relative(cwd, absolutePath)
			if (!relativePath || relativePath === "." || relativePath.startsWith("..") || path.isAbsolute(relativePath)) continue
			const normalizedPath = relativePath.split(path.sep).join("/")
			changedPaths.push(normalizedPath)
			// Hash the observed before/after bytes, not model-supplied patch text.
			updateField("p", Buffer.from(normalizedPath, "utf8"))
			updateField("b", Buffer.from(previous.kind === "file" ? "file" : "missing", "utf8"))
			if (previous.kind === "file") updateField("B", previous.bytes)
			updateField("a", Buffer.from(current.kind === "file" ? "file" : "missing", "utf8"))
			if (current.kind === "file") updateField("A", current.bytes)
		}
		// A partial snapshot must never be promoted to complete diff evidence.
		if (incompleteEvidence || changedPaths.length === 0) return
		const diffReference = `sha256:${diffHash.digest("hex")}`
		try {
			await this.options.onAppliedEdit(context, [...new Set(changedPaths)], diffReference)
		} catch (error) {
			Logger.warn(`[SdkDiffEditCoordinator] Failed to record applied-edit evidence: ${error}`)
		}
	}

	/**
	 * The reveal path for a tool call whose preview tab is still open. Undefined once
	 * the preview was superseded by a newer same-file preview (the newer diff should
	 * stay frontmost), failed to open, or was never opened (background edit).
	 */
	private livePreviewRevealPath(toolCallId: string): string | undefined {
		const session = this.sessions.get(toolCallId)
		return session?.preview ? session.revealPath : undefined
	}

	/**
	 * Opens the edited file in a regular editor tab after a successful write, so it
	 * stays visible once the preview diff tab closes — matching the legacy
	 * DiffViewProvider.saveChanges() flow (show the file, then close the diff).
	 * preserveFocus keeps the user's focus (e.g. the chat input) where it was.
	 * Callers skip the reveal when no live preview accompanied the edit (background
	 * edit, failed preview open, superseded by a newer same-file preview) and when
	 * the task was aborted mid-edit — the reveal accompanies the diff, not the write.
	 * Best-effort: a failure only loses the reveal, never the edit result.
	 */
	private async showEditedFile(absolutePath: string | undefined): Promise<void> {
		if (!absolutePath) {
			return
		}
		try {
			if (this.options.showEditedFile) {
				await this.options.showEditedFile(absolutePath)
			} else {
				await HostProvider.window.showTextDocument({
					path: absolutePath,
					options: { preserveFocus: true, preview: false },
				})
			}
		} catch (error) {
			Logger.warn(`[SdkDiffEditCoordinator] Failed to show edited file ${absolutePath}: ${error}`)
		}
	}

	/** Closes one preview (reject / abort / edit applied). Never throws; unknown ids are a no-op. */
	async discardPreview(toolCallId: string): Promise<void> {
		const session = this.sessions.get(toolCallId)
		this.sessions.delete(toolCallId)
		if (!session?.preview) {
			return
		}
		try {
			await session.preview.close()
		} catch (error) {
			Logger.warn(`[SdkDiffEditCoordinator] Failed to close diff preview: ${error}`)
		}
	}

	/** Closes every open preview. Called on turn end, task end, and controller dispose. */
	async discardAllPreviews(reason: string): Promise<void> {
		if (this.sessions.size === 0) {
			return
		}
		Logger.log(`[SdkDiffEditCoordinator] Closing ${this.sessions.size} diff preview(s): ${reason}`)
		for (const toolCallId of [...this.sessions.keys()]) {
			await this.discardPreview(toolCallId)
		}
	}

	private async openEditorPreview(toolCallId: string, input: EditFileInput): Promise<void> {
		if (typeof input?.path !== "string" || input.path.length === 0 || typeof input.new_text !== "string") {
			throw new Error("editor input missing path or new_text")
		}
		const cwd = await this.options.getCwd()
		const absolutePath = resolveEditPath(cwd, input.path)
		let originalContent: string | undefined
		try {
			originalContent = await fs.readFile(absolutePath, "utf-8")
		} catch {
			originalContent = undefined
		}
		if (input.insert_line != null && originalContent === undefined) {
			// The SDK's insert path requires an existing file; skip the preview and let
			// the executor produce its canonical error.
			throw new Error(`cannot insert into missing file ${absolutePath}`)
		}
		const editType = originalContent === undefined ? "create" : "modify"
		const newContent = computeNewEditorContent(originalContent ?? "", input, absolutePath, editType)

		await this.openPreview(toolCallId, {
			absolutePath,
			displayPath: input.path,
			editType,
			leftContent: originalContent ?? "",
			rightContent: newContent,
		})
	}

	private async openPatchPreview(toolCallId: string, input: ApplyPatchInput): Promise<void> {
		if (typeof input?.input !== "string" || input.input.length === 0) {
			return
		}
		const cwd = await this.options.getCwd()
		const { changes } = await computePatchChanges(input.input, cwd)
		// Preview the first file the patch creates or updates. Multi-file patches are
		// uncommon; any remaining files apply without a preview.
		const first = Object.entries(changes).find(
			([, change]) =>
				(change.type === PatchActionType.ADD || change.type === PatchActionType.UPDATE) &&
				change.newContent !== undefined,
		)
		if (!first) {
			return
		}
		const [filePath, change] = first
		await this.openPreview(toolCallId, {
			absolutePath: resolveEditPath(cwd, filePath),
			revealPath: resolveEditPath(cwd, change.movePath ?? filePath),
			displayPath: filePath,
			editType: change.type === PatchActionType.ADD ? "create" : "modify",
			leftContent: change.oldContent ?? "",
			rightContent: change.newContent ?? "",
		})
	}

	private async openPreview(
		toolCallId: string,
		content: {
			absolutePath: string
			revealPath?: string
			displayPath: string
			editType: "create" | "modify"
			leftContent: string
			rightContent: string
		},
	): Promise<void> {
		// A newer preview for the same file supersedes an older pending one (approvals
		// resolve sequentially, so the older edit is already decided — its executor only
		// needs the session entry, not the tab).
		for (const [id, session] of this.sessions) {
			if (session.preview && session.absolutePath === content.absolutePath) {
				try {
					await session.preview.close()
				} catch (error) {
					Logger.warn(`[SdkDiffEditCoordinator] Failed to close superseded preview: ${error}`)
				}
				session.preview = undefined
				Logger.log(`[SdkDiffEditCoordinator] Superseded pending preview ${id} for ${content.displayPath}`)
			}
		}

		const preview = this.createPreview()
		const fileName = path.basename(content.absolutePath)
		const title =
			content.editType === "create"
				? `${fileName}: New File (Preview)`
				: `${fileName}: Original ↔ Cline's Changes (Preview)`
		// The preview is cosmetic, so a vscode.diff call that rejects or stalls must never
		// block the approval ask or fail the edit: race the open against a timer and let
		// callers catch the failure and proceed without a preview.
		const opened = preview.open({
			title,
			absolutePath: content.absolutePath,
			displayPath: content.displayPath,
			leftContent: content.leftContent,
			rightContent: content.rightContent,
		})
		const failure = await Promise.race([
			opened.then(
				() => undefined,
				(error) => new Error(`diff preview failed to open: ${error}`),
			),
			delay(this.previewOpenTimeoutMs).then(
				() => new Error(`diff preview did not open within ${this.previewOpenTimeoutMs}ms`),
			),
		])
		if (failure) {
			// Whenever the open settles — a failed open may have partially opened a tab, a
			// stalled one may open late — close it so no orphaned tab lingers. (The session
			// is never registered on failure, so discardPreview couldn't reach it.)
			void opened.catch(() => {}).finally(() => preview.close().catch(() => {}))
			throw failure
		}
		this.sessions.set(toolCallId, {
			preview,
			absolutePath: content.absolutePath,
			revealPath: content.revealPath ?? content.absolutePath,
		})
	}

	private createPreview(): EditPreview {
		return this.options.createEditPreview?.() ?? HostProvider.get().createEditPreview()
	}
}

/** Mirrors the SDK executor's detectLineEnding: "\r\n" if it appears anywhere, else "\n". */
function detectLineEnding(content: string): "\r\n" | "\n" {
	return content.includes("\r\n") ? "\r\n" : "\n"
}

function normalizeLineEndings(text: string, eol: "\r\n" | "\n"): string {
	return text.split(/\r\n|\n/).join(eol)
}

/**
 * Computes the full proposed file content for an `editor` tool input, mirroring the
 * SDK executor's semantics (sdk/packages/core/src/extensions/tools/executors/editor.ts)
 * so the preview shows exactly what the executor will write. Inputs the SDK would
 * reject throw here too, and the preview is simply skipped.
 *
 * Like the executor, old/new text are normalized to the file's own line endings
 * before matching: reads strip "\r", so models emit LF-only text even for CRLF
 * files, and an exact match would fail on every multi-line old_text in a CRLF
 * file — silently skipping the preview while the executor applies the edit
 * (github.com/cline/cline/issues/13296).
 */
export function computeNewEditorContent(
	originalContent: string,
	input: EditFileInput,
	filePath: string,
	editType: "create" | "modify",
): string {
	if (input.insert_line != null) {
		const eol = detectLineEnding(originalContent)
		const lines = originalContent.split(/\r\n|\n/)
		const maxBoundaryLine = lines.length + 1
		if (input.insert_line < 1 || input.insert_line > maxBoundaryLine) {
			throw new Error(
				`Invalid insert_line: ${input.insert_line}. insert_line must be a positive one-based boundary line in the range 1-${maxBoundaryLine}. Use ${maxBoundaryLine} to append at EOF.`,
			)
		}
		lines.splice(input.insert_line - 1, 0, ...input.new_text.split(/\r\n|\n/))
		return lines.join(eol)
	}

	if (editType === "create") {
		return input.new_text
	}

	if (input.old_text == null) {
		throw new Error("Parameter `old_text` is required when editing an existing file without `insert_line`")
	}

	const eol = detectLineEnding(originalContent)
	const normalizedOldText = normalizeLineEndings(input.old_text, eol)
	const normalizedNewText = normalizeLineEndings(input.new_text ?? "", eol)
	const occurrences = normalizedOldText.length === 0 ? 0 : originalContent.split(normalizedOldText).length - 1
	if (occurrences === 0) {
		throw new Error(`No replacement performed: text not found in ${filePath}.`)
	}
	if (occurrences > 1) {
		throw new Error(`No replacement performed: multiple occurrences of text found in ${filePath}.`)
	}
	// Replacer function so "$"-sequences in new_text are inserted literally, as the executor does.
	return originalContent.replace(normalizedOldText, () => normalizedNewText)
}

/** Mirrors the SDK executor's resolveFilePath (restrictToCwd=true): absolute paths pass through. */
function resolveEditPath(cwd: string, inputPath: string): string {
	const isAbsoluteInput = path.isAbsolute(inputPath)
	const resolved = isAbsoluteInput ? path.normalize(inputPath) : path.resolve(cwd, inputPath)
	if (isAbsoluteInput) {
		return resolved
	}
	const rel = path.relative(cwd, resolved)
	if (rel.startsWith("..") || path.isAbsolute(rel)) {
		throw new Error(`Path must stay within cwd: ${inputPath}`)
	}
	return resolved
}

function delay(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms))
}

/** Waits `ms`, resolving early (never rejecting) if the signal aborts. */
function lingerDelay(ms: number, signal?: AbortSignal): Promise<void> {
	if (signal?.aborted) {
		return Promise.resolve()
	}
	return new Promise((resolve) => {
		const timer = setTimeout(() => {
			signal?.removeEventListener("abort", onAbort)
			resolve()
		}, ms)
		const onAbort = () => {
			clearTimeout(timer)
			resolve()
		}
		signal?.addEventListener("abort", onAbort, { once: true })
	})
}
