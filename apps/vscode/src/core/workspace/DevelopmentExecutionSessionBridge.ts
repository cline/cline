import type { DevelopmentExecutionState } from "./DevelopmentExecution"
import { authorizeDevelopmentTaskToolCall, type ExistingToolApprovalPort, type ExistingToolApprovalRequest, type DevelopmentTaskToolAuthorization } from "./DevelopmentExecutionAdapter"

interface RegisteredExecution {
	state: DevelopmentExecutionState
	taskId: string
}

/** Binds an explicitly approved, running BF2B task to an exact Cline conversation ID. */
export class DevelopmentExecutionSessionBridge {
	private readonly sessions = new Map<string, RegisteredExecution>()

	register(conversationId: string, state: DevelopmentExecutionState, taskId: string): void {
		const id = conversationId.trim()
		if (!id || id.length > 256) throw new Error("Invalid Cline conversation id")
		if (state.approval !== "approved" || state.status !== "running") throw new Error("Only an approved, running BF2B execution can be bound to a Cline conversation")
		const task = state.tasks.find((item) => item.id === taskId)
		if (!task || task.status !== "running") throw new Error("The bound BF2B task must be running")
		if (this.sessions.has(id)) throw new Error("A BF2B execution is already bound to this Cline conversation")
		this.sessions.set(id, { state, taskId })
	}

	update(conversationId: string, state: DevelopmentExecutionState, taskId: string): void {
		const id = conversationId.trim()
		const current = this.sessions.get(id)
		if (!current) throw new Error("No BF2B execution is bound to this Cline conversation")
		if (current.state.planFingerprint !== state.planFingerprint) { this.sessions.delete(id); throw new Error("Plan fingerprint changed; Cline conversation binding was revoked") }
		const task = state.tasks.find((item) => item.id === taskId)
		if (state.approval !== "approved" || state.status !== "running" || !task || task.status !== "running") { this.sessions.delete(id); throw new Error("BF2B execution is no longer in an authorized running state") }
		this.sessions.set(id, { state, taskId })
	}

	clear(conversationId: string): void { this.sessions.delete(conversationId.trim()) }
	clearAll(): void { this.sessions.clear() }

	async authorizeToolCall(conversationId: string, request: ExistingToolApprovalRequest, approvalPort: ExistingToolApprovalPort): Promise<{ managed: false } | ({ managed: true } & DevelopmentTaskToolAuthorization)> {
		const binding = this.sessions.get(conversationId.trim())
		if (!binding) return { managed: false }
		const result = await authorizeDevelopmentTaskToolCall(binding.state, { taskId: binding.taskId, approvedPlanFingerprint: binding.state.planFingerprint, request }, approvalPort)
		return { managed: true, ...result }
	}
}