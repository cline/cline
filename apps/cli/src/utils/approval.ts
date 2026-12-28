import { createInterface } from "node:readline";
import {
	type ToolApprovalRequest,
	type ToolApprovalResult,
	USER_REJECTED_TOOL_REASON,
} from "@cline/shared";
import { c, getActiveCliSession, write } from "./output";

const SHOW_TERMINAL_CURSOR = "\x1b[?25h";

// =============================================================================
// Desktop tool approval
// =============================================================================

let cachedDesktopApprovalRequester:
	| Promise<
			(
				request: ToolApprovalRequest,
				options?: {
					approvalDir?: string;
					sessionId?: string;
				},
			) => Promise<ToolApprovalResult>
	  >
	| undefined;

async function requestDesktopToolApprovalFromCore(
	request: ToolApprovalRequest,
): Promise<ToolApprovalResult> {
	if (!cachedDesktopApprovalRequester) {
		cachedDesktopApprovalRequester = import("@cline/core")
			.then((module) => {
				const fn = (
					module as {
						requestDesktopToolApproval?: (
							request: ToolApprovalRequest,
							options?: {
								approvalDir?: string;
								sessionId?: string;
							},
						) => Promise<ToolApprovalResult>;
					}
				).requestDesktopToolApproval;
				if (typeof fn !== "function") {
					throw new Error(
						"Installed @cline/core does not expose requestDesktopToolApproval",
					);
				}
				return fn;
			})
			.catch(() => {
				return async () => ({
					approved: false,
					reason: "Desktop tool approval IPC is not available",
				});
			});
	}
	const requester = await cachedDesktopApprovalRequester;
	const sessionId = getActiveCliSession()?.manifest.session_id;
	const approvalDir = process.env.CLINE_TOOL_APPROVAL_DIR?.trim();
	return requester(request, { approvalDir, sessionId });
}

// =============================================================================
// Terminal tool approval
// =============================================================================

/**
 * Format the complete tool input for an approval prompt.
 *
 * The prompt is the user's only chance to inspect a call before it runs, so
 * the input must never be truncated: a shortened preview can hide a later
 * command in a `run_commands` batch while `y` still approves all of it.
 * JSON encoding also escapes control characters (including ESC) inside
 * strings, so model-supplied text cannot inject terminal escape sequences
 * or forge additional prompt lines.
 */
export function formatToolApprovalInput(input: unknown): string {
	try {
		return JSON.stringify(input, null, 2) ?? String(input);
	} catch {
		return String(input);
	}
}

async function requestTerminalToolApproval(
	request: ToolApprovalRequest,
): Promise<ToolApprovalResult> {
	if (!process.stdin.isTTY || !process.stdout.isTTY) {
		return {
			approved: false,
			reason: `Tool "${request.toolName}" requires approval in a TTY session`,
		};
	}
	const input = formatToolApprovalInput(request.input);
	const answer = await new Promise<string>((resolve) => {
		const rl = createInterface({
			input: process.stdin,
			output: process.stdout,
		});
		rl.question(
			`\n${c.yellow}Approve ${c.green}"${request.toolName}"${c.reset}\n${c.dim}${input}${c.reset}\n[y/N] `,
			(value) => {
				rl.close();
				resolve(value);
			},
		);
	});
	const normalized = answer.trim().toLowerCase();
	if (normalized === "y" || normalized === "yes") {
		return { approved: true };
	}
	return {
		approved: false,
		reason: USER_REJECTED_TOOL_REASON,
	};
}

// =============================================================================
// Unified approval entry point
// =============================================================================

export async function requestToolApproval(
	request: ToolApprovalRequest,
): Promise<ToolApprovalResult> {
	const mode = process.env.CLINE_TOOL_APPROVAL_MODE?.trim().toLowerCase();
	if (mode === "desktop") {
		return requestDesktopToolApprovalFromCore(request);
	}
	return requestTerminalToolApproval(request);
}

// =============================================================================
// Interactive question
// =============================================================================

export async function askQuestionInTerminal(
	question: string,
	options: string[],
): Promise<string> {
	if (!process.stdin.isTTY || !process.stdout.isTTY) {
		return options[0] ?? "";
	}

	return new Promise<string>((resolve) => {
		const rl = createInterface({
			input: process.stdin,
			output: process.stdout,
		});

		write(`\n${c.dim}[follow-up]${c.reset} ${question}\n`);
		for (const [index, option] of options.entries()) {
			write(`${c.dim}  ${index + 1}.${c.reset} ${option}\n`);
		}
		// Terminal renderers can hide the cursor; restore it so readline shows a
		// normal blinking insertion point for the follow-up.
		write(SHOW_TERMINAL_CURSOR);
		write(
			`${c.dim}Choose 1-${options.length} or type a custom answer:${c.reset}\n${c.green}>${c.reset} `,
		);

		rl.question("", (value) => {
			rl.close();
			const trimmed = value.trim();
			const numeric = Number.parseInt(trimmed, 10);
			if (
				Number.isInteger(numeric) &&
				numeric >= 1 &&
				numeric <= options.length
			) {
				resolve(options[numeric - 1] ?? "");
				return;
			}
			if (trimmed.length > 0) {
				resolve(trimmed);
				return;
			}
			resolve(options[0] ?? "");
		});
	});
}

export async function submitAndExitInTerminal(
	summary: string,
	verified: boolean,
): Promise<string> {
	const status = verified ? "verified" : "unverified";
	return `Submission recorded (${status}): ${summary}`;
}
