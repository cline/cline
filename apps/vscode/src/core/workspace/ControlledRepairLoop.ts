import { assertDebuggingProposalApproved, type DebuggingProposal } from "./DebuggingEvidence"

export type RepairCheckStatus = "passed" | "failed" | "skipped" | "not_run" | "cancelled"
export type RepairLoopStatus = "ready" | "running" | "review_required" | "succeeded" | "stopped"

export interface RepairValidationCheck {
	id: string
	status: RepairCheckStatus
	detail?: string
}

export interface RepairAttemptResult {
	attempt: number
	changedPaths: string[]
	diffReference: string
	checks: RepairValidationCheck[]
	scopeDrift: boolean
}

export interface ControlledRepairLoop {
	planFingerprint: string
	approvedPaths: string[]
	maxAttempts: number
	attempts: RepairAttemptResult[]
	status: RepairLoopStatus
	cancelRequested: boolean
	lastFailureReviewed: boolean
}

export interface ControlledRepairOptions {
	maxAttempts?: number
}

/** Creates a bounded repair ledger; it does not edit files or execute commands. */
export function createControlledRepairLoop(
	planFingerprint: string,
	approvedPaths: string[],
	options: ControlledRepairOptions = {},
): ControlledRepairLoop {
	const fingerprint = planFingerprint.trim()
	if (!fingerprint || fingerprint.length > 256) throw new Error("Invalid repair plan fingerprint")
	if (!Array.isArray(approvedPaths) || approvedPaths.length === 0) throw new Error("Repair scope must contain approved paths")
	const paths = [...new Set(approvedPaths.map((path) => {
		if (typeof path !== "string" || !path.trim() || path.length > 512) throw new Error("Invalid approved repair path")
		const normalized = path.replace(/\\/g, "/").trim()
		if (normalized.startsWith("/") || /^[A-Za-z]:\//.test(normalized) || normalized.split("/").includes("..")) throw new Error("Approved repair path must stay inside the workspace")
		return normalized
	}))]
	const requestedAttempts = options.maxAttempts ?? 1
	const maxAttempts = typeof requestedAttempts === "number" && Number.isFinite(requestedAttempts)
		? Math.max(1, Math.min(3, Math.floor(requestedAttempts)))
		: 1
	return { planFingerprint: fingerprint, approvedPaths: paths, maxAttempts, attempts: [], status: "ready", cancelRequested: false, lastFailureReviewed: true }
}

/** Opens exactly one repair attempt after validating proposal approval and current scope. */
export function startControlledRepairAttempt(
	loop: ControlledRepairLoop,
	proposal: DebuggingProposal,
	currentPlanFingerprint: string,
	previousFailureReviewed = false,
): ControlledRepairLoop {
	assertDebuggingProposalApproved(proposal, currentPlanFingerprint)
	if (loop.planFingerprint !== currentPlanFingerprint) throw new Error("Repair loop is stale; review the current plan again")
	if (loop.cancelRequested || loop.status === "stopped" || loop.status === "succeeded") throw new Error("Repair loop is not active")
	if (loop.status === "running") throw new Error("A repair attempt is already running")
	if (loop.attempts.length >= loop.maxAttempts) return { ...loop, status: "stopped" }
	if (loop.status === "review_required" && !previousFailureReviewed) throw new Error("User review is required before another repair attempt")
	return { ...loop, status: "running", lastFailureReviewed: previousFailureReviewed }
}

/** Records a fresh diff and real validation outcomes; missing/skipped checks cannot count as success. */
export function finishControlledRepairAttempt(
	loop: ControlledRepairLoop,
	result: RepairAttemptResult,
): ControlledRepairLoop {
	if (loop.status !== "running" || loop.cancelRequested) throw new Error("No active repair attempt can be completed")
	if (result.attempt !== loop.attempts.length + 1 || result.attempt > loop.maxAttempts) throw new Error("Invalid repair attempt sequence")
	if (!result.diffReference.trim() || result.diffReference.length > 512) throw new Error("A fresh diff reference is required")
	if (!Array.isArray(result.changedPaths) || !Array.isArray(result.checks) || result.checks.length === 0) throw new Error("Fresh changed paths and validation checks are required")
	if (result.changedPaths.some((path) => typeof path !== "string" || !path.trim() || path.length > 512)) throw new Error("Invalid changed path in repair diff")
	const changedPaths = [...new Set(result.changedPaths)]
	const scopeDrift = result.scopeDrift || changedPaths.some((path) => !loop.approvedPaths.includes(path))
	const checks = result.checks.map((check) => {
		if (typeof check.id !== "string" || !check.id.trim() || !["passed", "failed", "skipped", "not_run", "cancelled"].includes(check.status)) throw new Error("Invalid repair validation result")
		return { ...check, detail: check.detail?.slice(0, 1000) }
	})
	const attempt: RepairAttemptResult = { ...result, changedPaths, checks, scopeDrift }
	const attempts = [...loop.attempts, attempt]
	if (scopeDrift || checks.some((check) => check.status === "cancelled")) {
		return { ...loop, attempts, status: "stopped", cancelRequested: checks.some((check) => check.status === "cancelled") }
	}
	if (checks.every((check) => check.status === "passed")) return { ...loop, attempts, status: "succeeded" }
	return { ...loop, attempts, status: "review_required", lastFailureReviewed: false }
}

/** Cancellation prevents any subsequent attempt; it does not imply an in-flight patch was reverted. */
export function cancelControlledRepairLoop(loop: ControlledRepairLoop): ControlledRepairLoop {
	if (loop.status === "succeeded" || loop.status === "stopped") throw new Error("Repair loop is already terminal")
	return { ...loop, status: "stopped", cancelRequested: true }
}
