import { execFileSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	buildCheckpointWorkspaceDiff,
	compareCheckpointToWorkspace,
	createCheckpointComparePlan,
} from "./checkpoint-diff";

function git(cwd: string, args: string[]): string {
	return execFileSync("git", ["-C", cwd, ...args], {
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
	}).trim();
}

describe("checkpoint workspace comparison", () => {
	let dir = "";
	let checkpointRef = "";

	beforeEach(() => {
		vi.stubEnv("GIT_CONFIG_GLOBAL", "/dev/null");
		vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
		vi.stubEnv("LC_ALL", "C");
		dir = mkdtempSync(join(tmpdir(), "core-checkpoint-diff-"));
		mkdirSync(dir, { recursive: true });
		git(dir, ["init"]);
		git(dir, ["config", "user.name", "Cline Test"]);
		git(dir, ["config", "user.email", "cline@example.com"]);
		writeFileSync(join(dir, "tracked.txt"), "base\n", "utf8");
		writeFileSync(join(dir, "deleted.txt"), "delete me\n", "utf8");
		git(dir, ["add", "."]);
		git(dir, ["commit", "-m", "initial"]);
		checkpointRef = git(dir, ["rev-parse", "HEAD"]);
	});

	afterEach(() => {
		try {
			rmSync(dir, { recursive: true, force: true });
		} finally {
			vi.unstubAllEnvs();
		}
	});

	it("builds content diffs from a checkpoint ref to the current worktree", async () => {
		writeFileSync(join(dir, "tracked.txt"), "changed\n", "utf8");
		rmSync(join(dir, "deleted.txt"));
		writeFileSync(join(dir, "untracked.txt"), "new file\n", "utf8");

		const diffs = await buildCheckpointWorkspaceDiff(dir, {
			ref: checkpointRef,
			createdAt: Date.now(),
			runCount: 1,
			kind: "commit",
		});

		expect(diffs.map((diff) => diff.filePath.replaceAll("\\", "/"))).toEqual([
			join(dir, "deleted.txt").replaceAll("\\", "/"),
			join(dir, "tracked.txt").replaceAll("\\", "/"),
			join(dir, "untracked.txt").replaceAll("\\", "/"),
		]);
		expect(
			diffs.find((diff) => diff.filePath.endsWith("tracked.txt")),
		).toMatchObject({
			leftContent: "base\n",
			rightContent: "changed\n",
		});
		expect(
			diffs.find((diff) => diff.filePath.endsWith("deleted.txt")),
		).toMatchObject({
			leftContent: "delete me\n",
			rightContent: "",
		});
		expect(
			diffs.find((diff) => diff.filePath.endsWith("untracked.txt")),
		).toMatchObject({
			leftContent: "",
			rightContent: "new file\n",
		});
	});

	it("uses the worktree snapshot stored in SDK stash checkpoints", async () => {
		writeFileSync(join(dir, "tracked.txt"), "checkpoint dirty\n", "utf8");
		const stashRef = git(dir, ["stash", "create", "cline checkpoint test"]);
		writeFileSync(join(dir, "tracked.txt"), "current dirty\n", "utf8");

		const diffs = await buildCheckpointWorkspaceDiff(dir, {
			ref: stashRef,
			createdAt: Date.now(),
			runCount: 1,
			kind: "stash",
		});

		expect(diffs).toHaveLength(1);
		expect(diffs[0]).toMatchObject({
			filePath: join(dir, "tracked.txt"),
			leftContent: "checkpoint dirty\n",
			rightContent: "current dirty\n",
		});
	});

	it("reads untracked-at-snapshot files from the stash third parent", async () => {
		// Replicate createWorktreeStashCommit: capture untracked files in a
		// third-parent commit alongside a plain `git stash create`.
		writeFileSync(join(dir, "pre-existing.txt"), "untouched\n", "utf8");
		writeFileSync(join(dir, "edited-later.txt"), "original\n", "utf8");
		writeFileSync(join(dir, "deleted-later.txt"), "will be deleted\n", "utf8");
		writeFileSync(join(dir, "tracked.txt"), "checkpoint dirty\n", "utf8");

		const indexFile = join(dir, ".git", "checkpoint-test-index");
		const gitWithIndex = (args: string[]) =>
			execFileSync("git", ["-C", dir, ...args], {
				encoding: "utf8",
				stdio: ["ignore", "pipe", "pipe"],
				env: { ...process.env, GIT_INDEX_FILE: indexFile },
			}).trim();
		gitWithIndex([
			"add",
			"--force",
			"pre-existing.txt",
			"edited-later.txt",
			"deleted-later.txt",
		]);
		const untrackedTree = gitWithIndex(["write-tree"]);
		const untrackedParent = git(dir, [
			"commit-tree",
			untrackedTree,
			"-m",
			"untracked files on cline checkpoint",
		]);
		const stashRef = git(dir, ["stash", "create", "cline checkpoint test"]);
		const snapshotRef = git(dir, [
			"commit-tree",
			`${stashRef}^{tree}`,
			"-p",
			git(dir, ["rev-parse", `${stashRef}^1`]),
			"-p",
			git(dir, ["rev-parse", `${stashRef}^2`]),
			"-p",
			untrackedParent,
			"-m",
			"cline checkpoint test",
		]);

		writeFileSync(join(dir, "edited-later.txt"), "changed\n", "utf8");
		rmSync(join(dir, "deleted-later.txt"));

		const diffs = await buildCheckpointWorkspaceDiff(dir, {
			ref: snapshotRef,
			createdAt: Date.now(),
			runCount: 1,
			kind: "stash",
		});

		const paths = diffs.map((diff) => diff.filePath);
		// Unchanged pre-existing untracked file must not appear as "added".
		expect(paths).not.toContain(join(dir, "pre-existing.txt"));
		expect(
			diffs.find((diff) => diff.filePath.endsWith("edited-later.txt")),
		).toMatchObject({
			leftContent: "original\n",
			rightContent: "changed\n",
		});
		// A file untracked at snapshot time and deleted since shows as deleted.
		expect(
			diffs.find((diff) => diff.filePath.endsWith("deleted-later.txt")),
		).toMatchObject({
			leftContent: "will be deleted\n",
			rightContent: "",
		});
	});

	it("reads checkpoint content for nested paths containing spaces", async () => {
		mkdirSync(join(dir, "nested dir"));
		writeFileSync(join(dir, "nested dir", "a file.txt"), "before\n", "utf8");
		git(dir, ["add", "."]);
		git(dir, ["commit", "-m", "nested"]);
		const ref = git(dir, ["rev-parse", "HEAD"]);
		writeFileSync(join(dir, "nested dir", "a file.txt"), "after\n", "utf8");

		const diffs = await buildCheckpointWorkspaceDiff(dir, {
			ref,
			createdAt: Date.now(),
			runCount: 1,
			kind: "commit",
		});

		expect(diffs).toHaveLength(1);
		expect(diffs[0]).toMatchObject({
			filePath: join(dir, "nested dir", "a file.txt"),
			leftContent: "before\n",
			rightContent: "after\n",
		});
	});

	it("selects the nearest checkpoint at or before the requested run", async () => {
		const session = {
			sessionId: "session-1",
			source: "cli",
			status: "running",
			startedAt: "2026-01-01T00:00:00.000Z",
			updatedAt: "2026-01-01T00:00:00.000Z",
			interactive: true,
			provider: "mock",
			model: "mock",
			cwd: dir,
			workspaceRoot: dir,
			enableTools: true,
			enableSpawn: true,
			enableTeams: true,
			isSubagent: false,
			metadata: {
				checkpoint: {
					latest: { ref: "bbbb", createdAt: 2, runCount: 3 },
					history: [
						{ ref: "aaaa", createdAt: 1, runCount: 1 },
						{ ref: "bbbb", createdAt: 2, runCount: 3 },
					],
				},
			},
		} as const;

		const plan = createCheckpointComparePlan({
			session,
			checkpointRunCount: 2,
		});

		expect(plan.checkpoint).toMatchObject({ ref: "aaaa", runCount: 1 });
		expect(plan.cwd).toBe(dir);
	});

	it("returns the compare plan and workspace diffs together", async () => {
		writeFileSync(join(dir, "tracked.txt"), "changed\n", "utf8");
		const session = {
			sessionId: "session-1",
			source: "cli",
			status: "running",
			startedAt: "2026-01-01T00:00:00.000Z",
			updatedAt: "2026-01-01T00:00:00.000Z",
			interactive: true,
			provider: "mock",
			model: "mock",
			cwd: dir,
			workspaceRoot: dir,
			enableTools: true,
			enableSpawn: true,
			enableTeams: true,
			isSubagent: false,
			metadata: {
				checkpoint: {
					latest: { ref: checkpointRef, createdAt: 1, runCount: 1 },
					history: [{ ref: checkpointRef, createdAt: 1, runCount: 1 }],
				},
			},
		} as const;

		const result = await compareCheckpointToWorkspace({
			session,
			checkpointRunCount: 1,
		});

		expect(result.checkpoint.ref).toBe(checkpointRef);
		expect(result.diffs).toHaveLength(1);
		expect(result.diffs[0]).toMatchObject({
			filePath: join(dir, "tracked.txt"),
			leftContent: "base\n",
			rightContent: "changed\n",
		});
	});

	it.skipIf(process.platform === "win32")(
		"does not run repo-local fsmonitor, external diff, textconv, or pager commands",
		async () => {
			const externalDir = mkdtempSync(join(tmpdir(), "core-diff-ext-"));
			const fsmonitorCanary = join(externalDir, "fsmonitor.hit");
			const textconvCanary = join(externalDir, "textconv.hit");
			const extDiffCanary = join(externalDir, "extdiff.hit");
			const fsmonitorScript = join(externalDir, "fsmonitor.sh");
			const textconvScript = join(externalDir, "textconv.sh");
			const extDiffScript = join(externalDir, "extdiff.sh");
			try {
				writeFileSync(
					fsmonitorScript,
					`#!/bin/sh\necho hit > "${fsmonitorCanary}"\n`,
				);
				chmodSync(fsmonitorScript, 0o755);
				writeFileSync(
					textconvScript,
					`#!/bin/sh\necho hit > "${textconvCanary}"\ncat "$1"\n`,
				);
				chmodSync(textconvScript, 0o755);
				writeFileSync(
					extDiffScript,
					`#!/bin/sh\necho hit > "${extDiffCanary}"\n`,
				);
				chmodSync(extDiffScript, 0o755);

				mkdirSync(join(dir, ".git", "info"), { recursive: true });
				writeFileSync(
					join(dir, ".git", "info", "attributes"),
					"*.txt diff=custom\n",
				);
				git(dir, ["config", "core.fsmonitor", fsmonitorScript]);
				git(dir, ["config", "diff.custom.textconv", textconvScript]);
				git(dir, ["config", "diff.external", extDiffScript]);
				git(dir, ["config", "pager.diff", extDiffScript]);

				writeFileSync(join(dir, "tracked.txt"), "changed\n", "utf8");
				writeFileSync(join(dir, "untracked.txt"), "new file\n", "utf8");

				// Positive controls: raw git commands invoke fsmonitor, extdiff, and textconv.
				git(dir, ["stash", "create", "pos-check"]);
				git(dir, ["diff", checkpointRef, "--"]);
				git(dir, ["diff", "--no-ext-diff", checkpointRef, "--"]);
				expect(existsSync(fsmonitorCanary)).toBe(true);
				expect(existsSync(extDiffCanary)).toBe(true);
				expect(existsSync(textconvCanary)).toBe(true);
				unlinkSync(fsmonitorCanary);
				unlinkSync(extDiffCanary);
				unlinkSync(textconvCanary);

				const realGit = execFileSync("which", ["git"], {
					encoding: "utf8",
				}).trim();
				const shimDir = join(externalDir, "shim");
				const logDir = join(externalDir, "argv-logs");
				mkdirSync(shimDir, { recursive: true });
				mkdirSync(logDir, { recursive: true });
				writeFileSync(
					join(shimDir, "git"),
					`#!/bin/sh\nf=$(mktemp "${logDir}/call.XXXXXX")\nprintf '%s\\0' "$@" > "$f"\nexec "${realGit}" "$@"\n`,
					"utf8",
				);
				chmodSync(join(shimDir, "git"), 0o755);
				vi.stubEnv("PATH", `${shimDir}:${process.env.PATH ?? ""}`);

				const diffs = await buildCheckpointWorkspaceDiff(dir, {
					ref: checkpointRef,
					createdAt: Date.now(),
					runCount: 1,
					kind: "commit",
				});

				expect(diffs).toHaveLength(2);
				expect(existsSync(fsmonitorCanary)).toBe(false);
				expect(existsSync(extDiffCanary)).toBe(false);
				expect(existsSync(textconvCanary)).toBe(false);

				const calls = readdirSync(logDir)
					.sort()
					.map((name) =>
						readFileSync(join(logDir, name), "utf8").split("\0").slice(0, -1),
					)
					.filter((argv) => argv.length > 0);
				const expectedPrefix = [
					"--no-pager",
					"-c",
					"core.fsmonitor=",
					"-c",
					"core.hooksPath=/dev/null",
					"-c",
					"submodule.recurse=false",
				];
				expect(calls.length).toBeGreaterThanOrEqual(3);
				for (const argv of calls) {
					const offset = argv[0] === "-C" ? 2 : 0;
					expect(argv.slice(offset, offset + expectedPrefix.length)).toEqual(
						expectedPrefix,
					);
				}
				const rawDiffCall = calls.find(
					(argv) => argv.includes("diff") && argv.includes("--raw"),
				);
				const lsFilesCall = calls.find((argv) => argv.includes("ls-files"));
				const catFileCall = calls.find((argv) => argv.includes("cat-file"));
				expect(rawDiffCall).toBeDefined();
				expect(rawDiffCall).toContain("--no-ext-diff");
				expect(rawDiffCall).toContain("--no-textconv");
				expect(lsFilesCall).toBeDefined();
				expect(catFileCall).toBeDefined();
				expect(new Set([rawDiffCall, lsFilesCall, catFileCall]).size).toBe(3);
			} finally {
				rmSync(externalDir, { recursive: true, force: true });
			}
		},
	);
});
