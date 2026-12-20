export type DebugEvidenceSource = "compiler" | "linter" | "test" | "runtime"
export type DebugEvidenceSeverity = "error" | "warning" | "info"

export interface DebugEvidenceInput {
	source: DebugEvidenceSource
	message: string
	file?: string
	line?: number
	column?: number
	code?: string
	severity?: DebugEvidenceSeverity
	details?: string
	exitCode?: number
}

export interface DebugEvidenceRecord {
	id: string
	source: DebugEvidenceSource
	message: string
	file?: string
	line?: number
	column?: number
	code?: string
	severity: DebugEvidenceSeverity
	details?: string
	exitCode?: number
}

export interface DebugEvidenceReport {
	records: DebugEvidenceRecord[]
	rejectedCount: number
	duplicateCount: number
	truncated: boolean
}

export interface DebuggingHypothesis {
	description: string
	evidenceIds: string[]
}

export interface DebuggingProposal {
	planFingerprint: string
	evidenceIds: string[]
	hypotheses: DebuggingHypothesis[]
	proposedPaths: string[]
	approval: "pending" | "approved" | "rejected"
}

export interface DebugEvidenceOptions {
	maxDiagnostics?: number
	maxFieldLength?: number
	maxTotalCharacters?: number
}

const SOURCES = new Set<DebugEvidenceSource>(["compiler", "linter", "test", "runtime"])
const SEVERITIES = new Set<DebugEvidenceSeverity>(["error", "warning", "info"])
const SECRET_PATTERNS = [
	/\b(api[_-]?key|access[_-]?token|refresh[_-]?token|secret|password|passwd|client[_-]?secret)\b\s*[:=]\s*["'`]?[^\s"'\x60,;]+/gi,
	/\bBearer\s+[A-Za-z0-9._~+\/-]+=*/gi,
	/([?&](?:token|key|secret|password|access_token)=)[^&\s]+/gi,
]
const DEFAULT_MAX_DIAGNOSTICS = 100
const DEFAULT_MAX_FIELD_LENGTH = 2000
const DEFAULT_MAX_TOTAL_CHARACTERS = 32000

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value)
}

function boundedText(value: unknown, maxLength: number): string | undefined {
	if (typeof value !== "string") return undefined
	const cleaned = value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, " ").trim()
	if (!cleaned) return undefined
	let redacted = cleaned
	for (const pattern of SECRET_PATTERNS) redacted = redacted.replace(pattern, (match, key: string | undefined) => key ? key + "[REDACTED]" : "[REDACTED]")
	return redacted.slice(0, maxLength)
}

function safeInteger(value: unknown): number | undefined {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 ? value : undefined
}

function safeExitCode(value: unknown): number | undefined {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= -32768 && value <= 32767 ? value : undefined
}

function safeFile(value: unknown, maxLength: number): string | undefined {
	const file = boundedText(value, maxLength)
	if (!file) return undefined
	const normalized = file.replace(/\\/g, "/")
	if (normalized.startsWith("/") || /^[A-Za-z]:\//.test(normalized) || normalized.split("/").includes("..")) return undefined
	return normalized
}

function stableId(value: string): string {
	let hash = 2166136261
	for (let index = 0; index < value.length; index++) {
		hash ^= value.charCodeAt(index)
		hash = Math.imul(hash, 16777619)
	}
	return "evidence-" + (hash >>> 0).toString(16).padStart(8, "0")
}

/** Converts untrusted compiler/linter/test/runtime payloads into bounded, redacted facts. */
export function normalizeDebugEvidence(
	inputs: unknown[],
	options: DebugEvidenceOptions = {},
): DebugEvidenceReport {
	const maxDiagnostics = Math.max(1, Math.min(500, Math.floor(options.maxDiagnostics ?? DEFAULT_MAX_DIAGNOSTICS)))
	const maxFieldLength = Math.max(80, Math.min(8000, Math.floor(options.maxFieldLength ?? DEFAULT_MAX_FIELD_LENGTH)))
	const maxTotalCharacters = Math.max(1000, Math.min(100000, Math.floor(options.maxTotalCharacters ?? DEFAULT_MAX_TOTAL_CHARACTERS)))
	const records: DebugEvidenceRecord[] = []
	const seen = new Set<string>()
	const usedIds = new Map<string, string>()
	let rejectedCount = 0
	let duplicateCount = 0
	let totalCharacters = 0
	let truncated = inputs.length > maxDiagnostics

	for (const input of inputs.slice(0, maxDiagnostics)) {
		if (!isRecord(input) || typeof input.source !== "string" || !SOURCES.has(input.source as DebugEvidenceSource)) {
			rejectedCount++
			continue
		}
		const message = boundedText(input.message, maxFieldLength)
		if (!message) {
			rejectedCount++
			continue
		}
		const source = input.source as DebugEvidenceSource
		const file = safeFile(input.file, 512)
		const code = boundedText(input.code, 160)
		const details = boundedText(input.details, maxFieldLength)
		const line = safeInteger(input.line)
		const column = safeInteger(input.column)
		const severity = typeof input.severity === "string" && SEVERITIES.has(input.severity as DebugEvidenceSeverity)
			? input.severity as DebugEvidenceSeverity
			: "error"
		const exitCode = safeExitCode(input.exitCode)
		const candidate = { source, message, ...(file ? { file } : {}), ...(line ? { line } : {}), ...(column ? { column } : {}), ...(code ? { code } : {}), severity, ...(details ? { details } : {}), ...(exitCode !== undefined ? { exitCode } : {}) }
		const serialized = JSON.stringify(candidate)
		const idBase = stableId(serialized)
		if (seen.has(serialized)) {
			duplicateCount++
			continue
		}
		if (totalCharacters + serialized.length > maxTotalCharacters) {
			truncated = true
			break
		}
		seen.add(serialized)
		let id = idBase
		let collision = 2
		while (usedIds.has(id) && usedIds.get(id) !== serialized) id = idBase + "-" + collision++
		usedIds.set(id, serialized)
		totalCharacters += serialized.length
		records.push({ id, ...candidate })
	}
	if (inputs.length > maxDiagnostics) truncated = true
	return { records, rejectedCount, duplicateCount, truncated }
}

/** Keeps model-generated hypotheses separate from observed diagnostic facts. */
export function createDebuggingProposal(
	planFingerprint: string,
	evidence: DebugEvidenceReport,
	hypotheses: DebuggingHypothesis[],
	proposedPaths: string[],
): DebuggingProposal {
	const fingerprint = planFingerprint.trim()
	if (!fingerprint || fingerprint.length > 256) throw new Error("Invalid plan fingerprint")
	if (evidence.records.length === 0) throw new Error("A debugging proposal requires observed evidence")
	if (!Array.isArray(proposedPaths) || proposedPaths.length === 0 || proposedPaths.length > 100) throw new Error("A debugging proposal requires between 1 and 100 proposed file paths")
	const normalizedPaths = proposedPaths.map((value) => {
		if (typeof value !== "string" || !value.trim() || value.length > 512) throw new Error("Invalid proposed debugging path")
		const normalized = value.trim().replace(/\\\\/g, "/")
		if (normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized) || /[\\u0000-\\u001f\\u007f]/.test(normalized) || normalized.split("/").some((part) => part === ".." || part === "")) throw new Error("Proposed debugging paths must stay inside the workspace")
		return normalized.split("/").filter((part) => part !== ".").join("/")
	})
	if (normalizedPaths.some((value) => !value) || new Set(normalizedPaths).size !== normalizedPaths.length) throw new Error("Proposed debugging paths must be non-empty and unique")
	if (!Array.isArray(hypotheses) || hypotheses.length === 0 || hypotheses.length > 10) throw new Error("A debugging proposal must contain between 1 and 10 hypotheses")
	const available = new Set(evidence.records.map((record) => record.id))
	const normalized = hypotheses.map((hypothesis) => {
		if (!isRecord(hypothesis) || !Array.isArray(hypothesis.evidenceIds) || hypothesis.evidenceIds.some((id) => typeof id !== "string")) throw new Error("Invalid debugging hypothesis")
		const description = boundedText(hypothesis.description, 1000)
		if (!description) throw new Error("Hypothesis description is required")
		const evidenceIds = [...new Set(hypothesis.evidenceIds)]
		if (evidenceIds.length === 0 || evidenceIds.some((id) => !available.has(id))) throw new Error("Every hypothesis must reference known evidence")
		return { description, evidenceIds }
	})
	return { planFingerprint: fingerprint, evidenceIds: evidence.records.map((record) => record.id), hypotheses: normalized, proposedPaths: normalizedPaths, approval: "pending" }
}

/** This transition must be invoked only by the explicit user-approval action. */
export function approveDebuggingProposal(proposal: DebuggingProposal, currentPlanFingerprint: string): DebuggingProposal {
	if (proposal.planFingerprint !== currentPlanFingerprint) throw new Error("Debugging proposal is stale; review the current plan again")
	if (proposal.approval !== "pending") throw new Error("Debugging proposal is no longer awaiting approval")
	if (!Array.isArray(proposal.proposedPaths) || proposal.proposedPaths.length === 0 || proposal.proposedPaths.length > 100 || new Set(proposal.proposedPaths).size !== proposal.proposedPaths.length) throw new Error("Debugging proposal has an invalid file scope")
	return { ...proposal, proposedPaths: [...proposal.proposedPaths], approval: "approved" }
}

export function rejectDebuggingProposal(proposal: DebuggingProposal, currentPlanFingerprint: string): DebuggingProposal {
	if (proposal.planFingerprint !== currentPlanFingerprint) throw new Error("Debugging proposal is stale; review the current plan again")
	if (proposal.approval !== "pending") throw new Error("Debugging proposal is no longer awaiting approval")
	return { ...proposal, approval: "rejected" }
}

/** Guard for any future repair/apply path; proposals cannot be applied while pending or stale. */
export function assertDebuggingProposalApproved(proposal: DebuggingProposal, currentPlanFingerprint: string): void {
	if (proposal.planFingerprint !== currentPlanFingerprint) throw new Error("Debugging proposal is stale; review the current plan again")
	if (proposal.approval !== "approved") throw new Error("Explicit approval is required before applying a debugging proposal")
}
