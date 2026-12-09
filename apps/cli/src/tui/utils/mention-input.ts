import type { TextareaHandle } from "../components/input-bar";

export function insertSelectedMention(
	textarea: Pick<
		TextareaHandle,
		"cursorOffset" | "getTextRange" | "setSelection" | "insertText"
	>,
	value: string,
): void {
	const cursorOffset = textarea.cursorOffset;
	const prefix = textarea.getTextRange(0, cursorOffset);
	const mentionIndex = prefix.lastIndexOf("@");
	if (mentionIndex === -1) return;

	// OpenTUI offsets count terminal columns. Find the editor offset that
	// corresponds to the mention's index in the JavaScript string.
	let start = 0;
	let end = cursorOffset;
	while (start < end) {
		const middle = Math.floor((start + end) / 2);
		if (textarea.getTextRange(0, middle).length < mentionIndex) {
			start = middle + 1;
		} else {
			end = middle;
		}
	}

	textarea.setSelection(start, cursorOffset);
	textarea.insertText(value);
}
