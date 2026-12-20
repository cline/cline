import { describe, expect, it } from "bun:test"
import {
	approveDevelopmentExecution,
	cancelDevelopmentExecutionTask,
	createDevelopmentExecutionState,
	finishDevelopmentExecutionTask,
	rejectDevelopmentExecution,
	requestDevelopmentExecutionCancellation,
	startDevelopmentExecutionTask,
} from "../DevelopmentExecution"

describe("BF2B controlled development execution ledger", () => {
	it("requires explicit approval bound to the exact plan fingerprint", () => {
		const initial = createDevelopmentExecutionState("plan-v1", [{ id: "inspect" }])
		expect(initial.status).toBe("awaiting_approval")
		expect(() => approveDevelopmentExecution(initial, "stale-plan")).toThrow("does not match")
		expect(() => startDevelopmentExecutionTask(initial, "inspect", "plan-v1")).toThrow("explicit approval")
		const approved = approveDevelopmentExecution(initial, "plan-v1")
		expect(approved.status).toBe("ready")
		expect(approved.approval).toBe("approved")
	})

	it("rejects duplicate, missing, self-referential and cyclic dependencies", () => {
		expect(() => createDevelopmentExecutionState("p", [{ id: "a" }, { id: "a" }])).toThrow("Duplicate")
		expect(() => createDevelopmentExecutionState("p", [{ id: "a", dependsOn: ["missing"] }])).toThrow("Unknown dependency")
		expect(() => createDevelopmentExecutionState("p", [{ id: "a", dependsOn: ["a"] }])).toThrow("itself")
		expect(() => createDevelopmentExecutionState("p", [{ id: "a", dependsOn: ["b"] }, { id: "b", dependsOn: ["a"] }])).toThrow("cycle")
	})

	it("blocks dispatch until dependencies have succeeded", () => {
		const approved = approveDevelopmentExecution(createDevelopmentExecutionState("p", [
			{ id: "first" }, { id: "second", dependsOn: ["first"] },
		]), "p")
		expect(() => startDevelopmentExecutionTask(approved, "second", "p")).toThrow("dependencies")
		const running = startDevelopmentExecutionTask(approved, "first", "p")
		const done = finishDevelopmentExecutionTask(running, "first", { success: true })
		const next = startDevelopmentExecutionTask(done, "second", "p")
		expect(next.tasks.find((task) => task.id === "second")?.status).toBe("running")
	})

	it("allows only one in-flight task and rejects duplicate dispatch", () => {
		const approved = approveDevelopmentExecution(createDevelopmentExecutionState("p", [{ id: "a" }, { id: "b" }]), "p")
		const running = startDevelopmentExecutionTask(approved, "a", "p")
		expect(() => startDevelopmentExecutionTask(running, "b", "p")).toThrow("one task")
		expect(() => startDevelopmentExecutionTask(running, "a", "p")).toThrow("not pending")
	})

	it("records actual failures and bounds the diagnostic text", () => {
		const approved = approveDevelopmentExecution(createDevelopmentExecutionState("p", [{ id: "a" }]), "p")
		const running = startDevelopmentExecutionTask(approved, "a", "p")
		const failed = finishDevelopmentExecutionTask(running, "a", { success: false, error: "x".repeat(1500) })
		expect(failed.status).toBe("failed")
		expect(failed.tasks[0].error).toHaveLength(1000)
	})

	it("preserves partial completion as distinct from total failure", () => {
		let state = approveDevelopmentExecution(createDevelopmentExecutionState("p", [{ id: "a" }, { id: "b" }]), "p")
		state = finishDevelopmentExecutionTask(startDevelopmentExecutionTask(state, "a", "p"), "a", { success: true })
		state = finishDevelopmentExecutionTask(startDevelopmentExecutionTask(state, "b", "p"), "b", { success: false, error: "test failed" })
		expect(state.status).toBe("partially_completed")
	})

	it("cancels pending work immediately but waits for an in-flight task outcome", () => {
		let state = approveDevelopmentExecution(createDevelopmentExecutionState("p", [{ id: "a" }, { id: "b" }]), "p")
		state = startDevelopmentExecutionTask(state, "a", "p")
		state = requestDevelopmentExecutionCancellation(state)
		expect(state.status).toBe("cancelling")
		expect(state.tasks.find((task) => task.id === "b")?.status).toBe("cancelled")
		expect(() => startDevelopmentExecutionTask(state, "b", "p")).toThrow("cancelling")
		state = finishDevelopmentExecutionTask(state, "a", { success: true })
		expect(state.status).toBe("cancelled")
	})

	it("marks an in-flight task cancelled after cancellation is requested", () => {
		let state = approveDevelopmentExecution(createDevelopmentExecutionState("p", [{ id: "a" }, { id: "b" }]), "p")
		state = startDevelopmentExecutionTask(state, "a", "p")
		state = requestDevelopmentExecutionCancellation(state)
		state = cancelDevelopmentExecutionTask(state, "a")
		expect(state.status).toBe("cancelled")
		expect(state.tasks.find((task) => task.id === "a")?.status).toBe("cancelled")
		expect(state.tasks.find((task) => task.id === "b")?.status).toBe("cancelled")
	})

	it("rejects approval and dispatch after terminal rejection", () => {
		const initial = createDevelopmentExecutionState("p", [{ id: "a" }])
		const rejected = rejectDevelopmentExecution(initial, "p")
		expect(rejected.status).toBe("cancelled")
		expect(rejected.approval).toBe("rejected")
		expect(() => startDevelopmentExecutionTask(rejected, "a", "p")).toThrow("explicit approval")
	})

	it("does not mutate the prior state when applying transitions", () => {
		const initial = createDevelopmentExecutionState("p", [{ id: "a" }])
		const approved = approveDevelopmentExecution(initial, "p")
		expect(initial.approval).toBe("pending")
		expect(initial.tasks[0].status).toBe("pending")
		expect(approved.tasks[0].status).toBe("pending")
	})
})
