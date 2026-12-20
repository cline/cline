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
}

type RegisteredExecution = ActiveExecution | { status: "revoked"; reason: string }

function normalizeApprovedRelativePath(value: string): string {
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

function resolveWorkspaceRelativePath(workspaceRoot: string, candidate: string): string {
	if (typeof candidate !== "string" || !candidate.trim()) throw new Error("Edit request contains an empty file path")
	const absolute = path.isAbsolute(candidate)
		? path.resolve(candidate)
		: path.resolve(workspaceRoot, candidate)
	const relative = path.relative(workspaceRoot, absolute)
	if (!relative || relative === "." || relative.startsWith("..") || path.isAbsolute(relative)) {
		throw new Error(`Edit path is outside the approved workspace: ${candidate}`)
	}
	return normalizeApprovedRelativePath(relative.split(path.sep).join("/"))
}

async function getAffectedEditPaths(
	request: ExistingToolApprovalRequest,
	workspaceRoot: string,
): Promise<string[] | undefined> {
	if (request.toolName === "editor") {
		const input = request.input as { path?: unknown } | undefined
		if (!input || typeof input.path !== "string") throw new Error("editor request has no valid path")
		return [resolveWorkspaceRelativePath(workspaceRoot, input.path)]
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
			affected.add(resolveWorkspaceRelativePath(workspaceRoot, sourcePath))
			if (change.movePath) affected.add(resolveWorkspaceRelativePath(workspaceRoot, change.movePath))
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
		if (!Array.isArray(approvedPaths) || approvedPaths.length === 0 || approvedPaths.length > 500) {
			throw new Error("An explicit file scope containing 1 to 500 approved paths is required")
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
		this.revoke(id, "BF2B execution task was cancelled")
		return terminal
	}

	getTerminalState(conversationId: string): DevelopmentExecutionState | undefined {
		return this.terminalStates.get(conversationId.trim())
	}

	private revoke(conversationId: string, reason: string): void {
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
	}

	async authorizeToolCall(
		conversationId: string,
		request: ExistingToolApprovalRequest,
		approvalPort: ExistingToolApprovalPort,
	): Promise<{ managed: false } | ({ managed: true } & DevelopmentTaskToolAuthorization)> {
		const binding = this.sessions.get(conversationId.trim())
		if (!binding) return { managed: false }
		if (binding.status === "revoked") return { managed: true, authorized: false, reason: binding.reason }
		try {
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
		const result = await authorizeDevelopmentTaskToolCall(
			binding.state,
			{ taskId: binding.taskId, approvedPlanFingerprint: binding.state.planFingerprint, request },
			approvalPort,
		)
		return { managed: true, ...result }
	}
}
