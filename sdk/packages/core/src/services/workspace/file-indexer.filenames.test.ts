import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { getFileIndex } from "./file-indexer";

// The workspace index must contain the names of the files that are actually on
// disk. Building it from ripgrep's output is only correct if the output is
// framed so that a filename cannot be split or altered on the way in:
//   - ripgrep separates paths with newlines by default, so a filename that
//     contains a line feed arrives as two records;
//   - trimming a record removes whitespace that is part of the filename;
//   - rewriting every backslash turns a literal backslash in a POSIX filename
//     into a path separator.
//
// The worker is disabled here so the ripgrep path runs in this process. The
// worker client is exercised by file-indexer.worker.test.ts; its message
// protocol is covered upstream, in #15757.
vi.mock("node:worker_threads", async () => {
	const actual = await vi.importActual<typeof import("node:worker_threads")>(
		"node:worker_threads",
	);
	return { ...actual, isMainThread: false, parentPort: null };
});

// Win32 does not allow a name to end with a space or a period, and it excludes
// the characters 1 to 31, so a tab, a line feed and a carriage return cannot be
// part of a name there. The Windows shell also trims spaces at the start of a
// name and the Win32 naming rules do not settle that case, so the leading-space
// case is skipped there too rather than rely on a name the filesystem may not
// store.
const isWindows = process.platform === "win32";

// The cases that concern the ripgrep framing only mean something when ripgrep
// is what builds the index. Without ripgrep on PATH the index falls back to
// walking the directory, which already reports the names exactly, so they would
// pass without ever reaching the changed code. They are skipped instead, so a
// run without ripgrep reports them as skipped rather than passing without
// testing anything.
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

async function createWorkspace(): Promise<string> {
	return await mkdtemp(path.join(os.tmpdir(), "core-file-index-"));
}

/**
 * The name the filesystem actually stores for `name`.
 *
 * Some filesystems normalise what they store, so the name that comes back
 * from the directory is the one the index has to agree with.
 */
async function storedName(dir: string, name: string): Promise<string> {
	const entries = await readdir(dir);
	const match = entries.find(
		(entry) => entry.normalize("NFC") === name.normalize("NFC"),
	);
	if (match === undefined) {
		throw new Error(`file ${name} was not created`);
	}
	return match;
}

describe.skipIf(!hasRipgrep)(
	"file index filename fidelity through ripgrep",
	() => {
		it.skipIf(isWindows)(
			"indexes a filename with a leading space",
			async () => {
				const cwd = await createWorkspace();
				try {
					await writeFile(path.join(cwd, " leading.txt"), "x\n", "utf8");
					const index = await getFileIndex(cwd, { ttlMs: 0 });
					expect(index.has(" leading.txt")).toBe(true);
				} finally {
					await rm(cwd, { recursive: true, force: true });
				}
			},
		);

		it.skipIf(isWindows)(
			"indexes a filename with a trailing space",
			async () => {
				const cwd = await createWorkspace();
				try {
					await writeFile(path.join(cwd, "trailing "), "x\n", "utf8");
					const index = await getFileIndex(cwd, { ttlMs: 0 });
					expect(index.has("trailing ")).toBe(true);
				} finally {
					await rm(cwd, { recursive: true, force: true });
				}
			},
		);

		it.skipIf(isWindows)(
			"keeps a file and its leading-space variant apart",
			async () => {
				const cwd = await createWorkspace();
				try {
					await writeFile(path.join(cwd, "plain.txt"), "a\n", "utf8");
					await writeFile(path.join(cwd, " plain.txt"), "b\n", "utf8");
					const index = await getFileIndex(cwd, { ttlMs: 0 });
					expect(index.has("plain.txt")).toBe(true);
					expect(index.has(" plain.txt")).toBe(true);
					expect(index.size).toBe(2);
				} finally {
					await rm(cwd, { recursive: true, force: true });
				}
			},
		);

		it.skipIf(isWindows)("indexes a filename with a tab", async () => {
			const cwd = await createWorkspace();
			try {
				await writeFile(path.join(cwd, "tab\there.txt"), "x\n", "utf8");
				const index = await getFileIndex(cwd, { ttlMs: 0 });
				expect(index.has("tab\there.txt")).toBe(true);
			} finally {
				await rm(cwd, { recursive: true, force: true });
			}
		});

		it.skipIf(isWindows)("indexes a filename with a line feed", async () => {
			const cwd = await createWorkspace();
			try {
				await writeFile(path.join(cwd, "line\nfeed.txt"), "x\n", "utf8");
				const index = await getFileIndex(cwd, { ttlMs: 0 });
				expect(index.has("line\nfeed.txt")).toBe(true);
			} finally {
				await rm(cwd, { recursive: true, force: true });
			}
		});

		it.skipIf(isWindows)(
			"indexes a filename with a carriage return",
			async () => {
				const cwd = await createWorkspace();
				try {
					await writeFile(
						path.join(cwd, "carriage\rreturn.txt"),
						"x\n",
						"utf8",
					);
					const index = await getFileIndex(cwd, { ttlMs: 0 });
					expect(index.has("carriage\rreturn.txt")).toBe(true);
				} finally {
					await rm(cwd, { recursive: true, force: true });
				}
			},
		);

		it.skipIf(isWindows)(
			"keeps a literal backslash in a POSIX filename",
			async () => {
				const cwd = await createWorkspace();
				try {
					await writeFile(path.join(cwd, "back\\slash.txt"), "x\n", "utf8");
					const index = await getFileIndex(cwd, { ttlMs: 0 });
					expect(index.has("back\\slash.txt")).toBe(true);
					// The rewritten form names a file that does not exist.
					expect(index.has("back/slash.txt")).toBe(false);
				} finally {
					await rm(cwd, { recursive: true, force: true });
				}
			},
		);

		it("does not invent names that no file has", async () => {
			const cwd = await createWorkspace();
			try {
				const filename = isWindows ? "two words.txt" : " leading.txt";
				await writeFile(path.join(cwd, filename), "x\n", "utf8");
				if (!isWindows) {
					await writeFile(path.join(cwd, "back\\slash.txt"), "x\n", "utf8");
				}
				const index = await getFileIndex(cwd, { ttlMs: 0 });
				// Every index entry has to name a file that exists.
				for (const entry of index) {
					const absolute = path.join(cwd, entry);
					expect(
						existsSync(absolute),
						`index names a file that does not exist: ${JSON.stringify(entry)}`,
					).toBe(true);
				}
			} finally {
				await rm(cwd, { recursive: true, force: true });
			}
		});
	},
);

describe("file index behaviour that does not depend on ripgrep", () => {
	it("indexes a filename with an internal space", async () => {
		const cwd = await createWorkspace();
		try {
			await writeFile(path.join(cwd, "two words.txt"), "x\n", "utf8");
			const index = await getFileIndex(cwd, { ttlMs: 0 });
			expect(index.has("two words.txt")).toBe(true);
		} finally {
			await rm(cwd, { recursive: true, force: true });
		}
	});

	it("indexes a nested path whose directory name contains a space", async () => {
		const cwd = await createWorkspace();
		try {
			await mkdir(path.join(cwd, "dir with space"), { recursive: true });
			await writeFile(
				path.join(cwd, "dir with space", "inner.txt"),
				"x\n",
				"utf8",
			);
			const index = await getFileIndex(cwd, { ttlMs: 0 });
			expect(index.has("dir with space/inner.txt")).toBe(true);
		} finally {
			await rm(cwd, { recursive: true, force: true });
		}
	});

	it("indexes Unicode names in the Basic Multilingual Plane", async () => {
		const cwd = await createWorkspace();
		try {
			await writeFile(path.join(cwd, "café.txt"), "x\n", "utf8");
			const name = await storedName(cwd, "café.txt");
			const index = await getFileIndex(cwd, { ttlMs: 0 });
			expect(index.has(name)).toBe(true);
		} finally {
			await rm(cwd, { recursive: true, force: true });
		}
	});

	it("indexes Unicode names outside the Basic Multilingual Plane", async () => {
		const cwd = await createWorkspace();
		try {
			await writeFile(path.join(cwd, "emoji😀.txt"), "x\n", "utf8");
			const index = await getFileIndex(cwd, { ttlMs: 0 });
			expect(index.has("emoji😀.txt")).toBe(true);
		} finally {
			await rm(cwd, { recursive: true, force: true });
		}
	});

	it("indexes hidden files", async () => {
		const cwd = await createWorkspace();
		try {
			await writeFile(path.join(cwd, ".hidden.txt"), "x\n", "utf8");
			const index = await getFileIndex(cwd, { ttlMs: 0 });
			expect(index.has(".hidden.txt")).toBe(true);
		} finally {
			await rm(cwd, { recursive: true, force: true });
		}
	});

	it("indexes ordinary nested paths", async () => {
		const cwd = await createWorkspace();
		try {
			await mkdir(path.join(cwd, "src", "deep"), { recursive: true });
			await writeFile(path.join(cwd, "src", "deep", "main.ts"), "x\n", "utf8");
			const index = await getFileIndex(cwd, { ttlMs: 0 });
			expect(index.has("src/deep/main.ts")).toBe(true);
		} finally {
			await rm(cwd, { recursive: true, force: true });
		}
	});
	it("excludes the .git directory", async () => {
		const cwd = await createWorkspace();
		try {
			await mkdir(path.join(cwd, ".git"), { recursive: true });
			await writeFile(path.join(cwd, ".git", "config"), "x\n", "utf8");
			await writeFile(path.join(cwd, "kept.txt"), "x\n", "utf8");
			const index = await getFileIndex(cwd, { ttlMs: 0 });
			expect(index.has(".git/config")).toBe(false);
			expect(index.has("kept.txt")).toBe(true);
		} finally {
			await rm(cwd, { recursive: true, force: true });
		}
	});

	it("returns an empty index for an empty workspace", async () => {
		const cwd = await createWorkspace();
		try {
			const index = await getFileIndex(cwd, { ttlMs: 0 });
			expect(index.size).toBe(0);
		} finally {
			await rm(cwd, { recursive: true, force: true });
		}
	});

	it("reuses the cached index for the same workspace", async () => {
		const cwd = await createWorkspace();
		try {
			await writeFile(path.join(cwd, "cached.txt"), "x\n", "utf8");
			const first = await getFileIndex(cwd, { ttlMs: 60_000 });
			const second = await getFileIndex(cwd, { ttlMs: 60_000 });
			expect(second).toBe(first);
		} finally {
			await rm(cwd, { recursive: true, force: true });
		}
	});

	it("rebuilds the index when the cache is expired", async () => {
		const cwd = await createWorkspace();
		try {
			await writeFile(path.join(cwd, "first.txt"), "x\n", "utf8");
			const first = await getFileIndex(cwd, { ttlMs: 60_000 });
			await writeFile(path.join(cwd, "second.txt"), "x\n", "utf8");
			const rebuilt = await getFileIndex(cwd, { ttlMs: 0 });
			expect(rebuilt).not.toBe(first);
			expect(rebuilt.has("second.txt")).toBe(true);
		} finally {
			await rm(cwd, { recursive: true, force: true });
		}
	});

	it("keeps exact names when the index falls back to a directory walk", async () => {
		const cwd = await createWorkspace();
		const originalPath = process.env.PATH;
		try {
			const filename = isWindows ? "two words.txt" : " leading.txt";
			await writeFile(path.join(cwd, filename), "x\n", "utf8");
			if (!isWindows) {
				await writeFile(path.join(cwd, "back\\slash.txt"), "x\n", "utf8");
			}
			// Without ripgrep on PATH the index falls back to walking the
			// directory, which reads the names the filesystem reports.
			process.env.PATH = path.join(cwd, "no-ripgrep-here");
			const index = await getFileIndex(cwd, { ttlMs: 0 });
			expect(index.has(filename)).toBe(true);
			if (!isWindows) {
				expect(index.has("back\\slash.txt")).toBe(true);
			}
		} finally {
			process.env.PATH = originalPath;
			await rm(cwd, { recursive: true, force: true });
		}
	});
});
