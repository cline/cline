import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadSqliteDb } from "@cline/shared/db";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SqliteProjectMemoryStore } from "./sqlite-project-memory-store";

describe("SqliteProjectMemoryStore", () => {
	let dir: string;
	let store: SqliteProjectMemoryStore;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "bf2b-project-memory-"));
		store = new SqliteProjectMemoryStore({ dbPath: join(dir, "project-memory.db") });
		store.init();
	});

	afterEach(() => {
		store.close();
		rmSync(dir, { recursive: true, force: true });
	});

	const input = {
		category: "architecture" as const,
		title: "Workspace architecture",
		content: "The application uses a modular service architecture.",
		provenance: "user" as const,
	};

	it("keeps agent retrieval disabled by default and scopes consent per workspace", () => {
		expect(store.isRetrievalEnabled("workspace-a")).toBe(false);
		expect(store.isRetrievalEnabled("workspace-b")).toBe(false);
		store.setRetrievalEnabled("workspace-a", true);
		expect(store.isRetrievalEnabled("workspace-a")).toBe(true);
		expect(store.isRetrievalEnabled("workspace-b")).toBe(false);
		store.setRetrievalEnabled("workspace-a", false);
		expect(store.isRetrievalEnabled("workspace-a")).toBe(false);
	});

	it("persists retrieval consent and removes it when clearing that workspace", () => {
		store.setRetrievalEnabled("workspace-a", true);
		store.close();
		store = new SqliteProjectMemoryStore({ dbPath: join(dir, "project-memory.db") });
		expect(store.isRetrievalEnabled("workspace-a")).toBe(true);
		store.setRetrievalEnabled("workspace-b", true);
		store.clearWorkspace("workspace-a");
		expect(store.isRetrievalEnabled("workspace-a")).toBe(false);
		expect(store.isRetrievalEnabled("workspace-b")).toBe(true);
	});

	it("rejects non-boolean retrieval consent", () => {
		expect(() => store.setRetrievalEnabled("workspace-a", "yes" as never)).toThrow(/boolean/);
	});

	it("creates, reads, lists, updates and deletes records", () => {
		const created = store.create("workspace-a", input);
		expect(store.get("workspace-a", created.id)).toEqual(created);
		expect(store.list("workspace-a")).toHaveLength(1);
		const updated = store.update("workspace-a", created.id, { title: "Updated architecture" });
		expect(updated?.title).toBe("Updated architecture");
		expect(store.delete("workspace-a", created.id)).toBe(true);
		expect(store.get("workspace-a", created.id)).toBeUndefined();
	});

	it("isolates all operations by workspace identity", () => {
		const a = store.create("workspace-a", input);
		const b = store.create("workspace-b", { ...input, title: "Workspace B" });
		expect(store.get("workspace-b", a.id)).toBeUndefined();
		expect(store.update("workspace-b", a.id, { title: "Tampered" })).toBeUndefined();
		expect(store.delete("workspace-b", a.id)).toBe(false);
		expect(store.export("workspace-b").records.map((record) => record.id)).toEqual([b.id]);
		expect(store.list("workspace-a").map((record) => record.id)).toEqual([a.id]);
	});

	it("exports and clears only the requested workspace", () => {
		store.create("workspace-a", input);
		store.create("workspace-a", { ...input, title: "Second" });
		store.create("workspace-b", input);
		const exported = store.export("workspace-a");
		expect(exported.schemaVersion).toBe(1);
		expect(exported.records).toHaveLength(2);
		expect(store.clearWorkspace("workspace-a")).toBe(2);
		expect(store.list("workspace-a")).toEqual([]);
		expect(store.list("workspace-b")).toHaveLength(1);
	});

	it("rejects invalid inputs, oversized fields and secret-like content", () => {
		expect(() => store.create("", input)).toThrow(/workspaceId/);
		expect(() => store.create("workspace-a", { ...input, category: "other" as never })).toThrow(/category/);
		expect(() => store.create("workspace-a", { ...input, title: "x".repeat(161) })).toThrow(/title/);
		expect(() => store.create("workspace-a", { ...input, content: "api_key=abcdef1234567890" })).toThrow(/secret/);
		expect(() => store.create("workspace-a", { ...input, content: "Bearer abcdefghijklmnop123456" })).toThrow(/secret/);
		expect(() => store.create("workspace-a", { ...input, content: "-----BEGIN PRIVATE KEY-----" })).toThrow(/secret/);
		expect(() => store.create("workspace-a", { ...input, content: "ghp_abcdefghijklmnopqrstuvwxyz1234567890" })).toThrow(/secret/);
		expect(() => store.list("workspace-a", 501)).toThrow(/limit/);
	});

	it("migrates schema version 1 without enabling retrieval consent", () => {
		store.close();
		const path = join(dir, "legacy.db");
		const db = loadSqliteDb(path);
		db.exec(`
			CREATE TABLE project_memory (
				record_id TEXT PRIMARY KEY,
				workspace_id TEXT NOT NULL,
				category TEXT NOT NULL,
				title TEXT NOT NULL,
				content TEXT NOT NULL,
				provenance TEXT NOT NULL,
				created_at TEXT NOT NULL,
				updated_at TEXT NOT NULL
			);
			CREATE INDEX idx_project_memory_workspace_updated
			ON project_memory(workspace_id, updated_at DESC);
		`);
		db.prepare(`
			INSERT INTO project_memory
			(record_id, workspace_id, category, title, content, provenance, created_at, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?)
		`).run("legacy-record", "workspace-a", "architecture", "Legacy", "Existing note", "user", "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z");
		db.exec("PRAGMA user_version = 1;");
		db.close?.();

		store = new SqliteProjectMemoryStore({ dbPath: path });
		store.init();
		expect(store.list("workspace-a").map((record) => record.id)).toEqual(["legacy-record"]);
		expect(store.isRetrievalEnabled("workspace-a")).toBe(false);
		store.setRetrievalEnabled("workspace-a", true);
		expect(store.isRetrievalEnabled("workspace-a")).toBe(true);
	});

	it("fails closed for a database with a future schema version", () => {
		store.close();
		const path = join(dir, "future.db");
		const db = loadSqliteDb(path);
		db.exec("PRAGMA user_version = 99;");
		db.close?.();
		const futureStore = new SqliteProjectMemoryStore({ dbPath: path });
		expect(() => futureStore.init()).toThrow(/Unsupported project memory schema version/);
		futureStore.close();
	});

	it("fails closed when a stored row is malformed or contains a secret", () => {
		const created = store.create("workspace-a", input);
		const db = loadSqliteDb(join(dir, "project-memory.db"));
		db.prepare("UPDATE project_memory SET content = ? WHERE workspace_id = ? AND record_id = ?").run(
			"password=supersecretvalue", "workspace-a", created.id,
		);
		db.close?.();
		expect(() => store.list("workspace-a")).toThrow(/secret/);
	});

	it("persists records after reopening the database", () => {
		const created = store.create("workspace-a", input);
		store.close();
		store = new SqliteProjectMemoryStore({ dbPath: join(dir, "project-memory.db") });
		expect(store.list("workspace-a")).toEqual([created]);
	});
});
