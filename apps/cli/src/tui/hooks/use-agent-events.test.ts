import type { AgentEvent } from "@cline/core";
import { describe, expect, it, vi } from "vitest";
import type { ChatEntry, InlineStream } from "../types";
import { useAgentEventHandlers } from "./use-agent-events";

vi.mock("react", () => ({
	useCallback: <T>(callback: T) => callback,
	useRef: <T>(current: T) => ({ current }),
}));

function render(events: AgentEvent[]) {
	const entries: ChatEntry[] = [];
	const activeInlineStreamRef = { current: undefined as InlineStream };
	const updateLastEntry = (updater: (entry: ChatEntry) => ChatEntry) => {
		const last = entries.at(-1);
		if (last) entries[entries.length - 1] = updater(last);
	};
	// biome-ignore lint/correctness/useHookAtTopLevel: React hooks are mocked to exercise event handling without a renderer.
	const { handleAgentEvent } = useAgentEventHandlers({
		appendEntry: (entry) => entries.push(entry),
		updateLastEntry,
		updateEntry: (updater) =>
			entries.splice(0, entries.length, ...entries.map(updater)),
		closeInlineStream: () => {
			activeInlineStreamRef.current = undefined;
			updateLastEntry((entry) =>
				"streaming" in entry && entry.streaming
					? ({ ...entry, streaming: false } as ChatEntry)
					: entry,
			);
		},
		activeInlineStreamRef,
		setIsRunning: vi.fn(),
		setIsStreaming: vi.fn(),
		addUsageDelta: vi.fn(),
		onTurnErrorReported: vi.fn(),
		verbose: false,
	});
	for (const event of events) handleAgentEvent(event);
	return entries.map((entry) =>
		"text" in entry ? `${entry.kind}:${entry.text}` : entry.kind,
	);
}

const turn = (iteration: number): AgentEvent => ({
	type: "iteration_start",
	iteration,
});
const text = (chunk: string): AgentEvent => ({
	type: "content_start",
	contentType: "text",
	text: chunk,
});
const reasoning = (chunk: string): AgentEvent => ({
	type: "content_start",
	contentType: "reasoning",
	reasoning: chunk,
});
const textEnd: AgentEvent = { type: "content_end", contentType: "text" };
const reasoningEnd: AgentEvent = {
	type: "content_end",
	contentType: "reasoning",
};
const tool: AgentEvent = {
	type: "content_start",
	contentType: "tool",
	toolName: "read_files",
	toolCallId: "call-1",
};

describe("useAgentEventHandlers transcript rows", () => {
	it.each<[string, AgentEvent[], string[]]>([
		[
			"reasoning only",
			[turn(1), reasoning("Let me "), reasoning("check."), reasoningEnd],
			["reasoning:Let me check."],
		],
		[
			"text only",
			[turn(1), text("Hi"), text(" there."), textEnd],
			["assistant_text:Hi there."],
		],
		[
			"reasoning then text",
			[turn(1), reasoning("Checking."), text("Done."), textEnd, reasoningEnd],
			["reasoning:Checking.", "assistant_text:Done."],
		],
		[
			"text, reasoning, text",
			[turn(1), text("Not"), reasoning("list."), text(" complete."), textEnd],
			["assistant_text:Not complete."],
		],
		[
			"redacted reasoning after text",
			[
				turn(1),
				text("Not"),
				{ type: "content_start", contentType: "reasoning", redacted: true },
				text(" complete."),
			],
			["assistant_text:Not complete."],
		],
		[
			"reasoning end while text streams",
			[
				turn(1),
				reasoning("Checking."),
				text("Not"),
				reasoningEnd,
				text(" complete."),
			],
			["reasoning:Checking.", "assistant_text:Not complete."],
		],
		[
			"reasoning after a tool call in the same turn",
			[turn(1), text("Reading."), tool, reasoning("Hmm."), text("Next.")],
			["assistant_text:Reading.", "tool_call", "assistant_text:Next."],
		],
		[
			"reasoning in a later turn",
			[
				turn(1),
				text("First."),
				reasoning("late"),
				textEnd,
				turn(2),
				reasoning("Rethinking."),
				text("Second."),
			],
			[
				"assistant_text:First.",
				"reasoning:Rethinking.",
				"assistant_text:Second.",
			],
		],
	])("%s", (_name, events, expected) => {
		expect(render(events)).toEqual(expected);
	});
});
