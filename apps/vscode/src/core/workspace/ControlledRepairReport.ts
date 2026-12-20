import type { ControlledRepairLoop, RepairCheckStatus } from "./ControlledRepairLoop"

const STATUS_LABELS: Record<RepairCheckStatus, string> = {
\tpassed: "PASS",
\tfailed: "FAIL",
\tskipped: "SKIPPED",
\tnot_run: "NOT RUN",
\tcancelled: "CANCELLED",
}

function safeReportText(value: string): string {
\treturn value
\t\t.replace(/\\b(api[_-]?key|access[_-]?token|refresh[_-]?token|secret|password|passwd|client[_-]?secret)\\b\\s*[:=]\\s*["'`]?[^\\s"'`,;]+/gi, "$1=[REDACTED]")
\t\t.replace(/\\bBearer\\s+[A-Za-z0-9._~+\\/-]+=*/gi, "Bearer [REDACTED]")
\t\t.replace(/([?&](?:token|key|secret|password|access_token)=)[^&\\s]+/gi, "$1[REDACTED]")
\t\t.replace(/[\\r\\n\\t]+/g, " ")
\t\t.slice(0, 1000)
}

/** Builds an auditable summary from recorded outcomes only; it never infers execution. */
export function formatControlledRepairReport(loop: ControlledRepairLoop): string {
\tconst lines = [
\t\t"# Controlled repair report",
\t\t"",
\t\t`- Overall status: **${loop.status}**`,
\t\t`- Plan fingerprint: ${safeReportText(loop.planFingerprint)}`,
\t\t`- Approved paths: ${loop.approvedPaths.join(", ") || "None"}`,
\t\t`- Attempts: ${loop.attempts.length}/${loop.maxAttempts}`,
\t]
\tfor (const attempt of loop.attempts) {
\t\tlines.push("", `## Attempt ${attempt.attempt}`, "")
\t\tlines.push(`- Changed paths: ${attempt.changedPaths.join(", ") || "None"}`)
\t\tlines.push(`- Diff reference: ${safeReportText(attempt.diffReference)}`)
\t\tlines.push(`- Checkpoint reference: ${attempt.checkpointReference ? safeReportText(attempt.checkpointReference) : "Not recorded"}`)
\t\tlines.push(`- Scope drift: ${attempt.scopeDrift ? "Yes" : "No"}`)
\t\tfor (const check of attempt.checks) {
\t\t\tlines.push(`- ${safeReportText(check.id)}: **${STATUS_LABELS[check.status]}**`)
\t\t\tif (check.command) lines.push(`  - Command run: \`${safeReportText(check.command)}\``)
\t\t\tif (check.exitCode !== undefined) lines.push(`  - Exit code: ${check.exitCode}`)
\t\t\tif (check.durationMs !== undefined) lines.push(`  - Duration: ${check.durationMs} ms`)
\t\t\tif (check.detail) lines.push(`  - Detail: ${safeReportText(check.detail)}`)
\t\t}
\t}
\treturn lines.join("\\n")
}
