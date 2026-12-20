import type { DevelopmentExecutionSessionBridge } from "./DevelopmentExecutionSessionBridge"
import type { ExistingToolApprovalDecision, ExistingToolApprovalRequest } from "./DevelopmentExecutionAdapter"

export interface DevelopmentExecutionToolApprovalRequest extends ExistingToolApprovalRequest {
	conversationId: string
}

export type NativeToolApproval = () => Promise<ExistingToolApprovalDecision>

/**
 * Routes bound BF2B conversations through the execution gate while preserving
 * the existing Cline approval callback as the sole source of tool permission.
 * Unbound conversations use the native callback unchanged.
 */
export async function routeDevelopmentExecutionToolApproval(
	bridge: DevelopmentExecutionSessionBridge,
	request: DevelopmentExecutionToolApprovalRequest,
	nativeApproval: NativeToolApproval,
): Promise<ExistingToolApprovalDecision> {
	const result = await bridge.authorizeToolCall(request.conversationId, request, {
		requestToolApproval: async () => nativeApproval(),
	})
	if (!result.managed) {
		return nativeApproval()
	}
	return result.authorized
		? { approved: true }
		: { approved: false, reason: result.reason ?? "BF2B execution authorization denied the tool call" }
}
