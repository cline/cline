import { describe, expect, it } from "bun:test"
import { approveDevelopmentExecution, createDevelopmentExecutionState, startDevelopmentExecutionTask } from "../DevelopmentExecution"
import { DevelopmentExecutionSessionBridge } from "../DevelopmentExecutionSessionBridge"

function runningState(fingerprint = "plan-1") {
	return startDevelopmentExecutionTask(
		approveDevelopmentExecution(createDevelopmentExecutionState(fingerprint, [{ id: "task-1" }]), fingerprint),
		"task-1",
		fingerprint,
	)
}
const request = { toolCallId: "call-1", toolName: "editor", input: { path: "src/a.ts" } }
const approval = { requestToolApproval: async () => ({ approved: true }) }

describe("DevelopmentExecutionSessionBridge", () => {
	it("does not manage conversations that were never explicitly bound", async () => {
		const bridge = new DevelopmentExecutionSessionBridge()
		expect(await bridge.authorizeToolCall("conversation-a", request, approval)).toEqual({ managed: false })
	})

	it("binds only approved running tasks and rejects duplicate bindings", () => {
		const bridge = new DevelopmentExecutionSessionBridge()
		const state = runningState()
		bridge.register("conversation-a", state, "task-1")
		expect(() => bridge.register("conversation-a", state, "task-1")).toThrow("already bound")
		expect(() => bridge.register("conversation-b", createDevelopmentExecutionState("p", [{ id: "x" }]), "x")).toThrow("approved, running")
	})

	it("uses the exact conversation binding and preserves native Cline denial", async () => {
		const bridge = new DevelopmentExecutionSessionBridge()
		bridge.register("conversation-a", runningState(), "task-1")
		let calls = 0
		const result = await bridge.authorizeToolCall("conversation-a", request, {
			requestToolApproval: async (received) => {
				calls++
				expect(received).toEqual(request)
				return { approved: false, reason: "Rejected by user" }
			},
		})
		expect(calls).toBe(1)
		expect(result).toEqual({ managed: true, authorized: false, reason: "Rejected by user" })
	})

	it("does not let another conversation inherit the binding", async () => {
		const bridge = new DevelopmentExecutionSessionBridge()
		bridge.register("conversation-a", runningState(), "task-1")
		expect(await bridge.authorizeToolCall("conversation-b", request, approval)).toEqual({ managed: false })
	})

	it("fails closed after a plan fingerprint change revokes the binding", async () => {
		const bridge = new DevelopmentExecutionSessionBridge()
		bridge.register("conversation-a", runningState(), "task-1")
		expect(() => bridge.update("conversation-a", runningState("plan-2"), "task-1")).toThrow("fingerprint changed")
		expect(await bridge.authorizeToolCall("conversation-a", request, approval)).toMatchObject({ managed: true, authorized: false })
		expect(() => bridge.register("conversation-a", runningState(), "task-1")).toThrow("revoked")
	})

	it("fails closed when the task is no longer running", async () => {
		const bridge = new DevelopmentExecutionSessionBridge()
		bridge.register("conversation-a", runningState(), "task-1")
		const approved = approveDevelopmentExecution(createDevelopmentExecutionState("plan-1", [{ id: "task-1" }]), "plan-1")
		expect(() => bridge.update("conversation-a", approved, "task-1")).toThrow("no longer")
		expect(await bridge.authorizeToolCall("conversation-a", request, approval)).toMatchObject({ managed: true, authorized: false })
	})

	it("keeps cleared individual and global bindings revoked", async () => {
		const bridge = new DevelopmentExecutionSessionBridge()
		bridge.register("conversation-a", runningState(), "task-1")
		bridge.clear("conversation-a")
		expect(await bridge.authorizeToolCall("conversation-a", request, approval)).toMatchObject({ managed: true, authorized: false })
		bridge.register("conversation-b", runningState(), "task-1")
		bridge.clearAll()
		expect(await bridge.authorizeToolCall("conversation-b", request, approval)).toMatchObject({ managed: true, authorized: false })
	})

	it("records a Cline-confirmed success and revokes subsequent tool calls", async () => {
		const bridge = new DevelopmentExecutionSessionBridge()
		bridge.register("conversation-a", runningState(), "task-1")
		const terminal = bridge.finish("conversation-a", { success: true })
		expect(terminal?.status).toBe("completed")
		expect(terminal?.tasks[0].status).toBe("succeeded")
		expect(await bridge.authorizeToolCall("conversation-a", request, approval)).toMatchObject({ managed: true, authorized: false })
		expect(bridge.getTerminalState("conversation-a")).toEqual(terminal)
	})

	it("records explicit cancellation as cancelled and revokes tool access", async () => {
		const bridge = new DevelopmentExecutionSessionBridge()
		bridge.register("conversation-a", runningState(), "task-1")
		const terminal = bridge.cancel("conversation-a")
		expect(terminal?.status).toBe("cancelled")
		expect(terminal?.tasks[0].status).toBe("cancelled")
		expect(await bridge.authorizeToolCall("conversation-a", request, approval)).toMatchObject({ managed: true, authorized: false })
	})

	it("returns to unmanaged only after the host confirms conversation termination", async () => {
		const bridge = new DevelopmentExecutionSessionBridge()
		bridge.register("conversation-a", runningState(), "task-1")
		bridge.clear("conversation-a")
		bridge.forgetTerminatedConversation("conversation-a")
		expect(await bridge.authorizeToolCall("conversation-a", request, approval)).toEqual({ managed: false })
	})
})
