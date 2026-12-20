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
	requiredCheckIds: string[]
	maxAttempts: number
	attempts: RepairAttemptResult[]
	status: RepairLoopStatus
	cancelRequested: boolean
	lastFailureReviewed: boolean
}

export interface ControlledRepairOptions {
\tmaxAttempts?: number
\trequiredCheckIds?: string[]
}

const DEFAULT_REQUIRED_CHECK_IDS = ["build", "typecheck", "lint", "vscode-compile", "tests"]

function normalizeWorkspaceRelativePath(value: unknown, label: string): string {
\tif (typeof value !== "string" || !value.trim() || value.length > 512) throw new Error(\`Invalid \${label}\`)
\tconst normalized = value.trim().replace(/\\/g, "/")
\tif (normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized) || /[\u0000-\u001f\u007f]/.test(normalized)) {
\t\tthrow new Error(\`\${label} must stay inside the workspace\`)
\t}
\tconst segments = normalized.split("/").filter((segment) => segment !== "" && segment !== ".")
\tif (segments.includes("..")) throw new Error(\`\${label} must stay inside the workspace\`)
\tconst result = segments.join("/")
\tif (!result) throw new Error(\`Invalid \${label}\`)
\treturn result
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
\tconst paths = [...new Set(approvedPaths.map((path) => normalizeWorkspaceRelativePath(path, "approved repair path")))]
\tconst requestedChecks = options.requiredCheckIds ?? DEFAULT_REQUIRED_CHECK_IDS
\tif (!Array.isArray(requestedChecks) || requestedChecks.length === 0 || requestedChecks.length > 20) {
\t\tthrow new Error("Repair loop must define between 1 and 20 required validation checks")
\t}
\tconst requiredCheckIds = [...new Set(requestedChecks.map((id) => {
\t\tif (typeof id !== "string" || !id.trim() || id.length > 128) throw new Error("Invalid required validation check id")
\t\treturn id.trim()
\t}))]
\tif (requiredCheckIds.length !== requestedChecks.length) throw new Error("Required validation check ids must be unique")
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
	if (loop.cancelRequested || loop.status === "stopped" || loop.status === "succeeded") throw new Error("Repair loop is not active")
	if (loop.status === "running") throw new Error("A repair attempt is already running")
	if (loop.attempts.length >= loop.maxAttempts) return { ...loop, status: "stopped" }
	if (loop.status === "review_required" && !previousFailureReviewed) throw new Error("User review is required before another repair attempt")
	return { ...loop, status: "running", lastFailureReviewed: previousFailureReviewed }
}

/** Records a fresh diff and requires every configured validation check to be reported and pass. */
export function finishControlledRepairAttempt(
\tloop: ControlledRepairLoop,
\tresult: RepairAttemptResult,
): ControlledRepairLoop {
\tif (loop.status !== "running" || loop.cancelRequested) throw new Error("No active repair attempt can be completed")
\tif (!Number.isSafeInteger(result.attempt) || result.attempt !== loop.attempts.length + 1 || result.attempt > loop.maxAttempts) {
\t\tthrow new Error("Invalid repair attempt sequence")
\t}
\tif (typeof result.diffReference !== "string" || !result.diffReference.trim() || result.diffReference.length > 512) {
\t\tthrow new Error("A fresh diff reference is required")
\t}
\tif (!Array.isArray(result.changedPaths) || result.changedPaths.length === 0 || !Array.isArray(result.checks) || result.checks.length === 0) {
\t\tthrow new Error("A repair attempt requires changed paths and validation checks")
\t}
\tconst changedPaths = [...new Set(result.changedPaths.map((path) => normalizeWorkspaceRelativePath(path, "changed repair path")))]
\tconst scopeDrift = result.scopeDrift === true || changedPaths.some((path) => !loop.approvedPaths.includes(path))
\tconst seenChecks = new Set<string>()
\tconst checks = result.checks.map((check) => {
\t\tif (!check || typeof check !== "object" || typeof check.id !== "string" || !check.id.trim() || check.id.length > 128 ||
\t\t\t!["passed", "failed", "skipped", "not_run", "cancelled"].includes(check.status)) {
\t\t\tthrow new Error("Invalid repair validation result")
\t\t}
\t\tconst id = check.id.trim()
\t\tif (seenChecks.has(id)) throw new Error("Duplicate repair validation check id")
\t\tseenChecks.add(id)
\t\treturn { ...check, id, detail: typeof check.detail === "string" ? check.detail.slice(0, 1000) : undefined }
\t})
\tfor (const id of loop.requiredCheckIds) {
\t\tif (!seenChecks.has(id)) checks.push({ id, status: "not_run", detail: "Required validation check was not reported." })
\t}
\tconst attempt: RepairAttemptResult = { ...result, changedPaths, checks, scopeDrift }
\tconst attempts = [...loop.attempts, attempt]
\tif (scopeDrift || checks.some((check) => check.status === "cancelled")) {
\t\treturn { ...loop, attempts, status: "stopped", cancelRequested: checks.some((check) => check.status === "cancelled") }
\t}
\tif (checks.every((check) => check.status === "passed")) return { ...loop, attempts, status: "succeeded" }
\treturn { ...loop, attempts, status: "review_required", lastFailureReviewed: false }
}

/** Cancellation prevents any subsequent attempt; it does not imply an in-flight patch was reverted. */
export function cancelControlledRepairLoop(loop: ControlledRepairLoop): ControlledRepairLoop {
	if (loop.status === "succeeded" || loop.status === "stopped") throw new Error("Repair loop is already terminal")
	return { ...loop, status: "stopped", cancelRequested: true }
}
