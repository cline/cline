import { describe, expect, it } from "bun:test"
import {
	approveDevelopmentExecution,
	createDevelopmentExecutionState,
	startDevelopmentExecutionTask,
} from "../DevelopmentExecution"
import { authorizeDevelopmentTaskToolCall, type ExistingToolApprovalPort, type ExistingToolApprovalRequest } from "../DevelopmentExecutionAdapter"

function runningState() {
	const state = approveDevelopmentExecution(createDevelopmentExecutionState("plan-1", [{ id: "task-1" }]), "plan-1")
	return startDevelopmentExecutionTask(state, "task-1", "plan-1")
}

const request = { toolCallId: "call-1", toolName: "write_to_file", input: { path: "src/a.ts" } }

describe("BF2B execution tool approval adapter", () => {
	it("fails closed when the existing Cline approval port is missing", async () => {
		const result = await authorizeDevelopmentTaskToolCall(runningState(), {
			taskId: "task-1", approvedPlanFingerprint: "plan-1", request,
		})
		expect(result.authorized).toBe(false)
		expect(result.reason).toContain("unavailable")
	})

	it("rejects stale plan approvals before calling Cline", async () => {
		let calls = 0
		const port: ExistingToolApprovalPort = { requestToolApproval: async () => { calls++; return { approved: true } } }
		const result = await authorizeDevelopmentTaskToolCall(runningState(), {
			taskId: "task-1", approvedPlanFingerprint: "plan-old", request,
		}, port)
		expect(result.authorized).toBe(false)
		expect(calls).toBe(0)
	})

	it("rejects tools for tasks that are not running", async () => {
		const state = approveDevelopmentExecution(createDevelopmentExecutionState("plan-1", [{ id: "task-1" }]), "plan-1")
		let calls = 0
		const result = await authorizeDevelopmentTaskToolCall(state, {
			taskId: "task-1", approvedPlanFingerprint: "plan-1", request,
		}, { requestToolApproval: async () => { calls++; return { approved: true } } })
		expect(result.authorized).toBe(false)
		expect(calls).toBe(0)
	})

	it("delegates the exact tool request to Cline and respects denial", async () => {
		let received: ExistingToolApprovalRequest | undefined
		const result = await authorizeDevelopmentTaskToolCall(runningState(), {
			taskId: "task-1", approvedPlanFingerprint: "plan-1", request,
		}, { requestToolApproval: async (value) => { received = value; return { approved: false, reason: "User denied" } } })
		expect(received).toEqual(request)
		expect(result).toEqual({ authorized: false, reason: "User denied" })
	})

	it("allows only an explicit approval from the existing Cline callback", async () => {
		const result = await authorizeDevelopmentTaskToolCall(runningState(), {
			taskId: "task-1", approvedPlanFingerprint: "plan-1", request,
		}, { requestToolApproval: async () => ({ approved: true }) })
		expect(result).toEqual({ authorized: true })
	})

	it("fails closed when the Cline approval callback throws", async () => {
		const result = await authorizeDevelopmentTaskToolCall(runningState(), {
			taskId: "task-1", approvedPlanFingerprint: "plan-1", request,
		}, { requestToolApproval: async () => { throw new Error("failure") } })
		expect(result.authorized).toBe(false)
		expect(result.reason).toContain("failed")
	})
})
