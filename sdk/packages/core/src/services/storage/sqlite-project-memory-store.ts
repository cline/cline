import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { loadSqliteDb, nowIso, type SqliteDb } from "@cline/shared/db";
import { resolveDbDataDir } from "@cline/shared/storage";
import type {
	ProjectMemoryCategory,
	ProjectMemoryCreateInput,
	ProjectMemoryExport,
	ProjectMemoryRecord,
	ProjectMemoryStore,
	ProjectMemoryUpdateInput,
} from "../../types/project-memory";

const SCHEMA_VERSION = 2;
const MAX_WORKSPACE_ID_LENGTH = 512;
const MAX_TITLE_LENGTH = 160;
const MAX_CONTENT_LENGTH = 4000;
const MAX_LIST_LIMIT = 500;
const SECRET_PATTERNS = [
	/(?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|password|passwd|authorization)\s*[:=]\s*["']?[^\s"',;]{6,}/i,
	/\bBearer\s+[A-Za-z0-9._~+/-]{12,}={0,2}/i,
	/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/i,
	/(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|sk-[A-Za-z0-9_-]{20,})/,
];

export interface SqliteProjectMemoryStoreOptions {
	dbPath?: string;
}

type ProjectMemoryRow = {
	record_id: unknown;
	workspace_id: unknown;
	category: unknown;
	title: unknown;
	content: unknown;
	provenance: unknown;
	created_at: unknown;
	updated_at: unknown;
};

const CATEGORIES: readonly ProjectMemoryCategory[] = [
	"architecture",
	"technical-decision",
	"project-convention",
	"completed-task",
	"known-issue",
];
const PROVENANCE = ["user", "agent-approved", "tool-observed"] as const;

function requireWorkspaceId(value: string): string {
	if (typeof value !== "string" || !value.trim() || value.trim().length > MAX_WORKSPACE_ID_LENGTH) {
		throw new Error("A valid workspaceId is required");
	}
	return value.trim();
}

function validateText(value: unknown, field: "title" | "content", max: number): string {
	if (typeof value !== "string") throw new Error("Project memory " + field + " must be a string");
	const normalized = value.trim();
	if (!normalized || normalized.length > max) {
		throw new Error("Project memory " + field + " must contain 1-" + max + " characters");
	}
	if (SECRET_PATTERNS.some((pattern) => pattern.test(normalized))) {
		throw new Error("Project memory content appears to contain a secret");
	}
	return normalized;
}

function validateCategory(value: unknown): ProjectMemoryCategory {
	if (!CATEGORIES.includes(value as ProjectMemoryCategory)) {
		throw new Error("Unsupported project memory category");
	}
	return value as ProjectMemoryCategory;
}

function validateProvenance(value: unknown): ProjectMemoryRecord["provenance"] {
	if (!PROVENANCE.includes(value as (typeof PROVENANCE)[number])) {
		throw new Error("Unsupported project memory provenance");
	}
	return value as ProjectMemoryRecord["provenance"];
}

function toRecord(row: ProjectMemoryRow): ProjectMemoryRecord {
	if (
		typeof row.record_id !== "string" ||
		typeof row.workspace_id !== "string" ||
		typeof row.created_at !== "string" ||
		typeof row.updated_at !== "string"
	) {
		throw new Error("Stored project memory record is malformed");
	}
	return {
		id: row.record_id,
		workspaceId: row.workspace_id,
		category: validateCategory(row.category),
		title: validateText(row.title, "title", MAX_TITLE_LENGTH),
		content: validateText(row.content, "content", MAX_CONTENT_LENGTH),
		provenance: validateProvenance(row.provenance),
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}

/** Local project memory. Every data query is scoped by the caller's workspace ID. */
export class SqliteProjectMemoryStore implements ProjectMemoryStore {
	private readonly databasePath: string;
	private db: SqliteDb | undefined;

	constructor(options: SqliteProjectMemoryStoreOptions = {}) {
		this.databasePath = options.dbPath ?? join(resolveDbDataDir(), "project-memory.db");
	}

	init(): void {
		this.getRawDb();
	}

	close(): void {
		this.db?.close?.();
		this.db = undefined;
	}

	private getRawDb(): SqliteDb {
		if (this.db) return this.db;
		const db = loadSqliteDb(this.databasePath);
		try {
			this.ensureSchema(db);
			this.db = db;
			return db;
		} catch (error) {
			db.close?.();
			throw error;
		}
	}

	private ensureSchema(db: SqliteDb): void {
		db.exec("PRAGMA journal_mode = WAL;");
		db.exec("PRAGMA busy_timeout = 5000;");
		const versionRow = db.prepare("PRAGMA user_version;").get();
		const version = Number(versionRow?.user_version ?? 0);
		if (!Number.isInteger(version) || version < 0 || version > SCHEMA_VERSION) {
			throw new Error("Unsupported project memory schema version: " + String(versionRow?.user_version));
		}
		if (version === SCHEMA_VERSION) return;

		db.exec("BEGIN IMMEDIATE;");
		try {
			db.exec(`
				CREATE TABLE IF NOT EXISTS project_memory (
					record_id TEXT PRIMARY KEY,
					workspace_id TEXT NOT NULL,
					category TEXT NOT NULL,
					title TEXT NOT NULL,
					content TEXT NOT NULL,
					provenance TEXT NOT NULL,
					created_at TEXT NOT NULL,
					updated_at TEXT NOT NULL
				);
			`);
			db.exec(`
				CREATE INDEX IF NOT EXISTS idx_project_memory_workspace_updated
				ON project_memory(workspace_id, updated_at DESC);
			`);
			if (version < 2) {
				db.exec(`
					CREATE TABLE IF NOT EXISTS project_memory_preferences (
						workspace_id TEXT PRIMARY KEY,
						retrieval_enabled INTEGER NOT NULL DEFAULT 0 CHECK (retrieval_enabled IN (0, 1)),
						updated_at TEXT NOT NULL
					);
				`);
			}
			db.exec("PRAGMA user_version = " + SCHEMA_VERSION + ";");
			db.exec("COMMIT;");
		} catch (error) {
			db.exec("ROLLBACK;");
			throw error;
		}
	}

	/** Retrieval consent is separate from memory-management opt-in and defaults to false. */
	isRetrievalEnabled(workspaceIdInput: string): boolean {
		const workspaceId = requireWorkspaceId(workspaceIdInput);
		const row = this.getRawDb().prepare(
			"SELECT retrieval_enabled FROM project_memory_preferences WHERE workspace_id = ?",
		).get(workspaceId) as { retrieval_enabled?: unknown } | undefined;
		return row?.retrieval_enabled === 1;
	}

	setRetrievalEnabled(workspaceIdInput: string, enabled: boolean): void {
		const workspaceId = requireWorkspaceId(workspaceIdInput);
		if (typeof enabled !== "boolean") throw new Error("enabled must be a boolean");
		this.getRawDb().prepare(`
			INSERT INTO project_memory_preferences (workspace_id, retrieval_enabled, updated_at)
			VALUES (?, ?, ?)
			ON CONFLICT(workspace_id) DO UPDATE SET
				retrieval_enabled = excluded.retrieval_enabled,
				updated_at = excluded.updated_at
		`).run(workspaceId, enabled ? 1 : 0, nowIso());
	}

	create(workspaceIdInput: string, input: ProjectMemoryCreateInput): ProjectMemoryRecord {
		const workspaceId = requireWorkspaceId(workspaceIdInput);
		const category = validateCategory(input.category);
		const title = validateText(input.title, "title", MAX_TITLE_LENGTH);
		const content = validateText(input.content, "content", MAX_CONTENT_LENGTH);
		const provenance = validateProvenance(input.provenance);
		const now = nowIso();
		const record: ProjectMemoryRecord = {
			id: randomUUID(), workspaceId, category, title, content, provenance,
			createdAt: now, updatedAt: now,
		};
		this.getRawDb().prepare(`
			INSERT INTO project_memory
			(record_id, workspace_id, category, title, content, provenance, created_at, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?)
		`).run(record.id, workspaceId, category, title, content, provenance, now, now);
		return record;
	}

	get(workspaceIdInput: string, recordId: string): ProjectMemoryRecord | undefined {
		const workspaceId = requireWorkspaceId(workspaceIdInput);
		if (typeof recordId !== "string" || !recordId.trim()) throw new Error("A valid recordId is required");
		const row = this.getRawDb().prepare(`
			SELECT record_id, workspace_id, category, title, content, provenance, created_at, updated_at
			FROM project_memory WHERE workspace_id = ? AND record_id = ?
		`).get(workspaceId, recordId.trim());
		return row ? toRecord(row as ProjectMemoryRow) : undefined;
	}

	list(workspaceIdInput: string, limit = 100): ProjectMemoryRecord[] {
		const workspaceId = requireWorkspaceId(workspaceIdInput);
		if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIST_LIMIT) {
			throw new Error("limit must be an integer between 1 and " + MAX_LIST_LIMIT);
		}
		return this.getRawDb().prepare(`
			SELECT record_id, workspace_id, category, title, content, provenance, created_at, updated_at
			FROM project_memory WHERE workspace_id = ? ORDER BY updated_at DESC LIMIT ?
		`).all(workspaceId, limit).map((row) => toRecord(row as ProjectMemoryRow));
	}

	update(
		workspaceIdInput: string,
		recordId: string,
		input: ProjectMemoryUpdateInput,
	): ProjectMemoryRecord | undefined {
		const workspaceId = requireWorkspaceId(workspaceIdInput);
		if (typeof recordId !== "string" || !recordId.trim()) throw new Error("A valid recordId is required");
		const current = this.get(workspaceId, recordId);
		if (!current) return undefined;
		const next = {
			category: input.category === undefined ? current.category : validateCategory(input.category),
			title: input.title === undefined ? current.title : validateText(input.title, "title", MAX_TITLE_LENGTH),
			content: input.content === undefined ? current.content : validateText(input.content, "content", MAX_CONTENT_LENGTH),
			provenance: input.provenance === undefined ? current.provenance : validateProvenance(input.provenance),
		};
		const updatedAt = nowIso();
		this.getRawDb().prepare(`
			UPDATE project_memory SET category = ?, title = ?, content = ?, provenance = ?, updated_at = ?
			WHERE workspace_id = ? AND record_id = ?
		`).run(next.category, next.title, next.content, next.provenance, updatedAt, workspaceId, recordId.trim());
		return { ...current, ...next, updatedAt };
	}

	delete(workspaceIdInput: string, recordId: string): boolean {
		const workspaceId = requireWorkspaceId(workspaceIdInput);
		if (typeof recordId !== "string" || !recordId.trim()) throw new Error("A valid recordId is required");
		const result = this.getRawDb().prepare(
			"DELETE FROM project_memory WHERE workspace_id = ? AND record_id = ?",
		).run(workspaceId, recordId.trim());
		return (result.changes ?? 0) > 0;
	}

	export(workspaceIdInput: string): ProjectMemoryExport {
		const workspaceId = requireWorkspaceId(workspaceIdInput);
		return {
			schemaVersion: 1,
			workspaceId,
			exportedAt: nowIso(),
			records: this.getRawDb().prepare(`
			SELECT record_id, workspace_id, category, title, content, provenance, created_at, updated_at
			FROM project_memory WHERE workspace_id = ? ORDER BY updated_at DESC
		`).all(workspaceId).map((row) => toRecord(row as ProjectMemoryRow)),
		};
	}

	clearWorkspace(workspaceIdInput: string): number {
		const workspaceId = requireWorkspaceId(workspaceIdInput);
		const db = this.getRawDb();
		db.exec("BEGIN IMMEDIATE;");
		try {
			const result = db.prepare(
				"DELETE FROM project_memory WHERE workspace_id = ?",
			).run(workspaceId);
			db.prepare("DELETE FROM project_memory_preferences WHERE workspace_id = ?").run(workspaceId);
			db.exec("COMMIT;");
			return result.changes ?? 0;
		} catch (error) {
			db.exec("ROLLBACK;");
			throw error;
		}
	}
}
