import { describe, expect, it, vi } from "vitest";
import { insertSelectedMention } from "./mention-input";

describe("insertSelectedMention", () => {
	it.each([
		{ prefixes: ["", "s", "se", "see", "see "], query: "@REA" },
		{ prefixes: ["", "", "👩‍💻", "👩‍💻 "], query: "@REA" },
		{ prefixes: ["", "e\u0301", "e\u0301 "], query: "@REA" },
		{ prefixes: ["", "", "界", "界 "], query: "@REA" },
		{ prefixes: [""], query: "@" },
	])("replaces $query at the editor's cursor after $prefixes", ({
		prefixes,
		query,
	}) => {
		const mentionOffset = prefixes.length - 1;
		const beforeMention = prefixes.at(-1) ?? "";
		const cursorOffset = mentionOffset + query.length;
		const textarea = {
			cursorOffset,
			getTextRange: vi.fn((_start: number, end: number) =>
				end <= mentionOffset
					? (prefixes[end] ?? "")
					: beforeMention + query.slice(0, end - mentionOffset),
			),
			setSelection: vi.fn(),
			insertText: vi.fn(),
		};
		const value = "@./fiché.md ";

		insertSelectedMention(textarea, value);

		expect(textarea.setSelection.mock.calls).toEqual([
			[mentionOffset, cursorOffset],
		]);
		expect(textarea.insertText.mock.calls).toEqual([[value]]);
	});

	it("leaves the editor alone when no mention precedes the cursor", () => {
		const textarea = {
			cursorOffset: 6,
			getTextRange: vi.fn(() => "before"),
			setSelection: vi.fn(),
			insertText: vi.fn(),
		};

		insertSelectedMention(textarea, "@./README.md ");

		expect(textarea.setSelection).not.toHaveBeenCalled();
		expect(textarea.insertText).not.toHaveBeenCalled();
	});
});
