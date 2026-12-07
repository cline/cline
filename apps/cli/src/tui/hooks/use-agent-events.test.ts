import type { AgentEvent } from "@cline/core";
import { describe, expect, it, vi } from "vitest";
import type { ChatEntry, InlineStream } from "../types";
import { useAgentEventHandlers } from "./use-agent-events";

vi.mock("react", () => ({
	useCallback: <T>(callback: T) => callback,
	useRef: <T>(current: T) => ({ current }),
}));

function setup() {
	let entries: ChatEntry[] = [];
	const activeInlineStreamRef = { current: undefined as InlineStream };
	const updateLastEntry = (updater: (prev: ChatEntry) => ChatEntry) => {
		const last = entries.at(-1);
		if (last) entries = [...entries.slice(0, -1), updater(last)];
	};
	// biome-ignore lint/correctness/useHookAtTopLevel: React hooks are mocked to exercise event handling without a renderer.
	const { handleAgentEvent } = useAgentEventHandlers({
		appendEntry: (entry) => {
			entries = [...entries, entry];
		},
		updateLastEntry,
		updateEntry: (updater) => {
			entries = entries.map(updater);
		},
		updateEntries: (updater) => {
			entries = updater(entries);
		},
		closeInlineStream: () => {
			activeInlineStreamRef.current = undefined;
			updateLastEntry((prev) =>
				"streaming" in prev ? { ...prev, streaming: false } : prev,
			);
		},
		activeInlineStreamRef,
		setIsRunning: vi.fn(),
		setIsStreaming: vi.fn(),
		addUsageDelta: vi.fn(),
		onTurnErrorReported: vi.fn(),
		verbose: false,
	});
	return {
		send: (...events: AgentEvent[]) => events.forEach(handleAgentEvent),
		rows: () =>
			entries.map((entry) => [entry.kind, "text" in entry && entry.text]),
	};
}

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
const nextIteration: AgentEvent = { type: "iteration_start", iteration: 2 };

describe("useAgentEventHandlers reasoning and text rows", () => {
	it("keeps text only output in one row", () => {
		const { send, rows } = setup();
		send(text("Not"), text(" complete."));
		expect(rows()).toEqual([["assistant_text", "Not complete."]]);
	});

	it("puts leading reasoning in its own row above the text", () => {
		const { send, rows } = setup();
		send(reasoning("Let me "), reasoning("check."), text("Done."));
		expect(rows()).toEqual([
			["reasoning", "Let me check."],
			["assistant_text", "Done."],
		]);
	});

	it("moves reasoning that interrupts text above it instead of splitting the text", () => {
		const { send, rows } = setup();
		send(text("Not"), reasoning("list."), text(" complete."));
		expect(rows()).toEqual([
			["reasoning", "list."],
			["assistant_text", "Not complete."],
		]);
	});

	it("appends late reasoning to the reasoning row of the same message", () => {
		const { send, rows } = setup();
		send(
			reasoning("First."),
			text("The answer"),
			reasoning(" Second."),
			text(" is 4."),
		);
		expect(rows()).toEqual([
			["reasoning", "First. Second."],
			["assistant_text", "The answer is 4."],
		]);
	});

	it("never merges late reasoning into an earlier iteration's row", () => {
		const { send, rows } = setup();
		send(
			reasoning("Plan."),
			nextIteration,
			text("Hi"),
			reasoning("late."),
			text(" there."),
		);
		expect(rows()).toEqual([
			["reasoning", "Plan."],
			["reasoning", "late."],
			["assistant_text", "Hi there."],
		]);
	});

	it("starts fresh rows for a new iteration after text", () => {
		const { send, rows } = setup();
		send(
			text("First."),
			nextIteration,
			reasoning("Next thought."),
			text("Second."),
		);
		expect(rows()).toEqual([
			["assistant_text", "First."],
			["reasoning", "Next thought."],
			["assistant_text", "Second."],
		]);
	});
});
