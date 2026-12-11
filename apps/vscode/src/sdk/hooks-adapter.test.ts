// Hook-execution telemetry only fires when the adapter passes a task id into
// HookFactory.create (StdioHookRunner gates every captureHookExecution on it),
// so these tests pin the id threading at every adapter call site.

import { beforeEach, describe, expect, it, vi } from "vitest"
import { buildAgentHooks } from "./hooks-adapter"

const mocks = vi.hoisted(() => ({
	create: vi.fn(),
}))

vi.mock("@/core/hooks/hook-factory", () => ({
	HookFactory: class {
		create = mocks.create
	},
}))

function makeRunner() {
	return {
		isNoOp: false,
		run: vi.fn(async () => ({ cancel: false, contextModification: "", errorMessage: "" })),
	}
}

const snapshot = {
	conversationId: "conv-1",
	runId: "run-1",
	agentId: "agent-1",
	messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
} as never

const stateManager = { getGlobalSettingsKey: vi.fn(() => true) } as never

describe("hooks-adapter task id threading", () => {
	let runner: ReturnType<typeof makeRunner>

	beforeEach(() => {
		mocks.create.mockReset()
		runner = makeRunner()
		mocks.create.mockResolvedValue(runner)
	})

	it("passes the task id and tool name when creating the PreToolUse runner", async () => {
		const hooks = buildAgentHooks(stateManager)
		await hooks.beforeTool?.({ toolCall: { toolName: "read_file" }, input: { path: "a.ts" }, snapshot } as never)

		expect(mocks.create).toHaveBeenCalledWith("PreToolUse", "conv-1", "read_file")
		expect(runner.run).toHaveBeenCalledWith(expect.objectContaining({ taskId: "conv-1" }))
	})

	it("passes the task id and tool name when creating the PostToolUse runner", async () => {
		const hooks = buildAgentHooks(stateManager)
		await hooks.afterTool?.({
			toolCall: { toolName: "write_file" },
			input: {},
			result: { output: "ok", isError: false },
			durationMs: 5,
			snapshot,
		} as never)

		expect(mocks.create).toHaveBeenCalledWith("PostToolUse", "conv-1", "write_file")
		expect(runner.run).toHaveBeenCalledWith(expect.objectContaining({ taskId: "conv-1" }))
	})

	it("passes the task id when creating the TaskStart and UserPromptSubmit runners", async () => {
		const hooks = buildAgentHooks(stateManager)
		await hooks.beforeRun?.({ snapshot } as never)

		expect(mocks.create).toHaveBeenCalledWith("TaskStart", "conv-1")
		expect(mocks.create).toHaveBeenCalledWith("UserPromptSubmit", "conv-1")
	})

	it("passes the task id when creating the TaskComplete runner", async () => {
		const hooks = buildAgentHooks(stateManager)
		await hooks.afterRun?.({ snapshot, result: { status: "completed", outputText: "done" } } as never)

		expect(mocks.create).toHaveBeenCalledWith("TaskComplete", "conv-1")
	})

	it("passes the task id when creating the TaskCancel runner", async () => {
		const hooks = buildAgentHooks(stateManager)
		await hooks.afterRun?.({ snapshot, result: { status: "aborted", outputText: "" } } as never)

		expect(mocks.create).toHaveBeenCalledWith("TaskCancel", "conv-1")
	})

	it("falls back to the run id when the snapshot has no conversation id", async () => {
		const hooks = buildAgentHooks(stateManager)
		await hooks.beforeTool?.({
			toolCall: { toolName: "read_file" },
			input: {},
			snapshot: { ...(snapshot as object), conversationId: undefined },
		} as never)

		expect(mocks.create).toHaveBeenCalledWith("PreToolUse", "run-1", "read_file")
	})
})

describe("hooks-adapter cancelled hook_status reason", () => {
	let runner: ReturnType<typeof makeRunner>

	beforeEach(() => {
		mocks.create.mockReset()
		runner = makeRunner()
		mocks.create.mockResolvedValue(runner)
	})

	it("includes errorMessage as reason in hook_status when UserPromptSubmit cancels", async () => {
		const taskStartRunner = makeRunner()
		const promptRunner = makeRunner()
		promptRunner.run.mockResolvedValue({
			cancel: true,
			contextModification: "",
			errorMessage: "  [guard] prompt blocked  ",
		})
		mocks.create.mockResolvedValueOnce(taskStartRunner).mockResolvedValueOnce(promptRunner)

		const emitted: { text?: string }[] = []
		const hooks = buildAgentHooks(stateManager, (msg) => emitted.push(msg))
		const res = await hooks.beforeRun?.({ snapshot } as never)

		expect(res).toEqual({ stop: true, reason: "[guard] prompt blocked" })
		const statuses = emitted.map((m) => JSON.parse(m.text ?? "{}"))
		expect(statuses).toContainEqual({
			hookName: "UserPromptSubmit",
			status: "cancelled",
			reason: "[guard] prompt blocked",
		})
	})

	it("falls back to contextModification as reason when cancelling without errorMessage", async () => {
		runner.run.mockResolvedValue({
			cancel: true,
			contextModification: "  blocked by policy  ",
			errorMessage: "   ",
		})

		const emitted: { text?: string }[] = []
		const hooks = buildAgentHooks(stateManager, (msg) => emitted.push(msg))
		await hooks.beforeTool?.({ toolCall: { toolName: "run_cmd" }, input: {}, snapshot } as never)

		const statuses = emitted.map((m) => JSON.parse(m.text ?? "{}"))
		expect(statuses).toContainEqual({
			hookName: "PreToolUse",
			toolName: "run_cmd",
			status: "cancelled",
			reason: "blocked by policy",
		})
	})

	it("includes reason for cancelled PostToolUse and TaskStart hooks", async () => {
		runner.run.mockResolvedValue({
			cancel: true,
			contextModification: "",
			errorMessage: "post-tool denied",
		})

		const emitted: { text?: string }[] = []
		const hooks = buildAgentHooks(stateManager, (msg) => emitted.push(msg))
		await hooks.afterTool?.({
			toolCall: { toolName: "write_file" },
			input: {},
			result: { output: "ok", isError: false },
			durationMs: 1,
			snapshot,
		} as never)

		runner.run.mockResolvedValue({
			cancel: true,
			contextModification: "",
			errorMessage: "task start denied",
		})
		await hooks.beforeRun?.({ snapshot } as never)

		const statuses = emitted.map((m) => JSON.parse(m.text ?? "{}"))
		expect(statuses).toContainEqual({
			hookName: "PostToolUse",
			toolName: "write_file",
			status: "cancelled",
			reason: "post-tool denied",
		})
		expect(statuses).toContainEqual({
			hookName: "TaskStart",
			status: "cancelled",
			reason: "task start denied",
		})
	})

	it("omits reason when hook completes or cancels without a message", async () => {
		runner.run.mockResolvedValueOnce({
			cancel: false,
			contextModification: "extra context",
			errorMessage: "ignored",
		})
		runner.run.mockResolvedValueOnce({
			cancel: true,
			contextModification: "   ",
			errorMessage: "",
		})

		const emitted: { text?: string }[] = []
		const hooks = buildAgentHooks(stateManager, (msg) => emitted.push(msg))
		await hooks.beforeTool?.({ toolCall: { toolName: "read_file" }, input: {}, snapshot } as never)
		await hooks.beforeTool?.({ toolCall: { toolName: "read_file" }, input: {}, snapshot } as never)

		const finalStatuses = emitted.map((m) => JSON.parse(m.text ?? "{}")).filter((s) => s.status !== "running")
		expect(finalStatuses).toEqual([
			{ hookName: "PreToolUse", toolName: "read_file", status: "completed" },
			{ hookName: "PreToolUse", toolName: "read_file", status: "cancelled" },
		])
	})
})
