import type { ChatEntry } from "../types";

export function mergeLateReasoning(
	entries: ChatEntry[],
	chunk: string,
	hasReasoningRow: boolean,
): ChatEntry[] {
	const next = [...entries];
	const textIndex = next
		.map((entry) => entry.kind)
		.lastIndexOf("assistant_text");
	const reasoning = next[textIndex - 1];
	if (hasReasoningRow && reasoning?.kind === "reasoning") {
		next[textIndex - 1] = { ...reasoning, text: reasoning.text + chunk };
		return next;
	}

	const at = textIndex < 0 ? next.length : textIndex;
	next.splice(at, 0, {
		kind: "reasoning",
		text: chunk,
		streaming: false,
		mode: next[at]?.mode,
	});
	return next;
}
