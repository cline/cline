import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { getFileIndex } from "./file-indexer";

// The index is built inside a worker thread in normal use, so the worker path
// has to produce the same names as the in-process path.
//
// This file does not assert on the worker's message protocol. That protocol is
// being changed by an open upstream pull request (#15757, "don't attach the file
// indexer to a host worker's parentPort"), which also adds coverage of it.
// Asserting today's protocol here would break as soon as that change lands.
//
// The names below only differ between the two index paths when ripgrep builds
// the index. Without ripgrep on PATH the index falls back to walking the
// directory, which already reports the names exactly, so the case would pass
// without reaching the changed code.
const hasRipgrep = (() => {
	// Probe the capability the index actually uses, not just the binary's
	// presence: a ripgrep that cannot list files would leave the index on the
	// directory-walk fallback, and the framing cases below would pass without
	// reaching the changed code.
	const probe = mkdtempSync(path.join(os.tmpdir(), "core-file-index-rg-"));
	try {
		// ripgrep exits 1 when it matches nothing, so the probe directory needs
		// one file for a successful listing to be distinguishable from a failure.
		writeFileSync(path.join(probe, "probe.txt"), "x\n", "utf8");
		// The flags here are the ones the index uses. --no-ignore is deliberately
		// not passed: an ignore rule above the temporary directory can hide the
		// probe file, and the index's own ripgrep call would then list nothing
		// either and fall back to the directory walk. Ignoring the rule in the
		// probe would report ripgrep as usable while the cases below passed
		// without reaching the changed code. Skipping them is the safe direction.
		return (
			spawnSync("rg", ["--files", "--hidden", "--null", "-g", "!.git"], {
				cwd: probe,
				stdio: "ignore",
			}).status === 0
		);
	} finally {
		rmSync(probe, { recursive: true, force: true });
	}
})();

describe("file index through the worker client", () => {
	it.skipIf(!hasRipgrep)(
		"indexes filenames with whitespace through the public API",
		async () => {
			const cwd = await mkdtemp(
				path.join(os.tmpdir(), "core-file-index-worker-"),
			);
			try {
				const filename =
					process.platform === "win32" ? "two words.txt" : " leading.txt";
				await writeFile(path.join(cwd, filename), "x\n", "utf8");
				if (process.platform !== "win32") {
					await writeFile(path.join(cwd, "trailing "), "x\n", "utf8");
				}
				await writeFile(path.join(cwd, "plain.txt"), "x\n", "utf8");
				const index = await getFileIndex(cwd, { ttlMs: 0 });
				expect(index.has(filename)).toBe(true);
				if (process.platform !== "win32") {
					expect(index.has("trailing ")).toBe(true);
				}
				expect(index.has("plain.txt")).toBe(true);
				expect(index.size).toBe(process.platform === "win32" ? 2 : 3);
			} finally {
				await rm(cwd, { recursive: true, force: true });
			}
		},
	);
});
