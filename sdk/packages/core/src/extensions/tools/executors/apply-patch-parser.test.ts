import { describe, expect, it } from "vitest";
import { PatchParser } from "./apply-patch-parser";

function parseReplacement(fileLine: string, oldLine: string) {
	return new PatchParser(
		[
			"*** Update File: data.txt",
			"@@",
			`-${oldLine}`,
			"+replacement",
			"*** End Patch",
		],
		{ "data.txt": fileLine },
	).parse().patch;
}

describe("apply_patch context matching", () => {
	const longLine = "x".repeat(6000);

	it("skips oversized context when the full line does not match", () => {
		const patch = parseReplacement(
			`${longLine} existing`,
			`${longLine} expected`,
		);

		expect(patch.actions["data.txt"]?.chunks).toEqual([]);
		expect(patch.warnings?.[0]?.message).toContain("Chunk skipped");
	});

	it.each([
		{ kind: "exact", fileLine: longLine },
		{ kind: "whitespace-normalized", fileLine: `${longLine}  ` },
	])("accepts $kind oversized context", ({ fileLine }) => {
		const patch = parseReplacement(fileLine, longLine);

		expect(patch.actions["data.txt"]?.chunks[0]?.origIndex).toBe(0);
		expect(patch.warnings).toBeUndefined();
	});

	it("still accepts ordinary fuzzy matches below the size limit", () => {
		const patch = parseReplacement("spelling correct", "spelling corect");

		expect(patch.actions["data.txt"]?.chunks[0]?.origIndex).toBe(0);
		expect(patch.warnings).toBeUndefined();
	});
});
