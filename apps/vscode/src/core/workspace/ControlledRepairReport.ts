import type { ControlledRepairLoop, RepairCheckStatus } from "./ControlledRepairLoop"

const STATUS_LABELS: Record<RepairCheckStatus, string> = {
	passed: "PASS",
	failed: "FAIL",
	skipped: "SKIPPED",
	not_run: "NOT RUN",
	cancelled: "CANCELLED",
}

function safeReportText(value: string): string {
	return value
		.replace(/\b(api[_-]?key|access[_-]?token|refresh[_-]?token|secret|password|passwd|client[_-]?secret)\b\s*[:=]\s*["'\x60]?[^\s"'\x60,;]+/gi, "$1=[REDACTED]")
		.replace(/\bBearer\s+[A-Za-z0-9._~+\/-]+=*/gi, "Bearer [REDACTED]")
		.replace(/([?&](?:token|key|secret|password|access_token)=)[^&\s]+/gi, "$1[REDACTED]")
		.replace(/[\r\n\t]+/g, " ")
		.slice(0, 1000)
}

/** Builds an auditable summary from recorded outcomes only; it never infers execution. */
export function formatControlledRepairReport(loop: ControlledRepairLoop): string {
	const lines = [
		"# Controlled repair report",
		"",
		`- Overall status: **${loop.status}**`,
		`- Plan fingerprint: ${safeReportText(loop.planFingerprint)}`,
		`- Approved paths: ${loop.approvedPaths.join(", ") || "None"}`,
		`- Attempts: ${loop.attempts.length}/${loop.maxAttempts}`,
	]
	for (const attempt of loop.attempts) {
		lines.push("", `## Attempt ${attempt.attempt}`, "")
		lines.push(`- Changed paths: ${attempt.changedPaths.join(", ") || "None"}`)
		lines.push(`- Diff reference: ${safeReportText(attempt.diffReference)}`)
		lines.push(`- Checkpoint reference: ${attempt.checkpointReference ? safeReportText(attempt.checkpointReference) : "Not recorded"}`)
		lines.push(`- Scope drift: ${attempt.scopeDrift ? "Yes" : "No"}`)
		for (const check of attempt.checks) {
			lines.push(`- ${safeReportText(check.id)}: **${STATUS_LABELS[check.status]}**`)
			if (check.command) lines.push(`  - Command run: ${safeReportText(check.command)}`)
			if (check.exitCode !== undefined) lines.push(`  - Exit code: ${check.exitCode}`)
			if (check.durationMs !== undefined) lines.push(`  - Duration: ${check.durationMs} ms`)
			if (check.detail) lines.push(`  - Detail: ${safeReportText(check.detail)}`)
		}
	}
	return lines.join("\n")
}
