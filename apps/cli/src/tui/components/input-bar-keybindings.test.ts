import { defaultTextareaKeyBindings, parseKeypress } from "@opentui/core";
import { describe, expect, it } from "vitest";
import { INPUT_KEY_BINDINGS } from "./input-bar";

function parse(input: string) {
	const key = parseKeypress(input, { useKittyKeyboard: true });
	if (!key) throw new Error(`OpenTUI did not parse ${JSON.stringify(input)}`);
	return key;
}

// Mirrors OpenTUI's keybinding merge: custom bindings replace matching default entries.
function resolveAction(key: ReturnType<typeof parse>): string | undefined {
	const matches = (binding: {
		name: string;
		ctrl?: boolean;
		shift?: boolean;
		meta?: boolean;
		super?: boolean;
	}) =>
		binding.name === key.name &&
		Boolean(binding.ctrl) === key.ctrl &&
		Boolean(binding.shift) === key.shift &&
		Boolean(binding.meta) === key.meta &&
		Boolean(binding.super) === Boolean(key.super);
	return (
		[...defaultTextareaKeyBindings, ...INPUT_KEY_BINDINGS]
			.filter(matches)
			.at(-1)?.action ?? undefined
	);
}

describe("prompt input key bindings", () => {
	it.each([
		["plain Enter (CR)", "\r", "return"],
		["Kitty enhanced/numpad Enter", "\x1b[57414u", "kpenter"],
		["Kitty Enter", "\x1b[13u", "return"],
		["line feed", "\n", "linefeed"],
	])("submits on %s", (_label, input, expectedName) => {
		const key = parse(input);
		expect(key.name).toBe(expectedName);
		expect(resolveAction(key)).toBe("submit");
	});

	it.each([
		["shift", "\x1b[57414;2u"],
		["ctrl", "\x1b[57414;5u"],
		["meta", "\x1b[57414;3u"],
	])("inserts a newline on %s + numpad Enter", (_modifier, input) => {
		const key = parse(input);
		expect(key.name).toBe("kpenter");
		expect(resolveAction(key)).toBe("newline");
	});

	it.each([
		["shift", "\x1b[13;2u"],
		["ctrl", "\x1b[13;5u"],
		["meta", "\x1b[13;3u"],
	])("inserts a newline on %s + Enter", (_modifier, input) => {
		const key = parse(input);
		expect(key.name).toBe("return");
		expect(resolveAction(key)).toBe("newline");
	});

	it("inserts a newline on meta + line feed", () => {
		const key = parse("\x1b\n");
		expect(key.name).toBe("linefeed");
		expect(key.meta).toBe(true);
		expect(resolveAction(key)).toBe("newline");
	});
});
