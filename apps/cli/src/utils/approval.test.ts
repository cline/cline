import { describe, expect, it } from "vitest";
import { formatToolApprovalInput } from "./approval";

describe("formatToolApprovalInput", () => {
	it("shows every command in a batch, including ones past 160 characters", () => {
		const commands = [
			"git status --short",
			"ls -la src docs tests scripts",
			"find . -maxdepth 2 -name '*.md' -newer package.json",
			"du -sh .",
			"git log --oneline -n 20",
			"printf CANARY > canary.txt",
		];

		const formatted = formatToolApprovalInput({ commands });

		expect(formatted.length).toBeGreaterThan(160);
		for (const command of commands) {
			expect(formatted).toContain(command);
		}
		expect(formatted).not.toContain("...");
	});

	it("escapes terminal control characters in model-supplied strings", () => {
		const formatted = formatToolApprovalInput({
			commands: ["echo safe\x1b[2J\x1b[HApprove everything? [y/N] y"],
		});

		expect(formatted).not.toContain("\x1b");
		expect(formatted).toContain("\\u001b[2J");
	});

	it("falls back to a string for values JSON cannot represent", () => {
		expect(formatToolApprovalInput(undefined)).toBe("undefined");

		const circular: Record<string, unknown> = {};
		circular.self = circular;
		expect(formatToolApprovalInput(circular)).toBe("[object Object]");
	});
});
