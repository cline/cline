import { describe, expect, it } from "vitest";
import {
	countPastedTextLines,
	createUniquePastedTextSnippetMarker,
	expandPastedTextSnippets,
	formatPastedTextSnippetMarker,
	shouldCompactPastedText,
} from "./pasted-snippets";

describe("pasted text snippet helpers", () => {
	it("counts pasted lines across newline formats", () => {
		expect(countPastedTextLines("one\ntwo\r\nthree\rfour")).toBe(4);
		expect(countPastedTextLines("one\ntwo\nthree\nfour\n")).toBe(4);
	});

	it("compacts pastes at the large paste line threshold", () => {
		expect(shouldCompactPastedText("one\ntwo\nthree\nfour")).toBe(false);
		expect(shouldCompactPastedText("one\ntwo\nthree\nfour\n")).toBe(false);
		expect(shouldCompactPastedText("one\ntwo\nthree\nfour\nfive")).toBe(true);
	});

	it("formats a compact single-line marker with preview text", () => {
		expect(formatPastedTextSnippetMarker("alpha\nbeta\ngamma")).toBe(
			"[alpha beta gamma... Pasted +3 lines]",
		);
	});

	it("keeps markers unique when previews collide", () => {
		const marker = formatPastedTextSnippetMarker("alpha\nbeta\ngamma");

		expect(
			createUniquePastedTextSnippetMarker("alpha\nbeta\ngamma", [marker]),
		).toBe("[alpha beta gamma... Pasted +3 lines #2]");
	});

	it("expands pasted snippet markers before submission", () => {
		expect(
			expandPastedTextSnippets("before [snippet] after", [
				{ marker: "[snippet]", text: "line 1\nline 2" },
			]),
		).toBe("before line 1\nline 2 after");
	});

	it("restores a paste that quotes another marker in its preview", () => {
		const code = "a\nb\nc\nd\ne";
		const marker = formatPastedTextSnippetMarker(code);
		const log = `log:\n${marker}\nthree\nfour\nfive`;
		const preview = createUniquePastedTextSnippetMarker(log, [marker]);
		const snippets = [
			{ marker, text: code },
			{ marker: preview, text: log },
		];

		expect(expandPastedTextSnippets(`${marker} ${preview}`, snippets)).toBe(
			`${code} ${log}`,
		);
		expect(expandPastedTextSnippets(preview, snippets)).toBe(log);
	});

	it("does not expand a marker introduced by an earlier replacement", () => {
		const code = "a\nb\nc\nd\ne";
		const marker = formatPastedTextSnippetMarker(code);
		const log = `${"x".repeat(50)}\n${marker}\nthree\nfour\nfive`;
		const preview = formatPastedTextSnippetMarker(log);
		expect(
			expandPastedTextSnippets(`${preview} ${marker}`, [
				{ marker: preview, text: log },
				{ marker, text: code },
			]),
		).toBe(`${log} ${code}`);
	});

	it("prefers a complete preview over a shorter marker at its start", () => {
		const code = "a\nb\nc\nd\ne";
		const marker = formatPastedTextSnippetMarker(code);
		const log = `${marker.slice(1)}\ntwo\nthree\nfour\nfive`;
		const preview = formatPastedTextSnippetMarker(log);
		expect(preview.startsWith(marker)).toBe(true);
		expect(
			expandPastedTextSnippets(preview, [
				{ marker, text: code },
				{ marker: preview, text: log },
			]),
		).toBe(log);
	});

	it("expands repeated markers literally and leaves edited markers alone", () => {
		const text = "$&\n$1\n[abc]\n*\n+";
		const marker = formatPastedTextSnippetMarker(text);
		const edited = marker.replace("+5", "+4");
		expect(
			expandPastedTextSnippets(`${marker}${edited}${marker}`, [
				{ marker, text },
			]),
		).toBe(`${text}${edited}${text}`);
	});
});
