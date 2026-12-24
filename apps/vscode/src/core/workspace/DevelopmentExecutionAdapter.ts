import type { DevelopmentExecutionState } from "./DevelopmentExecution"

export interface ExistingToolApprovalRequest {
	toolCallId: string
	toolName: string
	input: unknown
	iteration?: number
	agentId?: string
	conversationId?: string
}

export interface ExistingToolApprovalDecision {
	approved: boolean
	reason?: string
}

/**
 * Narrow port to the host's existing Cline tool-approval callback.
 * The adapter never implements or overrides Cline's approval policy.
 */
export interface ExistingToolApprovalPort {
	requestToolApproval(request: ExistingToolApprovalRequest): Promise<ExistingToolApprovalDecision>
}

export interface DevelopmentTaskToolAuthorization {
	authorized: boolean
	reason?: string
}

/**
 * Gate a tool call for an already-running, explicitly approved BF2B task.
 *
 * This is deliberately an integration seam: the VS Code host must pass its
 * existing Cline approval callback. Missing callbacks, stale plan fingerprints,
 * unknown tasks, non-running tasks, and callback errors fail closed.
 */
export async function authorizeDevelopmentTaskToolCall(
	state: DevelopmentExecutionState,
	input: {
		taskId: string
		approvedPlanFingerprint: string
		request: ExistingToolApprovalRequest
	},
	approvalPort?: ExistingToolApprovalPort,
): Promise<DevelopmentTaskToolAuthorization> {
	if (state.approval !== "approved") {
		return { authorized: false, reason: "BF2B execution plan is not approved" }
	}
	if (input.approvedPlanFingerprint !== state.planFingerprint) {
		return { authorized: false, reason: "BF2B execution approval is stale" }
	}
	const task = state.tasks.find((item) => item.id === input.taskId)
	if (!task || task.status !== "running") {
		return { authorized: false, reason: "BF2B task is not running" }
	}
	if (!approvalPort || typeof approvalPort.requestToolApproval !== "function") {
		return { authorized: false, reason: "Existing Cline tool approval callback is unavailable" }
	}
	try {
		const decision = await approvalPort.requestToolApproval(input.request)
		return decision.approved
			? { authorized: true }
			: { authorized: false, reason: decision.reason || "Existing Cline approval denied the tool call" }
	} catch {
		return { authorized: false, reason: "Existing Cline tool approval callback failed" }
	}
}
