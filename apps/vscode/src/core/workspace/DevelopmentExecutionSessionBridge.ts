import type { DevelopmentExecutionState } from "./DevelopmentExecution"
import { authorizeDevelopmentTaskToolCall, type ExistingToolApprovalPort, type ExistingToolApprovalRequest, type DevelopmentTaskToolAuthorization } from "./DevelopmentExecutionAdapter"

type RegisteredExecution =
	| { status: "active"; state: DevelopmentExecutionState; taskId: string }
	| { status: "revoked"; reason: string }

/**
 * Binds approved BF2B work to exact Cline conversation IDs.
 * Revoked conversations remain explicitly denied until their host confirms termination.
 */
export class DevelopmentExecutionSessionBridge {
	private readonly sessions = new Map<string, RegisteredExecution>()

	register(conversationId: string, state: DevelopmentExecutionState, taskId: string): void {
		const id = conversationId.trim()
		if (!id || id.length > 256) throw new Error("Invalid Cline conversation id")
		if (state.approval !== "approved" || state.status !== "running") throw new Error("Only an approved, running BF2B execution can be bound to a Cline conversation")
		const task = state.tasks.find((item) => item.id === taskId)
		if (!task || task.status !== "running") throw new Error("The bound BF2B task must be running")
		const existing = this.sessions.get(id)
		if (existing?.status === "revoked") throw new Error("This Cline conversation binding was revoked")
		if (existing) throw new Error("A BF2B execution is already bound to this Cline conversation")
		this.sessions.set(id, { status: "active", state, taskId })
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
		this.sessions.set(id, { status: "active", state, taskId })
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
		const result = await authorizeDevelopmentTaskToolCall(
			binding.state,
			{ taskId: binding.taskId, approvedPlanFingerprint: binding.state.planFingerprint, request },
			approvalPort,
		)
		return { managed: true, ...result }
	}
}
