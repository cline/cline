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
import { describe, expect, it, vi } from "vitest";
import {
	isSameRepoStatus,
	parseGitHubRepoFullName,
	readGitOriginUrl,
	readRepoStatus,
} from "./repo-status";

describe("isSameRepoStatus", () => {
	it("treats identical statuses as equal", () => {
		expect(
			isSameRepoStatus(
				{ branch: "main", diffStats: { files: 1, additions: 2, deletions: 3 } },
				{ branch: "main", diffStats: { files: 1, additions: 2, deletions: 3 } },
			),
		).toBe(true);
		expect(
			isSameRepoStatus(
				{ branch: null, diffStats: null },
				{ branch: null, diffStats: null },
			),
		).toBe(true);
	});

	it("detects branch and diff changes", () => {
		expect(
			isSameRepoStatus(
				{ branch: "main", diffStats: null },
				{ branch: "feature", diffStats: null },
			),
		).toBe(false);
		expect(
			isSameRepoStatus(
				{ branch: "main", diffStats: null },
				{ branch: "main", diffStats: { files: 1, additions: 0, deletions: 0 } },
			),
		).toBe(false);
		expect(
			isSameRepoStatus(
				{ branch: "main", diffStats: { files: 1, additions: 2, deletions: 3 } },
				{ branch: "main", diffStats: { files: 1, additions: 2, deletions: 4 } },
			),
		).toBe(false);
	});
});

describe("parseGitHubRepoFullName", () => {
	it.each([
		["https://github.com/cline/cline.git", "cline/cline"],
		["https://github.com/Cline/Cline", "cline/cline"],
		["git@github.com:cline/cline.git", "cline/cline"],
		["ssh://git@github.com/cline/cline-docs/", "cline/cline-docs"],
		["https://x-access-token:secret@github.com/cline/cline.git", "cline/cline"],
	])("reads %s", (remote, expected) => {
		expect(parseGitHubRepoFullName(remote)).toBe(expected);
	});

	it.each([
		undefined,
		"",
		"https://gitlab.com/cline/cline.git",
	])("ignores %s", (remote) => {
		expect(parseGitHubRepoFullName(remote)).toBeUndefined();
	});
});

describe("readRepoStatus", () => {
	it.skipIf(process.platform === "win32")(
		"reads branch, diff stats, and origin URL without running fsmonitor, textconv, or external diff",
		async () => {
			const root = mkdtempSync(join(tmpdir(), "cli-repo-status-"));
			const repo = join(root, "repo");
			const fsmonitorCanary = join(root, "fsmonitor.hit");
			const textconvCanary = join(root, "textconv.hit");
			const extDiffCanary = join(root, "extdiff.hit");
			const fsmonitorScript = join(root, "fsmonitor.sh");
			const textconvScript = join(root, "textconv.sh");
			const extDiffScript = join(root, "extdiff.sh");
			const remoteUrl = "https://example.invalid/cline/cline.git";
			const env = {
				...process.env,
				GIT_CONFIG_GLOBAL: "/dev/null",
				GIT_CONFIG_NOSYSTEM: "1",
				LC_ALL: "C",
			};
			const run = (args: string[]) =>
				execFileSync("git", ["-C", repo, ...args], {
					encoding: "utf8",
					env,
					stdio: ["ignore", "pipe", "pipe"],
				});
			try {
				vi.stubEnv("GIT_CONFIG_GLOBAL", "/dev/null");
				vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
				vi.stubEnv("LC_ALL", "C");
				mkdirSync(repo, { recursive: true });
				run(["init", "-q", "-b", "main"]);
				run(["config", "user.email", "test@example.com"]);
				run(["config", "user.name", "Test"]);
				run(["remote", "add", "origin", remoteUrl]);
				writeFileSync(join(repo, "file.txt"), "one\n", "utf8");
				run(["add", "file.txt"]);
				run(["commit", "-qm", "init"]);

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
				mkdirSync(join(repo, ".git", "info"), { recursive: true });
				writeFileSync(
					join(repo, ".git", "info", "attributes"),
					"*.txt diff=custom\n",
				);
				run(["config", "core.fsmonitor", fsmonitorScript]);
				run(["config", "diff.custom.textconv", textconvScript]);
				run(["config", "diff.external", extDiffScript]);
				run(["config", "pager.diff", extDiffScript]);

				writeFileSync(join(repo, "file.txt"), "two\nthree\n", "utf8");

				// Positive controls: raw git invocations trigger fsmonitor, extdiff, and textconv.
				run(["diff", "--shortstat"]);
				run(["diff"]);
				run(["diff", "--no-ext-diff"]);
				expect(existsSync(fsmonitorCanary)).toBe(true);
				expect(existsSync(extDiffCanary)).toBe(true);
				expect(existsSync(textconvCanary)).toBe(true);
				unlinkSync(fsmonitorCanary);
				unlinkSync(extDiffCanary);
				unlinkSync(textconvCanary);

				const realGit = execFileSync("which", ["git"], {
					encoding: "utf8",
					env,
				}).trim();
				const shimDir = join(root, "shim");
				const logDir = join(root, "argv-logs");
				mkdirSync(shimDir, { recursive: true });
				mkdirSync(logDir, { recursive: true });
				writeFileSync(
					join(shimDir, "git"),
					`#!/bin/sh\nf=$(mktemp "${logDir}/call.XXXXXX")\nprintf '%s\\0' "$@" > "$f"\nexec "${realGit}" "$@"\n`,
					"utf8",
				);
				chmodSync(join(shimDir, "git"), 0o755);
				vi.stubEnv("PATH", `${shimDir}:${process.env.PATH ?? ""}`);

				const status = await readRepoStatus(repo);
				const origin = await readGitOriginUrl(repo);

				expect(status.branch).toBe("main");
				expect(status.diffStats).toEqual({
					files: 1,
					additions: 2,
					deletions: 1,
				});
				expect(origin).toBe(remoteUrl);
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
				const branchCall = calls.find((argv) => argv.includes("rev-parse"));
				const shortstatCall = calls.find(
					(argv) => argv.includes("diff") && argv.includes("--shortstat"),
				);
				const originCall = calls.find((argv) => argv.includes("remote"));
				expect(branchCall).toBeDefined();
				expect(shortstatCall).toBeDefined();
				expect(shortstatCall).toContain("--no-ext-diff");
				expect(shortstatCall).toContain("--no-textconv");
				expect(originCall).toBeDefined();
				expect(new Set([branchCall, shortstatCall, originCall]).size).toBe(3);
			} finally {
				try {
					rmSync(root, { recursive: true, force: true });
				} finally {
					vi.unstubAllEnvs();
				}
			}
		},
	);
});
