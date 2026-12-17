import { describe, expect, it } from "vitest";
import { runSubprocessEvent } from "./subprocess-runner";

// A hook writes its result to stdout and the runner decodes those bytes.
// Decoding every chunk on its own replaces a multi-byte character whose bytes
// straddle two chunks, so the JSON the hook emitted is not the JSON the runner
// parses, and a hook that cancels a run or injects context loses the non-ASCII
// part of what it said.
//
// The children below write one buffer in segments with a delay between them,
// so the runner normally drains the pipe between two writes and sees them as
// two chunks. The split offset is chosen by the test, which is what makes
// "split the character after its first byte" reproducible instead of a hope
// about where the OS broke a read.
//
// The delay is a timing assumption, not a guarantee: if a platform coalesced
// the two writes into a single chunk, these cases would also pass against the
// unfixed runner and would no longer show anything. They assert the decoded
// result for the chosen split point, not the chunking itself.

/** Delay between two segments. Long enough that the runner drains the pipe in between. */
const SEGMENT_DELAY_MS = 60;

const RUN_TIMEOUT_MS = 10_000;

/** Writes `text` to the given stream as one write per segment, cut at `offsets`. */
function segmentWriter(
	stream: "stdout" | "stderr",
	text: string,
	offsets: number[],
	prefix = "w",
): string {
	return [
		`const ${prefix}Bytes = Buffer.from(${JSON.stringify(text)}, "utf8");`,
		`const ${prefix}Offsets = ${JSON.stringify(offsets)};`,
		`const ${prefix}Parts = [];`,
		`let ${prefix}Start = 0;`,
		`for (const off of ${prefix}Offsets) { ${prefix}Parts.push(${prefix}Bytes.subarray(${prefix}Start, off)); ${prefix}Start = off; }`,
		`${prefix}Parts.push(${prefix}Bytes.subarray(${prefix}Start));`,
		`let ${prefix}Index = 0;`,
		`const ${prefix}Tick = () => {`,
		`	if (${prefix}Index >= ${prefix}Parts.length) return;`,
		`	process.${stream}.write(${prefix}Parts[${prefix}Index]);`,
		`	${prefix}Index += 1;`,
		`	if (${prefix}Index < ${prefix}Parts.length) setTimeout(${prefix}Tick, ${SEGMENT_DELAY_MS});`,
		`};`,
		`${prefix}Tick();`,
	].join("\n");
}

/** Writes `text` to stdout as one write per segment, cut at `offsets`. */
function stdoutSegmentWriter(text: string, offsets: number[]): string {
	return segmentWriter("stdout", text, offsets);
}

/**
 * The byte offsets just after each byte of `char` inside `text`, which are the
 * places where a character can be cut in half by a chunk boundary.
 */
function internalBoundaries(text: string, char: string): number[] {
	const bytes = Buffer.from(text, "utf8");
	const charBytes = Buffer.from(char, "utf8");
	const index = bytes.indexOf(charBytes);
	expect(index).toBeGreaterThanOrEqual(0);
	return Array.from(
		{ length: charBytes.length },
		(_, position) => index + position + 1,
	);
}

async function runWith(script: string, timeoutMs = RUN_TIMEOUT_MS) {
	return await runSubprocessEvent(
		{},
		{ command: [process.execPath, "-e", script], timeoutMs },
	);
}

describe("runSubprocessEvent UTF-8 chunk boundaries", () => {
	it("preserves a two-byte character split at every internal byte boundary", async () => {
		const text = '{"t":"é"}';
		for (const boundary of internalBoundaries(text, "é")) {
			const result = await runWith(stdoutSegmentWriter(text, [boundary]));
			expect(result?.parseError, `boundary ${boundary}`).toBeUndefined();
			expect(result?.parsedJson, `boundary ${boundary}`).toEqual({
				t: "é",
			});
		}
	});

	it("preserves a three-byte character split at every internal byte boundary", async () => {
		const text = '{"t":"中"}';
		for (const boundary of internalBoundaries(text, "中")) {
			const result = await runWith(stdoutSegmentWriter(text, [boundary]));
			expect(result?.parseError, `boundary ${boundary}`).toBeUndefined();
			expect(result?.parsedJson, `boundary ${boundary}`).toEqual({
				t: "中",
			});
		}
	});

	it("preserves a four-byte character split at every internal byte boundary", async () => {
		const text = '{"e":"😀"}';
		for (const boundary of internalBoundaries(text, "😀")) {
			const result = await runWith(stdoutSegmentWriter(text, [boundary]));
			expect(result?.parseError, `boundary ${boundary}`).toBeUndefined();
			expect(result?.parsedJson, `boundary ${boundary}`).toEqual({
				e: "😀",
			});
		}
	});

	it("preserves a character distributed over more than two chunks", async () => {
		const text = '{"t":"中"}';
		const result = await runWith(
			stdoutSegmentWriter(text, internalBoundaries(text, "中")),
		);
		expect(result?.parseError).toBeUndefined();
		expect(result?.parsedJson).toEqual({ t: "中" });
	});

	it("preserves several multi-byte characters in one output", async () => {
		const text = '{"a":"é","b":"中","c":"😀"}';
		const boundaries = [
			...internalBoundaries(text, "é"),
			...internalBoundaries(text, "中"),
			...internalBoundaries(text, "😀"),
		];
		const result = await runWith(stdoutSegmentWriter(text, boundaries));
		expect(result?.parseError).toBeUndefined();
		expect(result?.parsedJson).toEqual({ a: "é", b: "中", c: "😀" });
	});

	it("preserves mixed ASCII, CJK and emoji output", async () => {
		const text = '{"s":"ascii","c":"漢字","e":"😀"}';
		const boundaries = [
			...internalBoundaries(text, "漢"),
			...internalBoundaries(text, "字"),
			...internalBoundaries(text, "😀"),
		];
		const result = await runWith(stdoutSegmentWriter(text, boundaries));
		expect(result?.parseError).toBeUndefined();
		expect(result?.parsedJson).toEqual({
			s: "ascii",
			c: "漢字",
			e: "😀",
		});
	});

	it("decodes stdout and stderr independently", async () => {
		const outText = '{"t":"中"}';
		const errText = "警告😀";
		const script = [
			segmentWriter(
				"stdout",
				outText,
				internalBoundaries(outText, "中"),
				"out",
			),
			segmentWriter(
				"stderr",
				errText,
				internalBoundaries(errText, "😀"),
				"err",
			),
		].join("\n");
		const result = await runWith(script);
		expect(result?.parseError).toBeUndefined();
		expect(result?.parsedJson).toEqual({ t: "中" });
		// The child's stderr can carry a runtime banner of its own, so compare
		// the last line rather than the whole stream.
		const stderrLines = (result?.stderr ?? "").trim().split("\n");
		expect(stderrLines[stderrLines.length - 1]).toBe(errText);
	});

	it("preserves a multi-byte character in HOOK_CONTROL output", async () => {
		const text = '{"reason":"停止😀"}';
		const script = stdoutSegmentWriter(
			`HOOK_CONTROL\t${text}\n`,
			internalBoundaries(`HOOK_CONTROL\t${text}`, "😀"),
		);
		const result = await runWith(script);
		expect(result?.parseError).toBeUndefined();
		expect(result?.parsedJson).toEqual({ reason: "停止😀" });
	});

	it("keeps ASCII output correct across chunk boundaries", async () => {
		const text = '{"a":"xy"}';
		const result = await runWith(stdoutSegmentWriter(text, [8]));
		expect(result?.parseError).toBeUndefined();
		expect(result?.parsedJson).toEqual({ a: "xy" });
	});

	it("reports an incomplete UTF-8 sequence at EOF as a replacement character", async () => {
		// Node's contract for malformed UTF-8: a replacement character, not a
		// silent drop and not an exception. The decoder must not change this.
		const script = `process.stdout.write(Buffer.from([0xe4, 0xb8]));`;
		const result = await runWith(script);
		expect(result?.stdout).toBe("�");
		expect(result?.parseError).toBeDefined();
	});

	it("reports an invalid UTF-8 byte as a replacement character", async () => {
		const script = `process.stdout.write(Buffer.from([0xff, 0x41]));`;
		const result = await runWith(script);
		expect(result?.stdout).toBe("�A");
	});

	it("settles on timeout with the output it received", async () => {
		const text = '{"t":"中"}';
		const script = [
			stdoutSegmentWriter(text, internalBoundaries(text, "中")),
			`setTimeout(() => {}, 10000);`,
		].join("\n");
		const result = await runWith(script, 1_000);
		expect(result?.timedOut).toBe(true);
		expect(result?.parsedJson).toEqual({ t: "中" });
	});

	it("decodes output that arrives before the exit fallback settles", async () => {
		// A grandchild inherits the stdout pipe and outlives the child, so the
		// pipe never reaches EOF. The grandchild is detached and unreferenced, so
		// the child itself exits at once and the runner settles on the exit
		// fallback rather than on "close".
		const text = '{"t":"中"}';
		const script = [
			`const { spawn } = require("node:child_process");`,
			`const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 3000)"], { stdio: ["ignore", "inherit", "ignore"], detached: true });`,
			`child.unref();`,
			stdoutSegmentWriter(text, internalBoundaries(text, "中")),
		].join("\n");
		const result = await runWith(script);
		expect(result?.parseError).toBeUndefined();
		expect(result?.parsedJson).toEqual({ t: "中" });
	});

	it("flushes a partial sequence when the exit fallback settles", async () => {
		// The same shape as above, but the last write ends in the middle of a
		// character. The decoders are flushed where the result settles, so the
		// incomplete sequence is reported as a replacement character rather than
		// dropped. Without that flush the settled output would be empty.
		const script = [
			`const { spawn } = require("node:child_process");`,
			`const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 3000)"], { stdio: ["ignore", "inherit", "ignore"], detached: true });`,
			`child.unref();`,
			`process.stdout.write(Buffer.from([0xe4, 0xb8]));`,
		].join("\n");
		const result = await runWith(script);
		expect(result?.stdout).toBe("\uFFFD");
	});
});

/** Deterministic PRNG so the property cases are reproducible. */
function mulberry32(seed: number): () => number {
	let state = seed;
	return () => {
		state |= 0;
		state = (state + 0x6d2b79f5) | 0;
		let t = Math.imul(state ^ (state >>> 15), 1 | state);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

describe("runSubprocessEvent UTF-8 partition property", () => {
	it("decodes every partition of a multi-byte string to the same text", async () => {
		const random = mulberry32(20261204);
		const alphabet = ["a", "é", "中", "😀", "漢", "ß"];
		for (let iteration = 0; iteration < 12; iteration++) {
			let text = '{"v":"';
			const length = 2 + Math.floor(random() * 3);
			for (let index = 0; index < length; index++) {
				text += alphabet[Math.floor(random() * alphabet.length)];
			}
			text += '"}';
			const bytes = Buffer.from(text, "utf8");
			// Cut the buffer at random interior points: every character that
			// spans a cut must survive the round trip.
			const cuts = new Set<number>();
			while (cuts.size < 3 && bytes.length > 2) {
				cuts.add(1 + Math.floor(random() * (bytes.length - 1)));
			}
			const offsets = [...cuts].sort((left, right) => left - right);
			const result = await runWith(stdoutSegmentWriter(text, offsets));
			expect(result?.parseError, `cuts ${offsets.join(",")}`).toBeUndefined();
			expect(result?.parsedJson, `cuts ${offsets.join(",")}`).toEqual(
				JSON.parse(text),
			);
		}
	});
});
