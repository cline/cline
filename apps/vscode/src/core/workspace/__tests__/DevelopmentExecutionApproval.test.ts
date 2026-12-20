import { describe, expect, it } from "bun:test"
import * as path from "node:path"
import type { ExistingToolApprovalRequest } from "../DevelopmentExecutionAdapter"
import { approveDevelopmentExecution, createDevelopmentExecutionState, startDevelopmentExecutionTask } from "../DevelopmentExecution"
import { DevelopmentExecutionSessionBridge } from "../DevelopmentExecutionSessionBridge"
import { routeDevelopmentExecutionToolApproval } from "../DevelopmentExecutionApproval"

function runningBridge(): DevelopmentExecutionSessionBridge {
	const bridge = new DevelopmentExecutionSessionBridge()
	const initial = createDevelopmentExecutionState("plan-v1", [{ id: "task-1" }])
	const approved = approveDevelopmentExecution(initial, "plan-v1")
	const running = startDevelopmentExecutionTask(approved, "task-1", "plan-v1")
	bridge.register("conversation-1", running, "task-1", process.cwd(), ["src/index.ts"])
	return bridge
}

const request: ExistingToolApprovalRequest & { conversationId: string; workspaceRoot: string } = {
	conversationId: "conversation-1",
	workspaceRoot: process.cwd(),
	toolCallId: "call-1",
	toolName: "read_file",
	input: { path: "src/index.ts" },
}

describe("DevelopmentExecutionApproval", () => {
	it("keeps unbound conversations on the existing Cline approval path", async () => {
		const bridge = new DevelopmentExecutionSessionBridge()
		let calls = 0
		const result = await routeDevelopmentExecutionToolApproval(bridge, request, async () => {
			calls += 1
			return { approved: true }
		})
		expect(result).toEqual({ approved: true })
		expect(calls).toBe(1)
	})

	it("routes a bound conversation through the bridge and invokes native approval once", async () => {
		const bridge = runningBridge()
		let calls = 0
		const result = await routeDevelopmentExecutionToolApproval(bridge, request, async () => {
			calls += 1
			return { approved: true }
		})
		expect(result).toEqual({ approved: true })
		expect(calls).toBe(1)
	})

	it("preserves a native Cline denial for a bound conversation", async () => {
		const bridge = runningBridge()
		const result = await routeDevelopmentExecutionToolApproval(bridge, request, async () => ({
			approved: false,
			reason: "Rejected in Cline",
		}))
		expect(result).toEqual({ approved: false, reason: "Rejected in Cline" })
	})

	it("fails closed for a bound conversation when native approval throws", async () => {
		const bridge = runningBridge()
		const result = await routeDevelopmentExecutionToolApproval(bridge, request, async () => {
			throw new Error("approval UI unavailable")
		})
		expect(result.approved).toBe(false)
	})
})
