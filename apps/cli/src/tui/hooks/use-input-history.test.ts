import { describe, expect, it, vi } from "vitest";
import type { TextareaHandle } from "../components/input-bar";
import {
	expandPastedTextSnippets,
	formatPastedTextSnippetMarker,
} from "../utils/pasted-snippets";
import {
	getHistoryNavigationAction,
	useInputHistory,
} from "./use-input-history";

const basePosition = {
	cursorOffset: 4,
	textLength: 10,
	visualRow: 1,
	height: 3,
	virtualLineCount: 3,
};

describe("history navigation boundaries", () => {
	it("navigates previous history when the cursor is at the start", () => {
		expect(
			getHistoryNavigationAction({
				...basePosition,
				direction: "up",
				cursorOffset: 0,
				visualRow: 0,
			}),
		).toBe("navigate");
	});

	it("moves to the start before previous history on the first visual row", () => {
		expect(
			getHistoryNavigationAction({
				...basePosition,
				direction: "up",
				cursorOffset: 5,
				visualRow: 0,
			}),
		).toBe("move-to-boundary");
	});

	it("lets up move through text when the cursor is below the first visual row", () => {
		expect(
			getHistoryNavigationAction({
				...basePosition,
				direction: "up",
				cursorOffset: 5,
				visualRow: 1,
			}),
		).toBe("ignore");
	});

	it("navigates next history when the cursor is at the end", () => {
		expect(
			getHistoryNavigationAction({
				...basePosition,
				direction: "down",
				cursorOffset: 10,
				visualRow: 2,
			}),
		).toBe("navigate");
	});

	it("moves to the end before next history on the last visual row", () => {
		expect(
			getHistoryNavigationAction({
				...basePosition,
				direction: "down",
				cursorOffset: 5,
				visualRow: 2,
			}),
		).toBe("move-to-boundary");
	});

	it("uses content height for the bottom row when the textarea is taller", () => {
		expect(
			getHistoryNavigationAction({
				...basePosition,
				direction: "down",
				cursorOffset: 5,
				visualRow: 0,
				height: 5,
				virtualLineCount: 1,
			}),
		).toBe("move-to-boundary");
	});

	it("lets down move through text when the cursor is above the last visual row", () => {
		expect(
			getHistoryNavigationAction({
				...basePosition,
				direction: "down",
				cursorOffset: 5,
				visualRow: 1,
			}),
		).toBe("ignore");
	});
});

vi.mock("react", () => ({
	useCallback: (callback: unknown) => callback,
	useRef: (current: unknown) => ({ current }),
	useState: (init: () => unknown) => [init(), vi.fn()],
}));

vi.mock("../../utils/input-history", () => ({
	loadInputHistory: () => ["previous prompt"],
}));

it("restores compacted pastes only when returning to the unsent draft", () => {
	const text = "one\ntwo\nthree\nfour\nfive";
	const marker = formatPastedTextSnippetMarker(text);
	const snippets = { current: [{ marker, text }] };
	const textarea = {
		height: 1,
		virtualLineCount: 1,
		cursorOffset: 0,
		plainText: marker,
		visualCursor: { visualRow: 0 },
		setText(value: string) {
			this.plainText = value;
			// The prompt controller prunes snippets absent from the new input.
			snippets.current = snippets.current.filter((item) =>
				value.includes(item.marker),
			);
		},
	};
	const history = useInputHistory(
		{ current: textarea as TextareaHandle },
		snippets,
	);

	history.navigateHistory("up", marker);
	expect(textarea.plainText).toBe("previous prompt");
	expect(snippets.current).toEqual([]);

	textarea.cursorOffset = textarea.plainText.length;
	history.navigateHistory("down", textarea.plainText);
	expect(expandPastedTextSnippets(textarea.plainText, snippets.current)).toBe(
		text,
	);
});
