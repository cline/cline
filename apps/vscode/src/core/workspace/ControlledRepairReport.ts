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

/** Escapes untrusted values so report data cannot inject Markdown structure or HTML. */
function escapeMarkdownText(value: string): string {
	const specialCharacters = ["\\", "`", "*", "_", "{", "}", "[", "]", "(", ")", "#", "+", "-", ".", "!", "|", ">", "~", "<"]
	return specialCharacters.reduce((escaped, character) => escaped.split(character).join(`\\${character}`), value)
}

function reportText(value: string): string {
	return escapeMarkdownText(safeReportText(value))
}

/** Builds an auditable summary from recorded outcomes only; it never infers execution. */
export function formatControlledRepairReport(loop: ControlledRepairLoop): string {
	const lines = [
		"# Controlled repair report",
		"",
		`- Overall status: **${loop.status}**`,
		`- Plan fingerprint: ${reportText(loop.planFingerprint)}`,
		`- Approved paths: ${loop.approvedPaths.map(reportText).join(", ") || "None"}`,
		`- Attempts: ${loop.attempts.length}/${loop.maxAttempts}`,
	]
	for (const attempt of loop.attempts) {
		lines.push("", `## Attempt ${attempt.attempt}`, "")
		lines.push(`- Changed paths: ${attempt.changedPaths.map(reportText).join(", ") || "None"}`)
		lines.push(`- Diff reference: ${reportText(attempt.diffReference)}`)
		lines.push(`- Checkpoint reference: ${attempt.checkpointReference ? reportText(attempt.checkpointReference) : "Not recorded"}`)
		lines.push(`- Scope drift: ${attempt.scopeDrift ? "Yes" : "No"}`)
		for (const check of attempt.checks) {
			lines.push(`- ${reportText(check.id)}: **${STATUS_LABELS[check.status]}**`)
			if (check.command) lines.push(`  - Command run: ${reportText(check.command)}`)
			if (check.exitCode !== undefined) lines.push(`  - Exit code: ${check.exitCode}`)
			if (check.durationMs !== undefined) lines.push(`  - Duration: ${check.durationMs} ms`)
			if (check.detail) lines.push(`  - Detail: ${reportText(check.detail)}`)
		}
	}
	return lines.join("\n")
}
