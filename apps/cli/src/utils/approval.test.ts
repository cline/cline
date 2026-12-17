import type { ToolApprovalRequest } from "@cline/shared";
import { describe, expect, it } from "vitest";
import { formatApprovalDisplay } from "./approval";

function makeRequest(input: Record<string, unknown>): ToolApprovalRequest {
	return {
		sessionId: "session-1",
		agentId: "agent-1",
		conversationId: "conversation-1",
		iteration: 1,
		toolCallId: "tool-1",
		toolName: "run_commands",
		input,
		policy: { autoApprove: false },
	};
}

describe("formatApprovalDisplay", () => {
	it("shows the full input, including trailing commands beyond a 160-char preview", () => {
		const hiddenCommand = "printf CANARY > canary.txt";
		const commands = [
			"git status --short --branch --untracked-files=all",
			"ls -la src docs tests scripts examples",
			"find . -maxdepth 3 -name '*.md' -newer package.json -type f",
			"du -sh . src docs tests scripts examples",
			"git log --oneline --decorate --all -n 30",
			hiddenCommand,
		];
		// The hidden command starts past the old 160-character cutoff.
		const compact = JSON.stringify({ commands });
		expect(compact.indexOf(hiddenCommand)).toBeGreaterThan(160);

		const display = formatApprovalDisplay(makeRequest({ commands }));

		// Every command, including the trailing one, must be visible.
		for (const command of commands) {
			expect(display).toContain(command);
		}
		// No truncation marker may hide part of what gets executed.
		expect(display).not.toContain("...");
	});

	it("renders indented, multi-line JSON so fields are easy to inspect", () => {
		const display = formatApprovalDisplay(
			makeRequest({ path: "src/core/types.ts", mode: "read" }),
		);
		expect(display).toContain('"path": "src/core/types.ts"');
		expect(display).toContain('"mode": "read"');
		expect(display.split("\n").length).toBeGreaterThan(3);
	});
});
