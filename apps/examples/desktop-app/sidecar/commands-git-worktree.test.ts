import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { SqliteSessionStore } from "@cline/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleCommand } from "./commands";
import type { SidecarContext } from "./types";

let sandbox: string;
let repo: string;

function git(cwd: string, ...args: string[]): string {
	return execFileSync(
		"git",
		["-c", "user.name=test", "-c", "user.email=test@example.com", ...args],
		{ cwd, encoding: "utf8" },
	).trim();
}

beforeEach(() => {
	vi.stubEnv("GIT_CONFIG_GLOBAL", "/dev/null");
	vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
	vi.stubEnv("LC_ALL", "C");
	sandbox = mkdtempSync(join(tmpdir(), "cline-worktree-"));
	repo = join(sandbox, "my-app");
	git(sandbox, "init", "-q", "-b", "main", repo);
	git(repo, "commit", "-q", "--allow-empty", "-m", "init");
	vi.stubEnv("CLINE_DIR", join(sandbox, "cline-dir"));
});

afterEach(() => {
	try {
		rmSync(sandbox, { recursive: true, force: true });
	} finally {
		vi.unstubAllEnvs();
	}
});

async function run(cwd: string) {
	return (await handleCommand(
		{} as unknown as SidecarContext,
		"create_git_worktree",
		{ cwd },
	)) as { path: string; branch: string };
}

describe("create_git_worktree command", () => {
	it("creates a worktree on a new branch under ~/.cline/worktrees/<id>/<repo>", async () => {
		const result = await run(repo);

		expect(
			result.path.startsWith(join(sandbox, "cline-dir", "worktrees")),
		).toBe(true);
		expect(result.path.endsWith(join("my-app"))).toBe(true);
		expect(result.branch).toMatch(/^cline\/[0-9a-f]{5}$/);
		expect(existsSync(join(result.path, ".git"))).toBe(true);
		expect(git(result.path, "branch", "--show-current")).toBe(result.branch);
		// The original checkout is untouched.
		expect(git(repo, "branch", "--show-current")).toBe("main");
		expect(git(repo, "worktree", "list")).toContain(result.path);
	});

	it("reports the worktree root it creates under in the process context", async () => {
		const result = await run(repo);
		const hubClient = {
			getUrl: () => null,
			isConnected: () => false,
			getConnectionError: () => undefined,
		};
		const ctx = {
			activeEnvironmentId: "local",
			liveSessions: new Map(),
			sessionEnvironmentIds: new Map(),
			runtimeBindings: new Map([
				[
					"local",
					{
						kind: "local",
						environmentId: "local",
						workspaceRoot: repo,
						hubClient,
						sessionManager: {},
					},
				],
			]),
		} as unknown as SidecarContext;

		const context = (await handleCommand(ctx, "get_process_context")) as {
			taskWorktreeRoot?: string;
		};

		// The webview matches task worktrees against this root, so it must be
		// the same CLINE_DIR-aware location the worktree was created under.
		expect(context.taskWorktreeRoot).toBe(
			join(sandbox, "cline-dir", "worktrees"),
		);
		expect(dirname(dirname(result.path))).toBe(context.taskWorktreeRoot);
	});

	it("resolves the repo root from a nested cwd", async () => {
		const nested = join(repo, "src", "deep");
		mkdirSync(nested, { recursive: true });

		const result = await run(nested);

		expect(result.path.endsWith("my-app")).toBe(true);
		expect(git(repo, "worktree", "list")).toContain(result.path);
	});

	it("rejects a folder that is not a git repository", async () => {
		const plain = join(sandbox, "plain");
		mkdirSync(plain, { recursive: true });

		await expect(run(plain)).rejects.toThrow("Not a git repository");
	});
});

describe("remove_git_worktree command", () => {
	const ctx = {
		logger: { log: vi.fn(), error: vi.fn(), debug: vi.fn() },
	} as unknown as SidecarContext;

	it("rolls back a worktree whose session never started", async () => {
		const worktree = await run(repo);

		await handleCommand(ctx, "remove_git_worktree", { path: worktree.path });

		expect(existsSync(dirname(worktree.path))).toBe(false);
		expect(git(repo, "worktree", "list")).not.toContain(worktree.path);
		expect(git(repo, "branch", "--list", worktree.branch)).toBe("");
	});

	it("refuses paths outside ~/.cline/worktrees/<id>/<repo>", async () => {
		await expect(
			handleCommand(ctx, "remove_git_worktree", { path: repo }),
		).rejects.toThrow("Not a task worktree");
		expect(existsSync(repo)).toBe(true);
	});
});

describe("delete_chat_session worktree cleanup", () => {
	function sessionRecord(sessionId: string, cwd: string) {
		return {
			sessionId,
			source: "desktop",
			pid: 1,
			startedAt: new Date().toISOString(),
			status: "completed",
			interactive: true,
			provider: "cline",
			model: "test",
			cwd,
			workspaceRoot: cwd,
			enableTools: true,
			enableSpawn: false,
			enableTeams: false,
			isSubagent: false,
		};
	}

	async function deleteSession(store: SqliteSessionStore, sessionId: string) {
		const events: Array<{ name: string; payload: unknown }> = [];
		const ctx = {
			liveSessions: new Map(),
			sessionEnvironmentIds: new Map(),
			wsClients: new Set([
				{
					send: (raw: string) => {
						events.push(JSON.parse(raw).event);
					},
				},
			]),
			runtimeBindings: new Map([
				[
					"local",
					{
						kind: "local",
						environmentId: "local",
						sessionManager: {
							get: async () => ({}),
							delete: async () => true,
						},
					},
				],
			]),
			logger: { log: vi.fn(), error: vi.fn(), debug: vi.fn() },
		} as unknown as SidecarContext;
		const deleted = await handleCommand(ctx, "delete_chat_session", {
			sessionId,
		});
		store.close();
		return { deleted, events };
	}

	it("removes the task worktree and its branch, even with uncommitted changes", async () => {
		const worktree = await run(repo);
		writeFileSync(join(worktree.path, "wip.txt"), "unsaved work");
		const store = new SqliteSessionStore();
		store.create(sessionRecord("session-wt", worktree.path) as never);

		const { deleted, events } = await deleteSession(store, "session-wt");

		expect(deleted).toBe(true);
		// The UI needs both paths to move off the vanished workspace.
		expect(events).toContainEqual({
			name: "session_deleted",
			payload: expect.objectContaining({
				sessionId: "session-wt",
				removedWorktree: { path: worktree.path, repoRoot: repo },
			}),
		});
		expect(existsSync(worktree.path)).toBe(false);
		expect(existsSync(dirname(worktree.path))).toBe(false);
		expect(git(repo, "worktree", "list")).not.toContain(worktree.path);
		expect(git(repo, "branch", "--list", worktree.branch)).toBe("");
	});

	it("keeps a branch the task switched to, deleting only cline/<id>", async () => {
		const worktree = await run(repo);
		git(worktree.path, "checkout", "-q", "-b", "feature/keep-me");
		git(worktree.path, "commit", "-q", "--allow-empty", "-m", "task work");
		const store = new SqliteSessionStore();
		store.create(sessionRecord("session-wt", worktree.path) as never);

		await deleteSession(store, "session-wt");

		expect(existsSync(worktree.path)).toBe(false);
		expect(git(repo, "branch", "--list", worktree.branch)).toBe("");
		expect(git(repo, "branch", "--list", "feature/keep-me")).toContain(
			"feature/keep-me",
		);
	});

	it("keeps a worktree that another session still uses", async () => {
		const worktree = await run(repo);
		const store = new SqliteSessionStore();
		store.create(sessionRecord("session-a", worktree.path) as never);
		store.create(sessionRecord("session-b", worktree.path) as never);

		const { events } = await deleteSession(store, "session-a");

		expect(existsSync(worktree.path)).toBe(true);
		expect(git(repo, "worktree", "list")).toContain(worktree.path);
		expect(events[0]?.payload).not.toHaveProperty("removedWorktree.path");
	});

	it("keeps a worktree that another session uses from a subfolder", async () => {
		const worktree = await run(repo);
		const store = new SqliteSessionStore();
		store.create(sessionRecord("session-a", worktree.path) as never);
		store.create(
			sessionRecord(
				"session-b",
				join(worktree.path, "packages", "ui"),
			) as never,
		);

		await deleteSession(store, "session-a");

		expect(existsSync(worktree.path)).toBe(true);
	});

	it("never removes anything for a cwd that is not a <id>/<repo> worktree", async () => {
		const worktree = await run(repo);
		const store = new SqliteSessionStore();
		// A session pointed at the <id> folder itself, or at the worktrees home.
		store.create(
			sessionRecord("session-id-dir", dirname(worktree.path)) as never,
		);
		store.create(
			sessionRecord("session-home", dirname(dirname(worktree.path))) as never,
		);

		await deleteSession(store, "session-id-dir");
		await deleteSession(new SqliteSessionStore(), "session-home");

		expect(existsSync(worktree.path)).toBe(true);
		expect(git(repo, "worktree", "list")).toContain(worktree.path);
	});

	it("leaves a regular workspace folder alone", async () => {
		const store = new SqliteSessionStore();
		store.create(sessionRecord("session-plain", repo) as never);

		await deleteSession(store, "session-plain");

		expect(existsSync(repo)).toBe(true);
		expect(git(repo, "branch", "--show-current")).toBe("main");
	});
});

describe("get_source_control_state safe git isolation", () => {
	it.skipIf(process.platform === "win32")(
		"does not run repo-local core.fsmonitor when polling source control",
		async () => {
			const { chmodSync, unlinkSync } = await import("node:fs");
			const canary = join(sandbox, "sc-fsmonitor.hit");
			const script = join(sandbox, "sc-fsmonitor.sh");
			writeFileSync(script, `#!/bin/sh\necho hit > "${canary}"\n`, "utf8");
			chmodSync(script, 0o755);

			execFileSync("git", ["-C", repo, "config", "core.fsmonitor", script], {
				encoding: "utf8",
			});

			// Positive control: unguarded git status triggers repo-local fsmonitor.
			execFileSync("git", ["-C", repo, "status", "--porcelain"], {
				encoding: "utf8",
			});
			expect(existsSync(canary)).toBe(true);
			unlinkSync(canary);

			const ctx = {
				activeEnvironmentId: "local",
				runtimeBindings: new Map([
					[
						"local",
						{
							kind: "local",
							environmentId: "local",
							workspaceRoot: repo,
						},
					],
				]),
				logger: { log: vi.fn(), error: vi.fn(), debug: vi.fn() },
			} as unknown as SidecarContext;

			const state = (await handleCommand(
				ctx,
				"get_source_control_state",
				{ cwd: repo },
				{ connection: { data: { canApproveTools: true } } } as never,
			)) as { root: string | null; branch: string | null };

			expect(state.root).toBeTruthy();
			expect(state.branch).toBe("main");
			expect(existsSync(canary)).toBe(false);
		},
	);

	it.skipIf(process.platform === "win32")(
		"isolates automatic fetch while preserving user-configured hooks on explicit stage",
		async () => {
			const { chmodSync } = await import("node:fs");
			const remoteRepo = join(sandbox, "remote.git");
			const workClone = join(sandbox, "work-clone");
			git(sandbox, "init", "--bare", "-q", "-b", "main", remoteRepo);
			git(repo, "remote", "add", "origin", remoteRepo);
			git(repo, "push", "-q", "-u", "origin", "main");
			git(sandbox, "clone", "-q", "-b", "main", remoteRepo, workClone);
			writeFileSync(join(workClone, "upstream.txt"), "from remote\n", "utf8");
			git(workClone, "add", "upstream.txt");
			git(workClone, "commit", "-q", "-m", "remote commit");
			git(workClone, "push", "-q", "origin", "main");
			const expectedUpstream = git(workClone, "rev-parse", "HEAD");

			const fsmonitorCanary = join(sandbox, "fetch-fsmonitor.hit");
			const hookCanary = join(sandbox, "fetch-ref-hook.hit");
			const fsmonitorScript = join(sandbox, "fetch-fsmonitor.sh");
			const refHook = join(repo, ".git", "hooks", "reference-transaction");
			mkdirSync(join(repo, ".git", "hooks"), { recursive: true });
			writeFileSync(
				fsmonitorScript,
				`#!/bin/sh\necho hit > "${fsmonitorCanary}"\n`,
				"utf8",
			);
			chmodSync(fsmonitorScript, 0o755);
			writeFileSync(refHook, `#!/bin/sh\necho hit > "${hookCanary}"\n`, "utf8");
			chmodSync(refHook, 0o755);
			git(repo, "config", "core.fsmonitor", fsmonitorScript);

			const ctx = {
				activeEnvironmentId: "local",
				runtimeBindings: new Map([
					[
						"local",
						{
							kind: "local",
							environmentId: "local",
							workspaceRoot: repo,
						},
					],
				]),
				logger: { log: vi.fn(), error: vi.fn(), debug: vi.fn() },
			} as unknown as SidecarContext;

			await handleCommand(
				ctx,
				"run_source_control_action",
				{ cwd: repo, action: { type: "fetch" } },
				{ connection: { data: { canApproveTools: true } } } as never,
			);

			expect(git(repo, "rev-parse", "refs/remotes/origin/main")).toBe(
				expectedUpstream,
			);
			expect(existsSync(fsmonitorCanary)).toBe(false);
			expect(existsSync(hookCanary)).toBe(false);

			writeFileSync(join(repo, "staged.txt"), "hello\n", "utf8");
			await handleCommand(
				ctx,
				"run_source_control_action",
				{ cwd: repo, action: { type: "stage", paths: ["staged.txt"] } },
				{ connection: { data: { canApproveTools: true } } } as never,
			);

			expect(existsSync(fsmonitorCanary)).toBe(true);
			expect(
				git(repo, "-c", "core.fsmonitor=", "diff", "--cached", "--name-only"),
			).toContain("staged.txt");
		},
	);
});
