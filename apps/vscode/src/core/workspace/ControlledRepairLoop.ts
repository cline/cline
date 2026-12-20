import { assertDebuggingProposalApproved, type DebuggingProposal } from "./DebuggingEvidence"

export type RepairCheckStatus = "passed" | "failed" | "skipped" | "not_run" | "cancelled"
export type RepairLoopStatus = "ready" | "running" | "review_required" | "succeeded" | "stopped"

export interface RepairValidationCheck {
	id: string
	status: RepairCheckStatus
	detail?: string
	command?: string
	exitCode?: number
	durationMs?: number
}

export interface RepairAttemptResult {
	attempt: number
	changedPaths: string[]
	diffReference: string
	checkpointReference?: string
	checks: RepairValidationCheck[]
	scopeDrift: boolean
}

export interface ControlledRepairLoop {
	planFingerprint: string
	approvedPaths: string[]
	requiredCheckIds: string[]
	maxAttempts: number
	attempts: RepairAttemptResult[]
	status: RepairLoopStatus
	cancelRequested: boolean
	lastFailureReviewed: boolean
}

export interface ControlledRepairOptions {
	maxAttempts?: number
	requiredCheckIds?: string[]
}

const DEFAULT_REQUIRED_CHECK_IDS = ["build", "typecheck", "lint", "vscode-compile", "tests"]

function normalizeWorkspaceRelativePath(value: unknown, label: string): string {
	if (typeof value !== "string" || !value.trim() || value.length > 512) throw new Error(`Invalid ${label}`)
	const normalized = value.trim().replace(/\\/g, "/")
	if (normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized) || /[\u0000-\u001f\u007f]/.test(normalized)) {
		throw new Error(`${label} must stay inside the workspace`)
	}
	const segments = normalized.split("/").filter((segment) => segment !== "" && segment !== ".")
	if (segments.includes("..")) throw new Error(`${label} must stay inside the workspace`)
	const result = segments.join("/")
	if (!result) throw new Error(`Invalid ${label}`)
	return result
}

/** Creates a bounded repair ledger; it does not edit files or execute commands. */
export function createControlledRepairLoop(
	planFingerprint: string,
	proposal: DebuggingProposal,
	options: ControlledRepairOptions = {},
): ControlledRepairLoop {
	assertDebuggingProposalApproved(proposal, planFingerprint)
	const approvedPaths = proposal.proposedPaths
	const fingerprint = planFingerprint.trim()
	if (!fingerprint || fingerprint.length > 256) throw new Error("Invalid repair plan fingerprint")
	if (!Array.isArray(approvedPaths) || approvedPaths.length === 0) throw new Error("Repair scope must contain approved paths")
	const paths = [...new Set(approvedPaths.map((path) => normalizeWorkspaceRelativePath(path, "approved repair path")))]
	const requestedChecks = options.requiredCheckIds ?? DEFAULT_REQUIRED_CHECK_IDS
	if (!Array.isArray(requestedChecks) || requestedChecks.length === 0 || requestedChecks.length > 20) {
		throw new Error("Repair loop must define between 1 and 20 required validation checks")
	}
	const requiredCheckIds = [...new Set(requestedChecks.map((id) => {
		if (typeof id !== "string" || !id.trim() || id.length > 128) throw new Error("Invalid required validation check id")
		return id.trim()
	}))]
	if (requiredCheckIds.length !== requestedChecks.length) throw new Error("Required validation check ids must be unique")
	const requestedAttempts = options.maxAttempts ?? 1
	const maxAttempts = typeof requestedAttempts === "number" && Number.isFinite(requestedAttempts)
		? Math.max(1, Math.min(3, Math.floor(requestedAttempts)))
		: 1
	return { planFingerprint: fingerprint, approvedPaths: paths, requiredCheckIds, maxAttempts, attempts: [], status: "ready", cancelRequested: false, lastFailureReviewed: true }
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
	if (loop.approvedPaths.length !== proposal.proposedPaths.length || loop.approvedPaths.some((filePath, index) => filePath !== proposal.proposedPaths[index])) throw new Error("Repair loop scope does not match the approved debugging proposal")
	if (loop.cancelRequested || loop.status === "stopped" || loop.status === "succeeded") throw new Error("Repair loop is not active")
	if (loop.status === "running") throw new Error("A repair attempt is already running")
	if (loop.attempts.length >= loop.maxAttempts) return { ...loop, status: "stopped" }
	if (loop.status === "review_required" && !previousFailureReviewed) throw new Error("User review is required before another repair attempt")
	return { ...loop, status: "running", lastFailureReviewed: previousFailureReviewed }
}

/** Records a fresh diff and requires every configured validation check to be reported and pass. */
export function finishControlledRepairAttempt(
	loop: ControlledRepairLoop,
	result: RepairAttemptResult,
): ControlledRepairLoop {
	if (loop.status !== "running" || loop.cancelRequested) throw new Error("No active repair attempt can be completed")
	if (!Number.isSafeInteger(result.attempt) || result.attempt !== loop.attempts.length + 1 || result.attempt > loop.maxAttempts) {
		throw new Error("Invalid repair attempt sequence")
	}
	if (typeof result.diffReference !== "string" || !result.diffReference.trim() || result.diffReference.length > 512) {
		throw new Error("A fresh diff reference is required")
	}
	if (!Array.isArray(result.changedPaths) || result.changedPaths.length === 0 || !Array.isArray(result.checks) || result.checks.length === 0) {
		throw new Error("A repair attempt requires changed paths and validation checks")
	}
	const changedPaths = [...new Set(result.changedPaths.map((path) => normalizeWorkspaceRelativePath(path, "changed repair path")))]
	const scopeDrift = result.scopeDrift === true || changedPaths.some((path) => !loop.approvedPaths.includes(path))
	const seenChecks = new Set<string>()
	const checks: RepairValidationCheck[] = result.checks.map((check): RepairValidationCheck => {
		if (!check || typeof check !== "object" || typeof check.id !== "string" || !check.id.trim() || check.id.length > 128 ||
			!["passed", "failed", "skipped", "not_run", "cancelled"].includes(check.status)) {
			throw new Error("Invalid repair validation result")
		}
		const id = check.id.trim()
		if (seenChecks.has(id)) throw new Error("Duplicate repair validation check id")
		seenChecks.add(id)
		if (check.command !== undefined && (typeof check.command !== "string" || !check.command.trim() || check.command.length > 1000)) throw new Error("Invalid validation command")
		if (check.exitCode !== undefined && (!Number.isSafeInteger(check.exitCode) || Math.abs(check.exitCode) > 2147483647)) throw new Error("Invalid validation exit code")
		if (check.durationMs !== undefined && (typeof check.durationMs !== "number" || !Number.isFinite(check.durationMs) || check.durationMs < 0 || check.durationMs > 86400000)) throw new Error("Invalid validation duration")
		return { ...check, id, detail: typeof check.detail === "string" ? check.detail.slice(0, 1000) : undefined, command: typeof check.command === "string" ? check.command.trim() : undefined }
	})
	for (const id of loop.requiredCheckIds) {
		if (!seenChecks.has(id)) checks.push({ id, status: "not_run", detail: "Required validation check was not reported." })
	}
	if (result.checkpointReference !== undefined && (typeof result.checkpointReference !== "string" || !result.checkpointReference.trim() || result.checkpointReference.length > 512)) throw new Error("Invalid checkpoint reference")
	const attempt: RepairAttemptResult = { ...result, checkpointReference: result.checkpointReference?.trim(), changedPaths, checks, scopeDrift }
	const attempts = [...loop.attempts, attempt]
	if (scopeDrift || checks.some((check) => check.status === "cancelled")) {
		return { ...loop, attempts, status: "stopped", cancelRequested: checks.some((check) => check.status === "cancelled") }
	}
	if (checks.every((check) => check.status === "passed" && typeof check.command === "string" && check.command.trim().length > 0 && check.exitCode === 0)) return { ...loop, attempts, status: "succeeded" }
	return { ...loop, attempts, status: "review_required", lastFailureReviewed: false }
}

/**
 * Completes an attempt using only paths observed by the approved execution session bridge.
 * The plan fingerprint binds that evidence to the same approved repair plan; diff and
 * validation evidence remain independently required and are never synthesized here.
 */
export interface ObservedRepairEditEvidence {
	planFingerprint: string
	appliedPaths: readonly string[]
}

export function finishControlledRepairAttemptFromObservedPaths(
	loop: ControlledRepairLoop,
	result: Omit<RepairAttemptResult, "changedPaths">,
	evidence: ObservedRepairEditEvidence,
): ControlledRepairLoop {
	if (typeof evidence?.planFingerprint !== "string" || evidence.planFingerprint !== loop.planFingerprint) {
		throw new Error("Observed edit evidence belongs to a different repair plan")
	}
	if (!Array.isArray(evidence.appliedPaths) || evidence.appliedPaths.length === 0) {
		throw new Error("Observed applied paths are required to complete a repair attempt")
	}
	return finishControlledRepairAttempt(loop, { ...result, changedPaths: [...evidence.appliedPaths] })
}

/** Cancellation prevents any subsequent attempt; it does not imply an in-flight patch was reverted. */
export function cancelControlledRepairLoop(loop: ControlledRepairLoop): ControlledRepairLoop {
	if (loop.status === "succeeded" || loop.status === "stopped") throw new Error("Repair loop is already terminal")
	return { ...loop, status: "stopped", cancelRequested: true }
}
