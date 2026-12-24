export type ExecutionApproval = "pending" | "approved" | "rejected"
export type ExecutionStatus = "awaiting_approval" | "ready" | "running" | "cancelling" | "completed" | "partially_completed" | "failed" | "cancelled"
export type ExecutionTaskStatus = "pending" | "running" | "succeeded" | "failed" | "blocked" | "cancelled"

export interface ExecutionTaskDefinition {
	id: string
	dependsOn?: string[]
}

export interface ExecutionTaskState {
	id: string
	dependsOn: string[]
	status: ExecutionTaskStatus
	error?: string
}

export interface DevelopmentExecutionState {
	planFingerprint: string
	approval: ExecutionApproval
	status: ExecutionStatus
	cancelRequested: boolean
	tasks: ExecutionTaskState[]
}

const MAX_TASKS = 100
const MAX_ID_LENGTH = 128

function normalizeId(value: string, label: string): string {
	const id = value.trim()
	if (!id || id.length > MAX_ID_LENGTH) throw new Error(`Invalid ${label}`)
	return id
}

function hasDependencyCycle(tasks: ExecutionTaskState[]): boolean {
	const byId = new Map(tasks.map((task) => [task.id, task]))
	const visiting = new Set<string>()
	const visited = new Set<string>()
	const visit = (id: string): boolean => {
		if (visiting.has(id)) return true
		if (visited.has(id)) return false
		visiting.add(id)
		for (const dependency of byId.get(id)?.dependsOn ?? []) {
			if (visit(dependency)) return true
		}
		visiting.delete(id)
		visited.add(id)
		return false
	}
	return tasks.some((task) => visit(task.id))
}

function aggregateStatus(state: DevelopmentExecutionState): ExecutionStatus {
	if (state.cancelRequested) {
		return state.tasks.some((task) => task.status === "running") ? "cancelling" : "cancelled"
	}
	const unfinished = state.tasks.some((task) => task.status === "pending" || task.status === "running")
	if (unfinished) return state.tasks.some((task) => task.status === "running") ? "running" : "ready"
	const succeeded = state.tasks.some((task) => task.status === "succeeded")
	const failed = state.tasks.some((task) => task.status === "failed" || task.status === "blocked")
	if (failed && succeeded) return "partially_completed"
	if (failed) return "failed"
	return "completed"
}

/** Creates a deterministic execution ledger. It does not dispatch tools or edit files. */
export function createDevelopmentExecutionState(
	planFingerprint: string,
	definitions: ExecutionTaskDefinition[],
): DevelopmentExecutionState {
	const fingerprint = normalizeId(planFingerprint, "plan fingerprint")
	if (!Array.isArray(definitions) || definitions.length === 0 || definitions.length > MAX_TASKS) {
		throw new Error("Execution plan must contain between 1 and 100 tasks")
	}
	const tasks = definitions.map((definition) => ({
		id: normalizeId(definition.id, "task id"),
		dependsOn: [...new Set((definition.dependsOn ?? []).map((id) => normalizeId(id, "dependency id")))],
		status: "pending" as const,
	}))
	const ids = new Set(tasks.map((task) => task.id))
	if (ids.size !== tasks.length) throw new Error("Duplicate task id")
	for (const task of tasks) {
		if (task.dependsOn.includes(task.id)) throw new Error("Task cannot depend on itself")
		if (task.dependsOn.some((id) => !ids.has(id))) throw new Error(`Unknown dependency for task ${task.id}`)
	}
	if (hasDependencyCycle(tasks)) throw new Error("Execution plan contains a dependency cycle")
	return {
		planFingerprint: fingerprint,
		approval: "pending",
		status: "awaiting_approval",
		cancelRequested: false,
		tasks,
	}
}

function assertFingerprint(state: DevelopmentExecutionState, fingerprint: string): void {
	if (fingerprint !== state.planFingerprint) throw new Error("Approval does not match the current plan")
}

export function approveDevelopmentExecution(
	state: DevelopmentExecutionState,
	planFingerprint: string,
): DevelopmentExecutionState {
	assertFingerprint(state, planFingerprint)
	if (state.approval !== "pending" || state.status !== "awaiting_approval") throw new Error("Execution is not awaiting approval")
	return { ...state, approval: "approved", status: "ready" }
}

export function rejectDevelopmentExecution(
	state: DevelopmentExecutionState,
	planFingerprint: string,
): DevelopmentExecutionState {
	assertFingerprint(state, planFingerprint)
	if (state.approval !== "pending" || state.status !== "awaiting_approval") throw new Error("Execution is not awaiting approval")
	return { ...state, approval: "rejected", status: "cancelled", cancelRequested: true,
		tasks: state.tasks.map((task) => ({ ...task, status: "cancelled" })) }
}

/** Marks a task as dispatchable only after explicit approval and successful dependencies. */
export function startDevelopmentExecutionTask(
	state: DevelopmentExecutionState,
	taskId: string,
	approvedPlanFingerprint: string,
): DevelopmentExecutionState {
	assertFingerprint(state, approvedPlanFingerprint)
	if (state.approval !== "approved") throw new Error("Execution requires explicit approval")
	if (state.cancelRequested || state.status === "cancelled" || state.status === "cancelling") throw new Error("Execution is cancelling or cancelled")
	const task = state.tasks.find((item) => item.id === taskId)
	if (!task) throw new Error("Unknown task")
	if (task.status !== "pending") throw new Error("Task is not pending")
	if (task.dependsOn.some((id) => state.tasks.find((item) => item.id === id)?.status !== "succeeded")) {
		throw new Error("Task dependencies are not complete")
	}
	if (state.tasks.some((item) => item.status === "running")) throw new Error("Only one task may run at a time")
	return {
		...state,
		status: "running",
		tasks: state.tasks.map((item) => item.id === taskId ? { ...item, status: "running" } : item),
	}
}

export function finishDevelopmentExecutionTask(
	state: DevelopmentExecutionState,
	taskId: string,
	result: { success: true } | { success: false; error: string },
): DevelopmentExecutionState {
	const task = state.tasks.find((item) => item.id === taskId)
	if (!task || task.status !== "running") throw new Error("Task is not running")
	const nextTasks = state.tasks.map((item) => item.id === taskId
		? result.success
			? { ...item, status: "succeeded" as const, error: undefined }
			: { ...item, status: "failed" as const, error: result.error.slice(0, 1000) }
		: item)
	return { ...state, tasks: nextTasks, status: aggregateStatus({ ...state, tasks: nextTasks }) }
}

/** Records an explicit user cancellation for the currently running task. */
export function cancelDevelopmentExecutionTask(
	state: DevelopmentExecutionState,
	taskId: string,
): DevelopmentExecutionState {
	if (!state.cancelRequested) throw new Error("Execution cancellation was not requested")
	const task = state.tasks.find((item) => item.id === taskId)
	if (!task || task.status !== "running") throw new Error("Task is not running")
	const nextTasks = state.tasks.map((item) => item.id === taskId ? { ...item, status: "cancelled" as const } : item)
	return { ...state, tasks: nextTasks, status: aggregateStatus({ ...state, tasks: nextTasks }) }
}

/** Stops future dispatch immediately; an in-flight task is allowed to report its actual outcome. */
export function requestDevelopmentExecutionCancellation(
	state: DevelopmentExecutionState,
): DevelopmentExecutionState {
	if (["completed", "partially_completed", "failed", "cancelled"].includes(state.status)) {
		throw new Error("Execution is already terminal")
	}
	const nextTasks = state.tasks.map((task) =>
		task.status === "pending" || task.status === "blocked"
			? { ...task, status: "cancelled" as const }
			: task,
	)
	return {
		...state,
		cancelRequested: true,
		tasks: nextTasks,
		status: nextTasks.some((task) => task.status === "running") ? "cancelling" : "cancelled",
	}
}
