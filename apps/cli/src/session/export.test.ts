import { describe, expect, it } from "vitest";
import { generateConversationHTML } from "./export";

describe("generateConversationHTML", () => {
	it("renders provider model activity with the ordinary tool HTML", () => {
		const html = generateConversationHTML(
			{
				version: 1,
				updated_at: "2026-08-13T00:00:00.000Z",
				messages: [
					{
						id: "assistant-search",
						role: "assistant",
						content: "Bun 1.3.14 is current.",
						metadata: {
							modelToolActivities: [
								{
									toolCallId: "search-1",
									toolName: "web_search",
									execution: "provider",
									input: { query: "latest Bun release" },
									output: "Bun 1.3.14",
								},
							],
						},
					},
				],
			},
			"session",
		);

		expect(html).toContain("web_search");
		expect(html).toContain("latest Bun release");
		expect(html).toContain('<span class="success">Success</span>');
		expect(html).toContain("Bun 1.3.14 is current.");
	});

	it.each([
		{ name: "a final newline", old: "a\n", new: "b\n", added: 1, removed: 1 },
		{ name: "no final newline", old: "a", new: "b\nc", added: 2, removed: 1 },
		{ name: "real blank lines", old: "", new: "a\n\n", added: 2, removed: 0 },
		{ name: "a deletion", old: "a\nb\n", new: "", added: 0, removed: 2 },
		{ name: "an empty new file", old: "", new: "", added: 0, removed: 0 },
	])("counts edited lines with $name", ({ old, new: next, added, removed }) => {
		const html = generateConversationHTML(
			{
				version: 1,
				updated_at: "2026-08-13T00:00:00.000Z",
				messages: [
					{
						role: "assistant",
						content: [
							{
								type: "tool_use",
								id: "edit-1",
								name: "editor",
								input: { path: "a.txt", old_text: old, new_text: next },
							},
						],
					},
				],
			},
			"session",
		);

		expect(html).toContain("a.txt");
		expect(html.split('class="diff-line added"')).toHaveLength(added + 1);
		expect(html.split('class="diff-line removed"')).toHaveLength(removed + 1);
	});
});
