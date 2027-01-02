import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	SESSION_SEARCH_PREVIEW_MAX_LENGTH,
	SESSION_SEARCH_TITLE_MAX_LENGTH,
} from "@cline/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionRecord } from "../../types/sessions";
import { SessionHistorySearchService } from "./session-history-search";

const tempDirs: string[] = [];

afterEach(async () => {
	await Promise.all(
		tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
	);
});

function session(overrides: Partial<SessionRecord> = {}): SessionRecord {
	return {
		sessionId: "session-1",
		source: "core",
		pid: 1,
		startedAt: "2026-08-19T12:00:00.000Z",
		endedAt: null,
		exitCode: null,
		status: "completed",
		interactive: true,
		provider: "test",
		model: "test-model",
		cwd: "/work/project",
		workspaceRoot: "/work/project",
		enableTools: true,
		enableSpawn: false,
		enableTeams: false,
		isSubagent: false,
		prompt: "Repair the parser",
		metadata: { title: "Parser repair" },
		updatedAt: "2026-08-19T12:01:00.000Z",
		...overrides,
	};
}

describe("SessionHistorySearchService", () => {
	it("indexes session turns and returns ranked snippets", async () => {
		const dir = await mkdtemp(join(tmpdir(), "cline-session-search-"));
		tempDirs.push(dir);
		const sessions = [session()];
		const messages = [
			{ role: "user" as const, content: "Find the frobnicator regression" },
			{
				role: "assistant" as const,
				content: "The issue is in src/parser/session-service.ts",
			},
		];
		const service = new SessionHistorySearchService(
			{
				listSessions: async () => sessions,
				readSessionMessages: async () => messages,
			},
			{ dbPath: join(dir, "search.db") },
		);

		await service.refreshNow();
		const hits = service.search({ query: "session-service" });

		expect(hits).toHaveLength(1);
		expect(hits[0]).toMatchObject({
			sessionId: "session-1",
			ordinal: 1,
			role: "assistant",
			title: "Parser repair",
		});
		expect(hits[0]?.snippet).toContain("[session-service]");
		await service.dispose();
	});

	it("weights titles above paths and returns one hit per session", async () => {
		const dir = await mkdtemp(join(tmpdir(), "cline-session-search-"));
		tempDirs.push(dir);
		const sessions = [
			session({
				sessionId: "title-match",
				workspaceRoot: "/work/alpha",
				cwd: "/work/alpha",
				metadata: { title: "Needle title" },
			}),
			session({
				sessionId: "path-match",
				workspaceRoot: "/work/needle",
				cwd: "/work/needle",
				metadata: { title: "Unrelated title" },
			}),
		];
		const service = new SessionHistorySearchService(
			{
				listSessions: async () => sessions,
				readSessionMessages: async (sessionId) =>
					sessionId === "title-match"
						? [
								{ role: "user", content: "Needle first message" },
								{ role: "assistant", content: "Needle second message" },
							]
						: [],
			},
			{ dbPath: join(dir, "search.db") },
		);

		await service.refreshNow();
		const hits = service.search({ query: "needle", limit: 10 });

		expect(hits.map((hit) => hit.sessionId)).toEqual([
			"title-match",
			"path-match",
		]);
		expect(new Set(hits.map((hit) => hit.sessionId)).size).toBe(hits.length);
		await service.dispose();
	});

	it("degrades to unavailable when the disposable index cannot initialize", async () => {
		const dir = await mkdtemp(join(tmpdir(), "cline-session-search-"));
		tempDirs.push(dir);
		const dbPath = join(dir, "search.db");
		await writeFile(dbPath, "not a sqlite database");
		const listSessions = vi.fn(async () => [session()]);
		const service = new SessionHistorySearchService(
			{
				listSessions,
				readSessionMessages: async () => [],
			},
			{ dbPath },
		);

		expect(service.isAvailable()).toBe(false);
		expect(service.getInitializationError()).toBeDefined();
		service.start();
		await expect(service.refreshNow()).resolves.toBeUndefined();
		await expect(service.waitUntilReady()).resolves.toBeUndefined();
		expect(service.search({ query: "parser" })).toEqual([]);
		expect(() => service.removeSession("session-1")).not.toThrow();
		expect(listSessions).not.toHaveBeenCalled();
		await service.dispose();
	});

	it("reconciles changed and deleted sessions", async () => {
		const dir = await mkdtemp(join(tmpdir(), "cline-session-search-"));
		tempDirs.push(dir);
		const sessions = [session()];
		let content = "first searchable phrase";
		const service = new SessionHistorySearchService(
			{
				listSessions: async () => sessions,
				readSessionMessages: async () => [{ role: "user", content }],
			},
			{ dbPath: join(dir, "search.db") },
		);

		await service.refreshNow();
		expect(service.search({ query: "first" })).toHaveLength(1);
		content = "second searchable phrase";
		sessions[0] = session({ updatedAt: "2026-08-19T12:02:00.000Z" });
		await service.refreshNow();
		expect(service.search({ query: "first" })).toHaveLength(0);
		expect(service.search({ query: "second" })).toHaveLength(1);

		sessions.splice(0);
		await service.refreshNow();
		expect(service.search({ query: "second" })).toHaveLength(0);
		await service.dispose();
	});

	it("evicts a deleted session without scanning canonical history", async () => {
		const dir = await mkdtemp(join(tmpdir(), "cline-session-search-"));
		tempDirs.push(dir);
		const listSessions = vi.fn(async () => [session()]);
		const service = new SessionHistorySearchService(
			{
				listSessions,
				readSessionMessages: async () => [
					{ role: "user", content: "Find the frobnicator regression" },
				],
			},
			{ dbPath: join(dir, "search.db") },
		);

		await service.refreshNow();
		expect(service.search({ query: "frobnicator" })).toHaveLength(1);
		listSessions.mockClear();

		service.removeSession("session-1");

		expect(service.search({ query: "frobnicator" })).toHaveLength(0);
		expect(service.search({ query: "Parser" })).toHaveLength(0);
		expect(listSessions).not.toHaveBeenCalled();
		await service.dispose();
	});

	it("hides a failed eviction until reconciliation repairs the index", async () => {
		const dir = await mkdtemp(join(tmpdir(), "cline-session-search-"));
		tempDirs.push(dir);
		const sessions = [session()];
		const service = new SessionHistorySearchService(
			{
				listSessions: async () => sessions,
				readSessionMessages: async () => [
					{ role: "user", content: "Find the frobnicator regression" },
				],
			},
			{ dbPath: join(dir, "search.db") },
		);

		await service.refreshNow();
		expect(service.search({ query: "frobnicator" })).toHaveLength(1);
		sessions.splice(0);

		const db = (
			service as unknown as {
				db: { exec: (sql: string) => void };
			}
		).db;
		const exec = db.exec.bind(db);
		let rejectEviction = true;
		const execSpy = vi.spyOn(db, "exec").mockImplementation((sql) => {
			if (rejectEviction && sql === "BEGIN IMMEDIATE;") {
				throw new Error("search index is unavailable");
			}
			exec(sql);
		});
		try {
			expect(() => service.removeSession("session-1")).toThrow(
				"search index is unavailable",
			);
			expect(service.search({ query: "frobnicator" })).toHaveLength(0);
			expect(service.search({ query: "Parser" })).toHaveLength(0);

			rejectEviction = false;
			await service.refreshNow();
			expect(service.search({ query: "frobnicator" })).toHaveLength(0);

			sessions.push(session({ updatedAt: "2026-08-19T12:02:00.000Z" }));
			await service.refreshNow();
			expect(service.search({ query: "frobnicator" })).toHaveLength(1);
		} finally {
			execSpy.mockRestore();
			await service.dispose();
		}
	});

	it("keeps a failed eviction suppressed when deletion races a new index row", async () => {
		const dir = await mkdtemp(join(tmpdir(), "cline-session-search-"));
		tempDirs.push(dir);
		const sessions = [session()];
		const service = new SessionHistorySearchService(
			{
				listSessions: async () => sessions,
				readSessionMessages: async () => [
					{ role: "user", content: "Find the frobnicator regression" },
				],
			},
			{ dbPath: join(dir, "search.db") },
		);

		const db = (
			service as unknown as {
				db: { exec: (sql: string) => void };
			}
		).db;
		const exec = db.exec.bind(db);
		let deleteAfterIndexCommit = true;
		let rejectEviction = false;
		const execSpy = vi.spyOn(db, "exec").mockImplementation((sql) => {
			if (rejectEviction && sql === "BEGIN IMMEDIATE;") {
				throw new Error("search index is unavailable");
			}
			exec(sql);
			if (deleteAfterIndexCommit && sql === "COMMIT;") {
				deleteAfterIndexCommit = false;
				sessions.splice(0);
				rejectEviction = true;
				expect(() => service.removeSession("session-1")).toThrow(
					"search index is unavailable",
				);
			}
		});
		try {
			await service.refreshNow();
			expect(service.search({ query: "frobnicator" })).toHaveLength(0);
			expect(service.search({ query: "Parser" })).toHaveLength(0);

			rejectEviction = false;
			await service.refreshNow();
			expect(service.search({ query: "frobnicator" })).toHaveLength(0);

			sessions.push(session({ updatedAt: "2026-08-19T12:02:00.000Z" }));
			await service.refreshNow();
			expect(service.search({ query: "frobnicator" })).toHaveLength(1);
		} finally {
			execSpy.mockRestore();
			await service.dispose();
		}
	});

	it("does not let an in-flight reconciliation restore a deleted session", async () => {
		const dir = await mkdtemp(join(tmpdir(), "cline-session-search-"));
		tempDirs.push(dir);
		const sessions = [session()];
		let blockMessageRead = false;
		let markMessageReadStarted!: () => void;
		let releaseMessageRead!: () => void;
		const messageReadStarted = new Promise<void>((resolve) => {
			markMessageReadStarted = resolve;
		});
		const messageReadReleased = new Promise<void>((resolve) => {
			releaseMessageRead = resolve;
		});
		const service = new SessionHistorySearchService(
			{
				listSessions: async () => sessions,
				readSessionMessages: async () => {
					if (blockMessageRead) {
						markMessageReadStarted();
						await messageReadReleased;
					}
					return [{ role: "user", content: "Find the frobnicator regression" }];
				},
			},
			{ dbPath: join(dir, "search.db") },
		);

		await service.refreshNow();
		blockMessageRead = true;
		sessions[0] = session({ updatedAt: "2026-08-19T12:02:00.000Z" });
		const refresh = service.refreshNow();
		await messageReadStarted;

		service.removeSession("session-1");
		expect(service.search({ query: "frobnicator" })).toHaveLength(0);
		releaseMessageRead();
		await refresh;

		expect(service.search({ query: "frobnicator" })).toHaveLength(0);
		expect(service.search({ query: "Parser" })).toHaveLength(0);
		await service.dispose();
	});

	it("searches session titles when no message artifact is available", async () => {
		const dir = await mkdtemp(join(tmpdir(), "cline-session-search-"));
		tempDirs.push(dir);
		const service = new SessionHistorySearchService(
			{
				listSessions: async () => [
					session({
						metadata: { title: "Generate an image of a puppy" },
					}),
				],
				readSessionMessages: async () => [],
			},
			{ dbPath: join(dir, "search.db") },
		);

		await service.refreshNow();
		expect(service.search({ query: "generate" })).toEqual([
			expect.objectContaining({
				documentId: "session-1:metadata",
				sessionId: "session-1",
				title: "Generate an image of a puppy",
			}),
		]);
		await service.dispose();
	});

	it("bounds oversized titles and unwraps user prompt snippets", async () => {
		const dir = await mkdtemp(join(tmpdir(), "cline-session-search-"));
		tempDirs.push(dir);
		const oversized = "generate an image ".repeat(3_000);
		const wrapped = `<user_input mode="act">${oversized}</user_input>`;
		const service = new SessionHistorySearchService(
			{
				listSessions: async () => [
					session({
						metadata: { title: wrapped },
						prompt: wrapped,
					}),
				],
				readSessionMessages: async () => [{ role: "user", content: wrapped }],
			},
			{ dbPath: join(dir, "search.db") },
		);

		await service.refreshNow();
		const hits = service.search({ query: "generate" });

		expect(hits.length).toBeGreaterThan(0);
		for (const hit of hits) {
			expect(hit.title.length).toBeLessThanOrEqual(
				SESSION_SEARCH_TITLE_MAX_LENGTH,
			);
			expect(hit.snippet.length).toBeLessThanOrEqual(
				SESSION_SEARCH_PREVIEW_MAX_LENGTH,
			);
			expect(hit.title).not.toContain("user_input");
			expect(hit.snippet).not.toContain("user_input");
		}
		await service.dispose();
	});

	it("finds Chinese, Japanese and Korean words inside unspaced text", async () => {
		const dir = await mkdtemp(join(tmpdir(), "cline-session-search-"));
		tempDirs.push(dir);
		const messages: Record<string, string> = {
			chinese: "请检查一下支付接口为什么会超时，再把React组件拆开",
			japanese: "ログイン画面のテストを追加してください",
			korean: "데이터베이스설정을 확인해 주세요",
			english: "Check why the payment API times out",
		};
		const service = new SessionHistorySearchService(
			{
				listSessions: async () =>
					Object.keys(messages).map((sessionId) =>
						session({
							sessionId,
							workspaceRoot: "/work/支付项目",
							metadata: { title: `${sessionId} 会话记录` },
						}),
					),
				readSessionMessages: async (sessionId) => [
					{ role: "user", content: messages[sessionId] ?? "" },
				],
			},
			{ dbPath: join(dir, "search.db") },
		);

		await service.refreshNow();
		const ids = (query: string, workspaceRoot?: string) =>
			service.search({ query, workspaceRoot }).map((hit) => hit.sessionId);

		expect(ids("超时")).toEqual(["chinese"]);
		expect(ids("接口 超时")).toEqual(["chinese"]);
		expect(ids("React组件")).toEqual(["chinese"]);
		expect(ids("react")).toEqual(["chinese"]);
		expect(ids("画面")).toEqual(["japanese"]);
		expect(ids("テスト")).toEqual(["japanese"]);
		expect(ids("설정")).toEqual(["korean"]);
		expect(ids("payment")).toEqual(["english"]);
		// The characters must be adjacent and in order, not merely present.
		expect(ids("时超")).toEqual([]);
		expect(ids("支付超时")).toEqual([]);

		expect(ids("记录")).toHaveLength(4);
		expect(ids("超时", "/work/支付项目")).toEqual(["chinese"]);
		expect(ids("超时", "/work/其他项目")).toEqual([]);
		expect(service.search({ query: "超时" })[0]).toMatchObject({
			title: "chinese 会话记录",
			workspaceRoot: "/work/支付项目",
			snippet: expect.stringContaining("支付接口为什么会[超时]"),
		});
		await service.dispose();
	});

	it("preserves original zero-width spaces in paths and snippets", async () => {
		const dir = await mkdtemp(join(tmpdir(), "cline-session-search-"));
		tempDirs.push(dir);
		const workspaceRoot = "/work/中\u200B\u200C文";
		const service = new SessionHistorySearchService(
			{
				listSessions: async () => [session({ workspaceRoot })],
				readSessionMessages: async () => [
					{ role: "user", content: "hello\u200B\u200Cworld 中文超时" },
				],
			},
			{ dbPath: join(dir, "search.db") },
		);
		try {
			await service.refreshNow();
			const hit = service.search({ query: "超时", workspaceRoot })[0];
			expect(hit?.workspaceRoot).toBe(workspaceRoot);
			expect(hit?.snippet).toContain("hello\u200B\u200Cworld");
		} finally {
			await service.dispose();
		}
	});

	it("retries an interrupted index version upgrade without losing the old index", async () => {
		const dir = await mkdtemp(join(tmpdir(), "cline-session-search-"));
		tempDirs.push(dir);
		const service = new SessionHistorySearchService(
			{
				listSessions: async () => [session()],
				readSessionMessages: async () => [
					{ role: "user", content: "支付接口超时" },
				],
			},
			{ dbPath: join(dir, "search.db") },
		);
		const db = (service as unknown as { db: { exec: (sql: string) => void } })
			.db;
		try {
			await service.refreshNow();
			db.exec(
				"UPDATE session_search SET content = replace(content, char(8203), '');",
			);
			db.exec("UPDATE indexed_sessions SET index_version = 2;");
			expect(service.search({ query: "超时" })).toHaveLength(0);
			const exec = db.exec.bind(db);
			let failCommit = true;
			const spy = vi.spyOn(db, "exec").mockImplementation((sql) => {
				if (sql === "COMMIT;" && failCommit) {
					failCommit = false;
					throw new Error("interrupted upgrade");
				}
				exec(sql);
			});
			try {
				await expect(service.refreshNow()).rejects.toThrow(
					"interrupted upgrade",
				);
				expect(service.search({ query: "超时" })).toHaveLength(0);
				expect(service.search({ query: "parser" })).toHaveLength(1);
				await service.refreshNow();
				expect(service.search({ query: "超时" })).toHaveLength(1);
			} finally {
				spy.mockRestore();
			}
		} finally {
			await service.dispose();
		}
	});
});
