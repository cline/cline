import * as fs from "node:fs/promises"
import * as path from "node:path"
import { computePatchChanges } from "@cline/core"
import {
	cancelDevelopmentExecutionTask,
	finishDevelopmentExecutionTask,
	requestDevelopmentExecutionCancellation,
	type DevelopmentExecutionState,
} from "./DevelopmentExecution"
import {
	authorizeDevelopmentTaskToolCall,
	type ExistingToolApprovalPort,
	type ExistingToolApprovalRequest,
	type DevelopmentTaskToolAuthorization,
} from "./DevelopmentExecutionAdapter"

type ActiveExecution = {
	status: "active"
	state: DevelopmentExecutionState
	taskId: string
	workspaceRoot: string
	approvedPaths: ReadonlySet<string>
	appliedPaths: Set<string>
}

type RegisteredExecution = ActiveExecution | { status: "revoked"; reason: string }

const READ_ONLY_BF2B_TOOLS = new Set([
	"read_files",
	"search_codebase",
	"fetch_web_content",
	"ask_question",
	"submit_and_exit",
])

export function normalizeApprovedRelativePath(value: string): string {
	const raw = value.trim().replace(/\\/g, "/")
	if (!raw || raw.startsWith("/") || /^[A-Za-z]:/.test(raw) || /[\u0000-\u001f\u007f]/.test(raw)) {
		throw new Error("Approved paths must be non-empty workspace-relative paths")
	}
	const segments = raw.split("/")
	if (segments.some((segment) => segment === ".." || segment === "")) {
		throw new Error("Approved paths cannot contain traversal or empty segments")
	}
	const normalized = segments.filter((segment) => segment !== ".").join("/")
	if (!normalized) throw new Error("Approved paths must identify a file")
	return normalized
}

async function resolveWorkspaceRelativePath(workspaceRoot: string, candidate: string): Promise<string> {
	if (typeof candidate !== "string" || !candidate.trim()) throw new Error("Edit request contains an empty file path")
	const absolute = path.isAbsolute(candidate)
		? path.resolve(candidate)
		: path.resolve(workspaceRoot, candidate)
	const lexicalRelative = path.relative(workspaceRoot, absolute)
	if (!lexicalRelative || lexicalRelative === "." || lexicalRelative.startsWith("..") || path.isAbsolute(lexicalRelative)) {
		throw new Error(`Edit path is outside the approved workspace: ${candidate}`)
	}

	// Lexical containment alone is insufficient: a workspace symlink can point outside
	// the repository. Resolve the nearest existing ancestor and preserve missing suffixes.
	const realWorkspaceRoot = await fs.realpath(workspaceRoot)
	let probe = absolute
	const missingSegments: string[] = []
	while (true) {
		try {
			await fs.lstat(probe)
			const realProbe = await fs.realpath(probe)
			const realCandidate = path.resolve(realProbe, ...missingSegments)
			const realRelative = path.relative(realWorkspaceRoot, realCandidate)
			if (!realRelative || realRelative === "." || realRelative.startsWith("..") || path.isAbsolute(realRelative)) {
				throw new Error(`Edit path resolves outside the approved workspace: ${candidate}`)
			}
			return normalizeApprovedRelativePath(realRelative.split(path.sep).join("/"))
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code
			if (code !== "ENOENT" && code !== "ENOTDIR") throw error
			// A dangling symlink exists according to lstat but cannot be realpathed.
			try {
				await fs.lstat(probe)
				throw new Error(`Edit path contains an unresolved symlink: ${candidate}`)
			} catch (statError) {
				if ((statError as NodeJS.ErrnoException).code !== "ENOENT" && (statError as NodeJS.ErrnoException).code !== "ENOTDIR") {
					throw statError
				}
			}
			const parent = path.dirname(probe)
			if (parent === probe) throw error
			missingSegments.unshift(path.basename(probe))
			probe = parent
		}
	}
}

async function validateReadFilePath(request: ExistingToolApprovalRequest, workspaceRoot: string): Promise<void> {
	if (request.toolName !== "read_files") return
	const input = request.input as { path?: unknown } | undefined
	if (!input || typeof input.path !== "string" || !input.path.trim()) {
		throw new Error("read_files request has no valid path")
	}
	// Cline's virtual result cache is not a filesystem path.
	if (input.path.startsWith("cline://")) return
	// The SDK reader accepts absolute paths, so BF2B must independently enforce
	// workspace containment for reads as well as edits. Reads need not be editable
	// scope members, but they must never escape the bound workspace.
	await resolveWorkspaceRelativePath(workspaceRoot, input.path)
}

async function getAffectedEditPaths(
	request: ExistingToolApprovalRequest,
	workspaceRoot: string,
): Promise<string[] | undefined> {
	if (request.toolName === "editor") {
		const input = request.input as { path?: unknown } | undefined
		if (!input || typeof input.path !== "string") throw new Error("editor request has no valid path")
		return [await resolveWorkspaceRelativePath(workspaceRoot, input.path)]
	}
	if (request.toolName === "apply_patch") {
		const input = request.input as { input?: unknown } | undefined
		if (!input || typeof input.input !== "string" || !input.input.trim()) {
			throw new Error("apply_patch request has no valid patch")
		}
		const { changes } = await computePatchChanges(input.input, workspaceRoot)
		const entries = Object.entries(changes)
		if (entries.length === 0) throw new Error("apply_patch did not produce a verifiable file change")
		const affected = new Set<string>()
		for (const [sourcePath, change] of entries) {
			affected.add(await resolveWorkspaceRelativePath(workspaceRoot, sourcePath))
			if (change.movePath) affected.add(await resolveWorkspaceRelativePath(workspaceRoot, change.movePath))
		}
		return [...affected]
	}
	return undefined
}

/**
 * Binds approved BF2B work and an exact, immutable file scope to a Cline conversation.
 * Revoked conversations remain explicitly denied until their host confirms termination.
 */
export class DevelopmentExecutionSessionBridge {
	private readonly sessions = new Map<string, RegisteredExecution>()
	private readonly terminalStates = new Map<string, DevelopmentExecutionState>()
	private readonly appliedPathsByConversation = new Map<string, Set<string>>()

	register(
		conversationId: string,
		state: DevelopmentExecutionState,
		taskId: string,
		workspaceRoot: string,
		approvedPaths: string[],
	): void {
		const id = conversationId.trim()
		if (!id || id.length > 256) throw new Error("Invalid Cline conversation id")
		if (state.approval !== "approved" || state.status !== "running") throw new Error("Only an approved, running BF2B execution can be bound to a Cline conversation")
		const task = state.tasks.find((item) => item.id === taskId)
		if (!task || task.status !== "running") throw new Error("The bound BF2B task must be running")
		if (typeof workspaceRoot !== "string" || !path.isAbsolute(workspaceRoot)) throw new Error("A valid absolute workspace root is required")
		if (!Array.isArray(approvedPaths) || approvedPaths.length === 0 || approvedPaths.length > 100) {
			throw new Error("An explicit file scope containing 1 to 100 approved paths is required")
		}
		const normalizedPaths = approvedPaths.map(normalizeApprovedRelativePath)
		const existing = this.sessions.get(id)
		if (existing?.status === "revoked") throw new Error("This Cline conversation binding was revoked")
		if (existing) throw new Error("A BF2B execution is already bound to this Cline conversation")
		this.sessions.set(id, {
			status: "active",
			state,
			taskId,
			workspaceRoot: path.resolve(workspaceRoot),
			approvedPaths: new Set(normalizedPaths),
			appliedPaths: new Set(),
		})
	}

	update(conversationId: string, state: DevelopmentExecutionState, taskId: string): void {
		const id = conversationId.trim()
		const current = this.sessions.get(id)
		if (!current || current.status !== "active") throw new Error("No active BF2B execution is bound to this Cline conversation")
		if (current.state.planFingerprint !== state.planFingerprint) {
			this.revoke(id, "Plan fingerprint changed; Cline conversation binding was revoked")
			throw new Error("Plan fingerprint changed; Cline conversation binding was revoked")
		}
		const task = state.tasks.find((item) => item.id === taskId)
		if (state.approval !== "approved" || state.status !== "running" || !task || task.status !== "running") {
			this.revoke(id, "BF2B execution is no longer in an authorized running state")
			throw new Error("BF2B execution is no longer in an authorized running state")
		}
		this.sessions.set(id, { ...current, state, taskId })
	}

	/**
	 * Records paths only when the edit coordinator observed a real before/after content change.
	 * The active binding and immutable approved scope are rechecked at record time.
	 */
	recordAppliedPaths(conversationId: string, changedPaths: string[]): void {
		const id = conversationId.trim()
		const current = this.sessions.get(id)
		if (!current || current.status !== "active") throw new Error("No active BF2B execution is bound to this Cline conversation")
		if (!Array.isArray(changedPaths) || changedPaths.length === 0 || changedPaths.length > 100) {
			throw new Error("Applied-edit evidence must contain between 1 and 100 changed paths")
		}
		const normalized = changedPaths.map(normalizeApprovedRelativePath)
		for (const filePath of normalized) current.appliedPaths.add(filePath)
		if (normalized.some((filePath) => !current.approvedPaths.has(filePath))) {
			this.revoke(id, "Observed file changes exceeded the approved BF2B scope")
			throw new Error("Observed file changes exceeded the approved BF2B scope; execution binding revoked")
		}
	}

	getAppliedPaths(conversationId: string): string[] {
		const id = conversationId.trim()
		const entry = this.sessions.get(id)
		if (entry?.status === "active") return [...entry.appliedPaths].sort()
		return [...(this.appliedPathsByConversation.get(id) ?? [])].sort()
	}

	/** Record only a terminal result confirmed by Cline's session events. */
	finish(
		conversationId: string,
		result: { success: true } | { success: false; error: string },
	): DevelopmentExecutionState | undefined {
		const id = conversationId.trim()
		const current = this.sessions.get(id)
		if (!current || current.status !== "active") return undefined
		const terminal = finishDevelopmentExecutionTask(current.state, current.taskId, result)
		this.terminalStates.set(id, terminal)
		this.appliedPathsByConversation.set(id, new Set(current.appliedPaths))
		this.revoke(id, "BF2B execution task has reached a terminal state")
		return terminal
	}

	/** Cancellation revokes the binding synchronously, before the host aborts Cline. */
	cancel(conversationId: string): DevelopmentExecutionState | undefined {
		const id = conversationId.trim()
		const current = this.sessions.get(id)
		if (!current || current.status !== "active") return undefined
		const cancellationRequested = requestDevelopmentExecutionCancellation(current.state)
		const terminal = cancelDevelopmentExecutionTask(cancellationRequested, current.taskId)
		this.terminalStates.set(id, terminal)
		this.appliedPathsByConversation.set(id, new Set(current.appliedPaths))
		this.revoke(id, "BF2B execution task was cancelled")
		return terminal
	}

	getTerminalState(conversationId: string): DevelopmentExecutionState | undefined {
		return this.terminalStates.get(conversationId.trim())
	}

	/** True for active or revoked BF2B bindings; revoked bindings must continue to fail closed. */
	hasBinding(conversationId: string): boolean {
		return this.sessions.has(conversationId.trim())
	}

	private revoke(conversationId: string, reason: string): void {
		const current = this.sessions.get(conversationId)
		if (current?.status === "active") this.appliedPathsByConversation.set(conversationId, new Set(current.appliedPaths))
		this.sessions.set(conversationId, { status: "revoked", reason })
	}

	/** Revoke rather than forget: later tool calls from this conversation must fail closed. */
	clear(conversationId: string): void {
		const id = conversationId.trim()
		if (this.sessions.has(id)) this.revoke(id, "BF2B execution binding was cleared")
	}

	/** Revoke all active bindings while retaining deny tombstones for their conversations. */
	clearAll(): void {
		for (const [id, entry] of this.sessions) {
			if (entry.status === "active") this.revoke(id, "BF2B execution bindings were cleared")
		}
	}

	/** Forget only after the host has confirmed that the Cline conversation has terminated. */
	forgetTerminatedConversation(conversationId: string): void {
		const id = conversationId.trim()
		this.sessions.delete(id)
		this.terminalStates.delete(id)
		this.appliedPathsByConversation.delete(id)
	}

	async authorizeToolCall(
		conversationId: string,
		request: ExistingToolApprovalRequest,
		approvalPort: ExistingToolApprovalPort,
		currentWorkspaceRoot?: string,
	): Promise<{ managed: false } | ({ managed: true } & DevelopmentTaskToolAuthorization)> {
		const id = conversationId.trim()
		const binding = this.sessions.get(id)
		if (!binding) return { managed: false }
		if (binding.status === "revoked") return { managed: true, authorized: false, reason: binding.reason }
		if (request.conversationId && request.conversationId !== id) {
			return { managed: true, authorized: false, reason: "BF2B execution conversation mismatch; tool call denied" }
		}
		if (!currentWorkspaceRoot || path.resolve(currentWorkspaceRoot) !== binding.workspaceRoot) {
			return {
				managed: true,
				authorized: false,
				reason: "BF2B workspace authorization denied: the active workspace root changed or is unavailable",
			}
		}
		if (!READ_ONLY_BF2B_TOOLS.has(request.toolName) && request.toolName !== "editor" && request.toolName !== "apply_patch") {
			return {
				managed: true,
				authorized: false,
				reason: `BF2B execution denied unsupported or side-effecting tool "${request.toolName}"; shell commands and opaque skills are disabled inside file-scoped repair sessions`,
			}
		}
		try {
			await validateReadFilePath(request, binding.workspaceRoot)
			const affectedPaths = await getAffectedEditPaths(request, binding.workspaceRoot)
			if (affectedPaths && affectedPaths.some((filePath) => !binding.approvedPaths.has(filePath))) {
				return {
					managed: true,
					authorized: false,
					reason: "BF2B file-scope authorization denied: the edit includes a path not explicitly approved for this task",
				}
			}
		} catch (error) {
			return {
				managed: true,
				authorized: false,
				reason: `BF2B file-scope authorization failed closed: ${error instanceof Error ? error.message : String(error)}`,
			}
		}

		// Path validation is asynchronous. Do not authorize from a stale snapshot if
		// cancellation, revocation, or a state update occurred while it was running.
		const currentBinding = this.sessions.get(conversationId.trim())
		if (currentBinding !== binding || currentBinding.status !== "active") {
			return {
				managed: true,
				authorized: false,
				reason: "BF2B execution binding changed during authorization; tool call denied",
			}
		}

		const result = await authorizeDevelopmentTaskToolCall(
			binding.state,
			{ taskId: binding.taskId, approvedPlanFingerprint: binding.state.planFingerprint, request },
			approvalPort,
		)

		// Native Cline approval may remain pending while the user cancels the task
		// or the host revokes its binding. A late approval must never revive access.
		const latestBinding = this.sessions.get(conversationId.trim())
		if (latestBinding !== binding || latestBinding.status !== "active") {
			return {
				managed: true,
				authorized: false,
				reason: "BF2B execution binding was revoked during tool approval; tool call denied",
			}
		}

		// Re-resolve edit paths after the asynchronous native approval. A symlink
		// may have been retargeted while the approval dialog was open; validating
		// only before approval would leave a path-check/use race.
		try {
			await validateReadFilePath(request, binding.workspaceRoot)
			const approvedPaths = await getAffectedEditPaths(request, binding.workspaceRoot)
			if (approvedPaths && approvedPaths.some((filePath) => !binding.approvedPaths.has(filePath))) {
				return {
					managed: true,
					authorized: false,
					reason: "BF2B file-scope authorization changed during native approval; tool call denied",
				}
			}
		} catch (error) {
			return {
				managed: true,
				authorized: false,
				reason: `BF2B file-scope revalidation failed closed after native approval: ${error instanceof Error ? error.message : String(error)}`,
			}
		}

		// Revalidation itself awaits filesystem operations. Cancellation or revocation
		// can occur during those awaits, so fence once more immediately before approval
		// is returned to Cline and the tool is allowed to execute.
		const finalBinding = this.sessions.get(id)
		if (finalBinding !== binding || finalBinding.status !== "active") {
			return {
				managed: true,
				authorized: false,
				reason: "BF2B execution binding was revoked during final file-scope revalidation; tool call denied",
			}
		}
		return { managed: true, ...result }
	}
}
