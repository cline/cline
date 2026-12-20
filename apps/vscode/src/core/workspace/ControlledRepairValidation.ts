import type { TerminalCompletionDetails } from "@/integrations/terminal/types"
import type { RepairValidationCheck } from "./ControlledRepairLoop"

export interface ControlledRepairValidationEvidence {
	command: string
	durationMs: number
	completion?: TerminalCompletionDetails
}

/**
 * Converts VS Code shell-integration metadata into a conservative repair check.
 * Missing or unobservable completion is never interpreted as a successful command.
 * Terminal output is deliberately excluded from the ledger to avoid persisting secrets.
 */
export function createControlledRepairValidationCheck(
	id: string,
	evidence: ControlledRepairValidationEvidence,
): RepairValidationCheck {
	if (typeof id !== "string" || !id.trim() || id.length > 128) {
		throw new Error("Invalid validation check id")
	}
	if (typeof evidence.command !== "string" || !evidence.command.trim() || evidence.command.length > 1000) {
		throw new Error("Invalid validation command")
	}
	if (typeof evidence.durationMs !== "number" || !Number.isFinite(evidence.durationMs) || evidence.durationMs < 0 || evidence.durationMs > 86400000) {
		throw new Error("Invalid validation duration")
	}

	const completion = evidence.completion
	const base = { id: id.trim(), command: evidence.command.trim(), durationMs: evidence.durationMs }
	if (completion?.terminalClosed) {
		return { ...base, status: "not_run", detail: "Terminal closed before an authoritative command result was captured." }
	}
	if (completion?.unobservedCommand) {
		return { ...base, status: "not_run", detail: "Command completion was not observable; its result is unknown." }
	}
	if (completion?.signal) {
		return { ...base, status: "failed", detail: "Command process was terminated by a signal; successful completion was not established." }
	}
	if (!completion || !Number.isSafeInteger(completion.exitCode)) {
		return { ...base, status: "not_run", detail: "No authoritative process exit code was recorded." }
	}

	const exitCode = completion.exitCode as number
	return {
		...base,
		status: exitCode === 0 ? "passed" : "failed",
		exitCode,
		detail: exitCode === 0 ? "Process exited successfully." : "Process returned a non-zero exit code.",
	}
}
