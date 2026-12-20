import { describe, expect, it } from "vitest";
import type { ProjectMemoryRecord } from "../../types/project-memory";
import { retrieveRelevantProjectMemory } from "./project-memory-retrieval";

function record(
	id: string,
	title: string,
	content: string,
	workspaceId = "workspace-a",
	updatedAt = "2026-12-20T10:00:00.000Z",
): ProjectMemoryRecord {
	return {
		id,
		workspaceId,
		category: "architecture",
		title,
		content,
		provenance: "user",
		createdAt: "2026-12-01T10:00:00.000Z",
		updatedAt,
	};
}

describe("retrieveRelevantProjectMemory", () => {
	it("returns only matching records from the requested workspace", () => {
		const records = [
			record("a1", "Database architecture", "The project uses SQLite."),
			record("b1", "Database architecture", "Other workspace secret context.", "workspace-b"),
			record("a2", "Frontend conventions", "Use React components."),
		];

		const result = retrieveRelevantProjectMemory("workspace-a", "SQLite database", records);

		expect(result.records.map((entry) => entry.id)).toEqual(["a1"]);
		expect(result.records.every((entry) => entry.workspaceId === "workspace-a")).toBe(true);
	});

	it("ranks title matches above content-only matches", () => {
		const records = [
			record("content", "Persistence notes", "The database uses SQLite for durable storage."),
			record("title", "SQLite database architecture", "Persistent project data."),
		];

		const result = retrieveRelevantProjectMemory("workspace-a", "SQLite database", records);

		expect(result.records.map((entry) => entry.id)).toEqual(["title", "content"]);
	});

	it("returns no records for empty or irrelevant queries", () => {
		const records = [record("a1", "Database architecture", "The project uses SQLite.")];

		expect(retrieveRelevantProjectMemory("workspace-a", "   ", records).records).toEqual([]);
		expect(retrieveRelevantProjectMemory("workspace-a", "and the or", records).records).toEqual([]);
		expect(retrieveRelevantProjectMemory("workspace-a", "unrelated browser styling", records).records).toEqual([]);
	});

	it("enforces record and character budgets without mutating source records", () => {
		const first = record("a1", "SQLite", "SQLite persistence architecture ".repeat(20));
		const second = record("a2", "SQLite", "SQLite migration notes.");
		const result = retrieveRelevantProjectMemory("workspace-a", "SQLite", [first, second], {
			maxRecords: 2,
			maxCharacters: 40,
		});

		expect(result.records).toHaveLength(1);
		expect(result.totalCharacters).toBeLessThanOrEqual(40);
		expect(result.records[0].content.length).toBeLessThan(first.content.length);
		expect(first.content).toContain("SQLite persistence architecture");
	});

	it("uses recency as a deterministic tie-breaker", () => {
		const older = record("old", "SQLite setup", "Database configuration.", "workspace-a", "2026-12-01T00:00:00.000Z");
		const newer = record("new", "SQLite setup", "Database configuration.", "workspace-a", "2026-12-19T00:00:00.000Z");

		const result = retrieveRelevantProjectMemory("workspace-a", "SQLite", [older, newer]);

		expect(result.records.map((entry) => entry.id)).toEqual(["new", "old"]);
	});

	it("rejects invalid workspace identities and unsafe limits", () => {
		const records = [record("a1", "SQLite", "SQLite persistence.")];

		expect(() => retrieveRelevantProjectMemory("", "SQLite", records)).toThrow(/workspaceId/);
		expect(() => retrieveRelevantProjectMemory("workspace-a", "SQLite", records, { maxRecords: 21 })).toThrow(/maxRecords/);
		expect(() => retrieveRelevantProjectMemory("workspace-a", "SQLite", records, { maxCharacters: 12001 })).toThrow(/maxCharacters/);
	});

	it("splits compound category names into searchable terms", () => {
		const technicalDecision = {
			...record("decision", "Release process", "Keep release checks reproducible."),
			category: "technical-decision" as const,
		};
		const result = retrieveRelevantProjectMemory("workspace-a", "technical", [technicalDecision]);
		expect(result.records.map((entry) => entry.id)).toEqual(["decision"]);
	});

	it("rejects an excessive candidate set before ranking", () => {
		const records = Array.from({ length: 501 }, (_, index) =>
			record(String(index), "SQLite notes", "SQLite storage details."),
		);
		expect(() => retrieveRelevantProjectMemory("workspace-a", "SQLite", records)).toThrow(/candidates/);
	});
});
