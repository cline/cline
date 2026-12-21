import * as fs from "node:fs/promises"
import * as os from "node:os"
import * as path from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { approveDevelopmentExecution, createDevelopmentExecutionState, startDevelopmentExecutionTask } from "../DevelopmentExecution"
import { DevelopmentExecutionSessionBridge } from "../DevelopmentExecutionSessionBridge"
import type { ExistingToolApprovalRequest } from "../DevelopmentExecutionAdapter"

function runningState(fingerprint = "plan-1") {
	return startDevelopmentExecutionTask(
		approveDevelopmentExecution(createDevelopmentExecutionState(fingerprint, [{ id: "task-1" }]), fingerprint),
		"task-1",
		fingerprint,
	)
}
const request: ExistingToolApprovalRequest = { toolCallId: "call-1", toolName: "editor", input: { path: "src/a.ts" } }
const approval = { requestToolApproval: async (_request: ExistingToolApprovalRequest) => ({ approved: true }) }

describe("DevelopmentExecutionSessionBridge", () => {
	let workspaceRoot: string
	beforeEach(async () => {
		workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), "bf2b-execution-scope-"))
	})
	afterEach(async () => {
		await fs.rm(workspaceRoot, { recursive: true, force: true })
	})
	function bind(bridge: DevelopmentExecutionSessionBridge, conversationId = "conversation-a", state = runningState(), approvedPaths = ["src/a.ts"]) {
		bridge.register(conversationId, state, "task-1", workspaceRoot, approvedPaths)
	}

	function authorize(
		bridge: DevelopmentExecutionSessionBridge,
		conversationId: string,
		toolRequest: typeof request,
		port = approval,
	) {
		return bridge.authorizeToolCall(conversationId, toolRequest, port, workspaceRoot)
	}

	it("does not manage conversations that were never explicitly bound", async () => {
		const bridge = new DevelopmentExecutionSessionBridge()
		expect(await authorize(bridge, "conversation-a", request, approval)).toEqual({ managed: false })
	})

	it("requires an explicit non-empty workspace-relative file scope", () => {
		const bridge = new DevelopmentExecutionSessionBridge()
		expect(() => bridge.register("conversation-a", runningState(), "task-1", workspaceRoot, [])).toThrow("explicit file scope")
		expect(() => bridge.register("conversation-a", runningState(), "task-1", workspaceRoot, ["../secret.txt"])).toThrow("traversal")
	})

	it("binds only approved running tasks and rejects duplicate bindings", () => {
		const bridge = new DevelopmentExecutionSessionBridge()
		const state = runningState()
		bind(bridge, "conversation-a", state)
		expect(() => bind(bridge, "conversation-a", state)).toThrow("already bound")
		expect(() => bridge.register("conversation-b", createDevelopmentExecutionState("p", [{ id: "x" }]), "x", workspaceRoot, ["src/a.ts"])).toThrow("approved, running")
	})

	it("uses the exact conversation binding and preserves native Cline denial", async () => {
		const bridge = new DevelopmentExecutionSessionBridge()
		bind(bridge)
		let calls = 0
		const result = await authorize(bridge, "conversation-a", request, {
			requestToolApproval: async (received) => {
				calls++
				expect(received).toEqual(request)
				return { approved: false, reason: "Rejected by user" }
			},
		})
		expect(calls).toBe(1)
		expect(result).toEqual({ managed: true, authorized: false, reason: "Rejected by user" })
	})

	it("denies tool calls if the active workspace root changes after scope approval", async () => {
		const bridge = new DevelopmentExecutionSessionBridge()
		bind(bridge)
		let calls = 0
		const result = await bridge.authorizeToolCall("conversation-a", request, {
			requestToolApproval: async () => { calls++; return { approved: true } },
		}, path.join(workspaceRoot, "different-workspace"))
		expect(result).toMatchObject({ managed: true, authorized: false, reason: expect.stringContaining("workspace authorization") })
		expect(calls).toBe(0)
	})

	it("denies read_files absolute paths outside the bound workspace before native approval", async () => {
		const bridge = new DevelopmentExecutionSessionBridge()
		bind(bridge)
		let calls = 0
		const outsidePath = path.join(path.dirname(workspaceRoot), "bf2b-private-read.txt")
		const result = await authorize(bridge, "conversation-a", {
			toolCallId: "read-outside", toolName: "read_files", input: { path: outsidePath },
		}, { requestToolApproval: async () => { calls++; return { approved: true } } })
		expect(result).toMatchObject({ managed: true, authorized: false, reason: expect.stringContaining("outside the approved workspace") })
		expect(calls).toBe(0)
	})

	it("allows read_files inside the workspace and Cline virtual cache paths", async () => {
		const bridge = new DevelopmentExecutionSessionBridge()
		bind(bridge)
		for (const filePath of ["src/a.ts", path.join(workspaceRoot, "src", "a.ts"), "cline://cache/result-1"]) {
			const result = await authorize(bridge, "conversation-a", {
				toolCallId: "read-inside-" + filePath, toolName: "read_files", input: { path: filePath },
			}, approval)
			expect(result).toMatchObject({ managed: true, authorized: true })
		}
	})

	it("denies shell commands and opaque tools before native Cline approval", async () => {
		const bridge = new DevelopmentExecutionSessionBridge()
		bind(bridge)
		for (const toolName of ["run_commands", "skills", "unknown_tool"]) {
			let calls = 0
			const result = await authorize(bridge, "conversation-a", {
				toolCallId: "blocked-" + toolName,
				toolName,
				input: { command: "echo unsafe" },
			}, { requestToolApproval: async () => { calls++; return { approved: true } } })
			expect(result).toMatchObject({ managed: true, authorized: false, reason: expect.stringContaining("side-effecting tool") })
			expect(calls).toBe(0)
		}
	})

	it("denies a late native approval after cancellation revokes the binding", async () => {
		const bridge = new DevelopmentExecutionSessionBridge()
		bind(bridge)
		let resolveApproval!: (decision: { approved: boolean }) => void
		let markApprovalPending!: () => void
		const approvalEntered = new Promise<void>((resolve) => {
			markApprovalPending = resolve
		})
		const pendingApproval = new Promise<{ approved: boolean }>((resolve) => {
			resolveApproval = resolve
		})
		const pendingAuthorization = authorize(bridge, "conversation-a", request, {
			requestToolApproval: async () => {
				markApprovalPending()
				return pendingApproval
			},
		})
		await approvalEntered
		bridge.cancel("conversation-a")
		resolveApproval({ approved: true })
		expect(await pendingAuthorization).toMatchObject({
			managed: true,
			authorized: false,
			reason: expect.stringContaining("revoked during tool approval"),
		})
	})

	it("denies a request whose conversation id differs from its binding", async () => {
		const bridge = new DevelopmentExecutionSessionBridge()
		bind(bridge)
		let calls = 0
		const result = await bridge.authorizeToolCall("conversation-a", {
			...request, conversationId: "conversation-b",
		}, { requestToolApproval: async () => { calls++; return { approved: true } } }, workspaceRoot)
		expect(result).toMatchObject({ managed: true, authorized: false, reason: expect.stringContaining("conversation mismatch") })
		expect(calls).toBe(0)
	})

	it("revalidates symlink targets after native approval", async () => {
		const bridge = new DevelopmentExecutionSessionBridge()
		const src = path.join(workspaceRoot, "src")
		const inside = path.join(src, "inside.ts")
		const link = path.join(src, "link.ts")
		const outside = path.join(path.dirname(workspaceRoot), `bf2b-outside-after-approval-${path.basename(workspaceRoot)}.ts`)
		await fs.mkdir(src, { recursive: true })
		await fs.writeFile(inside, "inside", "utf8")
		await fs.writeFile(outside, "outside", "utf8")
		await fs.symlink(inside, link)
		bind(bridge, "conversation-a", runningState(), ["src/inside.ts"])
		const result = await authorize(bridge, "conversation-a", { ...request, input: { path: "src/link.ts" } }, {
			requestToolApproval: async () => {
				await fs.unlink(link)
				await fs.symlink(outside, link)
				return { approved: true }
			},
		})
		expect(result).toMatchObject({ managed: true, authorized: false, reason: expect.stringContaining("revalidation failed closed") })
		await fs.rm(outside, { force: true })
	})

	it("denies an editor path outside the approved scope before native Cline approval", async () => {
		const bridge = new DevelopmentExecutionSessionBridge()
		bind(bridge)
		let calls = 0
		const result = await authorize(bridge, "conversation-a", {
			...request, input: { path: "src/other.ts" },
		}, { requestToolApproval: async () => { calls++; return { approved: true } } })
		expect(result).toMatchObject({ managed: true, authorized: false, reason: expect.stringContaining("file-scope") })
		expect(calls).toBe(0)
	})

	it("denies editor traversal and absolute paths outside the workspace before native approval", async () => {
		const bridge = new DevelopmentExecutionSessionBridge()
		bind(bridge)
		for (const filePath of ["../outside.ts", path.join(workspaceRoot, "..", "outside.ts")]) {
			let calls = 0
			const result = await authorize(bridge, "conversation-a", { ...request, input: { path: filePath } }, {
				requestToolApproval: async () => { calls++; return { approved: true } },
			})
			expect(result).toMatchObject({ managed: true, authorized: false })
			expect(calls).toBe(0)
		}
	})

	it("denies an in-workspace symlink that resolves outside the workspace", async () => {
		const bridge = new DevelopmentExecutionSessionBridge()
		const outsidePath = path.join(path.dirname(workspaceRoot), `bf2b-outside-${path.basename(workspaceRoot)}.ts`)
		await fs.writeFile(outsidePath, "outside", "utf8")
		await fs.mkdir(path.join(workspaceRoot, "src"), { recursive: true })
		try {
			await fs.symlink(outsidePath, path.join(workspaceRoot, "src", "escape.ts"))
		} catch {
			await fs.rm(outsidePath, { force: true })
			return
		}
		bind(bridge, "conversation-a", runningState(), ["src/escape.ts"])
		let calls = 0
		const result = await authorize(bridge, "conversation-a", {
			...request, input: { path: "src/escape.ts" },
		}, { requestToolApproval: async () => { calls++; return { approved: true } } })
		expect(result).toMatchObject({ managed: true, authorized: false })
		expect(calls).toBe(0)
		await fs.rm(outsidePath, { force: true })
	})

	it("checks every file in a multi-file apply_patch before native approval", async () => {
		const bridge = new DevelopmentExecutionSessionBridge()
		bind(bridge, "conversation-a", runningState(), ["src/a.ts"])
		const patch = [
			"*** Begin Patch",
			"*** Add File: src/a.ts",
			"+one",
			"*** Add File: src/b.ts",
			"+two",
			"*** End Patch",
		].join("\n")
		let calls = 0
		const result = await authorize(bridge, "conversation-a", {
			toolCallId: "patch-1", toolName: "apply_patch", input: { input: patch },
		}, { requestToolApproval: async () => { calls++; return { approved: true } } })
		expect(result).toMatchObject({ managed: true, authorized: false })
		expect(calls).toBe(0)
	})

	it("checks both source and destination of apply_patch moves", async () => {
		const bridge = new DevelopmentExecutionSessionBridge()
		await fs.mkdir(path.join(workspaceRoot, "src"), { recursive: true })
		await fs.writeFile(path.join(workspaceRoot, "src", "old.ts"), "old\n", "utf8")
		bind(bridge, "conversation-a", runningState(), ["src/old.ts"])
		const patch = [
			"*** Begin Patch",
			"*** Update File: src/old.ts",
			"*** Move to: src/new.ts",
			"@@",
			"-old",
			"+new",
			"*** End Patch",
		].join("\n")
		let calls = 0
		const result = await authorize(bridge, "conversation-a", {
			toolCallId: "patch-move", toolName: "apply_patch", input: { input: patch },
		}, { requestToolApproval: async () => { calls++; return { approved: true } } })
		expect(result).toMatchObject({ managed: true, authorized: false })
		expect(calls).toBe(0)
	})

	it("allows an in-scope editor change only after native Cline approval", async () => {
		const bridge = new DevelopmentExecutionSessionBridge()
		bind(bridge)
		const result = await authorize(bridge, "conversation-a", request, approval)
		expect(result).toEqual({ managed: true, authorized: true })
	})

	it("does not let another conversation inherit the binding", async () => {
		const bridge = new DevelopmentExecutionSessionBridge()
		bind(bridge)
		expect(await authorize(bridge, "conversation-b", request, approval)).toEqual({ managed: false })
	})

	it("fails closed after a plan fingerprint change revokes the binding", async () => {
		const bridge = new DevelopmentExecutionSessionBridge()
		bind(bridge)
		expect(() => bridge.update("conversation-a", runningState("plan-2"), "task-1")).toThrow("fingerprint changed")
		expect(await authorize(bridge, "conversation-a", request, approval)).toMatchObject({ managed: true, authorized: false })
		expect(() => bind(bridge)).toThrow("revoked")
	})

	it("fails closed when the task is no longer running", async () => {
		const bridge = new DevelopmentExecutionSessionBridge()
		bind(bridge)
		const approved = approveDevelopmentExecution(createDevelopmentExecutionState("plan-1", [{ id: "task-1" }]), "plan-1")
		expect(() => bridge.update("conversation-a", approved, "task-1")).toThrow("no longer")
		expect(await authorize(bridge, "conversation-a", request, approval)).toMatchObject({ managed: true, authorized: false })
	})

	it("keeps cleared individual and global bindings revoked", async () => {
		const bridge = new DevelopmentExecutionSessionBridge()
		bind(bridge)
		bridge.clear("conversation-a")
		expect(await authorize(bridge, "conversation-a", request, approval)).toMatchObject({ managed: true, authorized: false })
		bind(bridge, "conversation-b")
		bridge.clearAll()
		expect(await authorize(bridge, "conversation-b", request, approval)).toMatchObject({ managed: true, authorized: false })
	})

	it("records observed changed paths only inside approved scope and preserves them after finish", () => {
		const bridge = new DevelopmentExecutionSessionBridge()
		bind(bridge)
		bridge.recordAppliedPaths("conversation-a", ["src/a.ts"])
		expect(bridge.getAppliedPaths("conversation-a")).toEqual(["src/a.ts"])
		const terminal = bridge.finish("conversation-a", { success: true })
		expect(terminal?.status).toBe("completed")
		expect(bridge.getAppliedPaths("conversation-a")).toEqual(["src/a.ts"])
		bridge.forgetTerminatedConversation("conversation-a")
		expect(bridge.getAppliedPaths("conversation-a")).toEqual([])
	})

	it("preserves observed out-of-scope changes and revokes the binding", () => {
		const bridge = new DevelopmentExecutionSessionBridge()
		bind(bridge)
		expect(() => bridge.recordAppliedPaths("conversation-a", ["src/other.ts"])).toThrow("scope")
		expect(bridge.hasBinding("conversation-a")).toBe(true)
		expect(bridge.getAppliedPaths("conversation-a")).toEqual(["src/other.ts"])
	})

	it("records a Cline-confirmed success and revokes subsequent tool calls", async () => {
		const bridge = new DevelopmentExecutionSessionBridge()
		bind(bridge)
		const terminal = bridge.finish("conversation-a", { success: true })
		expect(terminal?.status).toBe("completed")
		expect(terminal?.tasks[0].status).toBe("succeeded")
		expect(await authorize(bridge, "conversation-a", request, approval)).toMatchObject({ managed: true, authorized: false })
		expect(bridge.getTerminalState("conversation-a")).toEqual(terminal)
	})

	it("records explicit cancellation as cancelled and revokes tool access", async () => {
		const bridge = new DevelopmentExecutionSessionBridge()
		bind(bridge)
		const terminal = bridge.cancel("conversation-a")
		expect(terminal?.status).toBe("cancelled")
		expect(terminal?.tasks[0].status).toBe("cancelled")
		expect(await authorize(bridge, "conversation-a", request, approval)).toMatchObject({ managed: true, authorized: false })
	})

	it("returns to unmanaged only after the host confirms conversation termination", async () => {
		const bridge = new DevelopmentExecutionSessionBridge()
		bind(bridge)
		bridge.clear("conversation-a")
		bridge.forgetTerminatedConversation("conversation-a")
		expect(await authorize(bridge, "conversation-a", request, approval)).toEqual({ managed: false })
	})
})
