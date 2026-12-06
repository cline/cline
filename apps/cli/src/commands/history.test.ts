import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionHistoryRecord } from "@cline/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { exportHistorySession } from "../session/history-export";
import {
	formatCheckpointDetail,
	formatHistoryListLine,
	mergeHistoryStatusRows,
	runHistoryExport,
	runHistoryList,
	runHistoryRename,
} from "./history";

vi.mock("../session/session", () => ({
	getSessionRow: vi.fn(),
	listSessions: vi.fn(),
	readSessionMessagesArtifact: vi.fn(),
	updateSession: vi.fn(),
}));

import {
	getSessionRow,
	listSessions,
	readSessionMessagesArtifact,
	updateSession,
} from "../session/session";

const mockedReadSessionMessagesArtifact = vi.mocked(
	readSessionMessagesArtifact,
);
const mockedGetSessionRow = vi.mocked(getSessionRow);
const mockedListSessions = vi.mocked(listSessions);
const mockedUpdateSession = vi.mocked(updateSession);

function createHistoryRow(
	overrides: Partial<SessionHistoryRecord> = {},
): SessionHistoryRecord {
	return {
		sessionId: "sess_1",
		source: "cli",
		pid: 1,
		startedAt: "2026-01-01T00:00:00.000Z",
		status: "completed",
		interactive: false,
		provider: "mock-provider",
		model: "mock-model",
		cwd: "/tmp/workspace",
		workspaceRoot: "/tmp/workspace",
		enableTools: true,
		enableSpawn: false,
		enableTeams: false,
		isSubagent: false,
		prompt: "hello world",
		updatedAt: "2026-01-01T00:00:00.000Z",
		...overrides,
	};
}

describe("formatHistoryListLine", () => {
	it("includes checkpoint metadata when present", () => {
		const line = formatHistoryListLine(
			createHistoryRow({
				metadata: {
					title: "hello world",
					totalCost: 0.25,
					checkpoint: {
						latest: {
							ref: "abc123",
							createdAt: 1767196800000,
							runCount: 3,
						},
						history: [
							{ ref: "a", createdAt: 1, runCount: 1 },
							{ ref: "b", createdAt: 2, runCount: 2 },
							{ ref: "c", createdAt: 3, runCount: 3 },
						],
					},
				},
			}),
		);

		expect(line).toContain(
			"12/31/2025 16:00 mock-provider:mock-model [completed] | $0.25 | hello world",
		);
	});

	it("prefers custom titles in plain-text history", () => {
		const line = formatHistoryListLine(
			createHistoryRow({
				metadata: { title: "Original prompt", customTitle: "Release checks" },
			}),
		);
		expect(line).toContain("Release checks");
		expect(line).not.toContain("Original prompt");
	});

	it("formats a compact checkpoint badge summary in the line", () => {
		const line = formatHistoryListLine(
			createHistoryRow({
				metadata: {
					title: "hello world",
					totalCost: 0.25,
					checkpoint: {
						latest: {
							ref: "abc123",
							createdAt: 1767196800000,
							runCount: 3,
						},
						history: [
							{ ref: "a", createdAt: 1, runCount: 1 },
							{ ref: "b", createdAt: 2, runCount: 2 },
							{ ref: "c", createdAt: 3, runCount: 3 },
						],
					},
				},
			}),
		);

		expect(line).toContain(
			"12/31/2025 16:00 mock-provider:mock-model [completed] | $0.25 | hello world",
		);
		expect(line).toMatch(/^\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}/);
	});

	it("formats checkpoint detail text for the selected row footer", () => {
		const detail = formatCheckpointDetail(
			createHistoryRow({
				metadata: {
					title: "hello world",
					totalCost: 0.25,
					checkpoint: {
						latest: {
							ref: "abc123def4567890",
							createdAt: 1767196800000,
							runCount: 3,
						},
						history: [
							{ ref: "a", createdAt: 1, runCount: 1 },
							{ ref: "b", createdAt: 2, runCount: 2 },
							{ ref: "c", createdAt: 3, runCount: 3 },
						],
					},
				},
			}),
		);

		expect(detail).toContain("Checkpoint");
		expect(detail).toContain("run 3");
		expect(detail).toContain("3 total");
	});

	it("omits checkpoint summary when absent", () => {
		const line = formatHistoryListLine(
			createHistoryRow({
				metadata: {
					title: "hello world",
					totalCost: 0.25,
				},
			}),
		);

		expect(line).not.toContain("checkpoints:");
	});

	it("omits cost for subscription-backed providers", () => {
		const line = formatHistoryListLine(
			createHistoryRow({
				provider: "openai-codex",
				model: "gpt-5.4",
				metadata: {
					title: "hello world",
					totalCost: 0.25,
				},
			}),
		);

		expect(line).toContain("openai-codex:gpt-5.4 [completed] | hello world");
		expect(line).not.toContain("$0.25");
	});

	it("merges refreshed session status without dropping hydrated display metadata", () => {
		const current = createHistoryRow({
			metadata: { title: "hydrated title", totalCost: 0.25 },
			status: "running",
			updatedAt: "2026-01-01T00:00:00.000Z",
		});
		const [merged] = mergeHistoryStatusRows(
			[current],
			[
				createHistoryRow({
					sessionId: current.sessionId,
					metadata: undefined,
					prompt: undefined,
					status: "completed",
					endedAt: "2026-01-01T00:02:00.000Z",
					updatedAt: "2026-01-01T00:02:00.000Z",
				}),
			],
		);

		expect(merged).toMatchObject({
			sessionId: current.sessionId,
			status: "completed",
			endedAt: "2026-01-01T00:02:00.000Z",
			updatedAt: "2026-01-01T00:02:00.000Z",
			metadata: { title: "hydrated title", totalCost: 0.25 },
		});
	});
});

describe("runHistoryList", () => {
	afterEach(() => {
		vi.clearAllMocks();
	});

	it("requests hydrated text history rows so titles can come from messages", async () => {
		const row = createHistoryRow({
			prompt: undefined,
			metadata: { title: "hydrated title", totalCost: 0.25 },
		});
		mockedListSessions.mockResolvedValue([row]);
		const io = {
			writeln: vi.fn(),
			writeErr: vi.fn(),
		};

		const code = await runHistoryList({
			limit: 25,
			outputMode: "text",
			io,
		});

		expect(code).toBe(0);
		expect(mockedListSessions).toHaveBeenCalledWith(25, {
			hydrate: true,
		});
		expect(io.writeln).toHaveBeenCalledWith(
			expect.stringContaining("hydrated title"),
		);
	});

	it("keeps json history listing unhydrated", async () => {
		const row = createHistoryRow({ prompt: undefined, metadata: undefined });
		mockedListSessions.mockResolvedValue([row]);
		const writeSpy = vi
			.spyOn(process.stdout, "write")
			.mockImplementation(() => true);

		const code = await runHistoryList({
			limit: 25,
			outputMode: "json",
		});

		expect(code).toBe(0);
		expect(mockedListSessions).toHaveBeenCalledWith(25, {
			hydrate: false,
		});
		expect(writeSpy).toHaveBeenCalledWith(JSON.stringify([row]));
		writeSpy.mockRestore();
	});

	it("defaults history listing to 50 rows", async () => {
		mockedListSessions.mockResolvedValue([]);
		const io = {
			writeln: vi.fn(),
			writeErr: vi.fn(),
		};

		const code = await runHistoryList({
			limit: Number.NaN,
			outputMode: "text",
			io,
		});

		expect(code).toBe(0);
		expect(mockedListSessions).toHaveBeenCalledWith(50, {
			hydrate: true,
		});
		expect(io.writeln).toHaveBeenCalledWith("No history found.");
	});
});

describe("runHistoryRename", () => {
	afterEach(() => {
		vi.clearAllMocks();
	});

	it("preserves metadata and changes only the custom display title", async () => {
		mockedGetSessionRow.mockResolvedValue({
			metadata: {
				title: "Original prompt",
				totalCost: 0.25,
				checkpoint: { latest: { runCount: 3 } },
			},
		} as never);
		mockedUpdateSession.mockResolvedValue({ updated: true });
		const io = { writeln: vi.fn(), writeErr: vi.fn() };

		const code = await runHistoryRename(
			"sess_1",
			"  Release checks  ",
			"text",
			io,
		);

		expect(code).toBe(0);
		expect(mockedUpdateSession).toHaveBeenCalledWith("sess_1", {
			metadata: {
				title: "Original prompt",
				totalCost: 0.25,
				checkpoint: { latest: { runCount: 3 } },
				customTitle: "Release checks",
			},
		});
		expect(io.writeln).toHaveBeenCalledWith(
			'Renamed session sess_1 to "Release checks"',
		);
	});

	it("rejects an empty title without reading or updating the session", async () => {
		const io = { writeln: vi.fn(), writeErr: vi.fn() };
		expect(await runHistoryRename("sess_1", "   ", "text", io)).toBe(1);
		expect(mockedGetSessionRow).not.toHaveBeenCalled();
		expect(mockedUpdateSession).not.toHaveBeenCalled();
		expect(io.writeErr).toHaveBeenCalledWith(
			"history rename requires a non-empty --title <text>",
		);
	});

	it("reports a missing session without issuing an update", async () => {
		mockedGetSessionRow.mockResolvedValue(undefined);
		const io = { writeln: vi.fn(), writeErr: vi.fn() };
		expect(
			await runHistoryRename("missing", "Release checks", "text", io),
		).toBe(1);
		expect(mockedUpdateSession).not.toHaveBeenCalled();
		expect(io.writeErr).toHaveBeenCalledWith("Session missing not found");
	});

	it("returns the update result as JSON", async () => {
		mockedGetSessionRow.mockResolvedValue({
			metadata: { title: "Original" },
		} as never);
		mockedUpdateSession.mockResolvedValue({ updated: true });
		const writeSpy = vi
			.spyOn(process.stdout, "write")
			.mockImplementation(() => true);
		const io = { writeln: vi.fn(), writeErr: vi.fn() };

		await runHistoryRename("sess_1", "Release checks", "json", io);

		expect(writeSpy).toHaveBeenCalledWith(JSON.stringify({ updated: true }));
		writeSpy.mockRestore();
	});
});

describe("runHistoryExport", () => {
	let tempDir = "";

	afterEach(async () => {
		vi.clearAllMocks();
		if (tempDir) {
			await rm(tempDir, { recursive: true, force: true });
			tempDir = "";
		}
	});

	it("writes standalone html from a persisted messages artifact", async () => {
		tempDir = await mkdtemp(join(tmpdir(), "cline-history-export-"));
		const outputPath = join(tempDir, "export.html");
		const artifact = {
			version: 1,
			updated_at: "2026-04-22T17:42:10.123Z",
			sessionId: "sess_1",
			messages: [
				{
					id: "m1",
					role: "user",
					content: [{ type: "text", text: "hello" }],
				},
				{
					id: "m2",
					role: "assistant",
					content: [{ type: "text", text: "world" }],
				},
			],
		} satisfies NonNullable<
			Awaited<ReturnType<typeof readSessionMessagesArtifact>>
		>;
		mockedReadSessionMessagesArtifact.mockResolvedValue(artifact);
		const io = {
			writeln: vi.fn(),
			writeErr: vi.fn(),
		};

		const code = await runHistoryExport("sess_1", outputPath, "text", io);

		expect(code).toBe(0);
		expect(io.writeErr).not.toHaveBeenCalled();
		expect(io.writeln).toHaveBeenCalledWith(
			expect.stringContaining(outputPath),
		);
		await expect(readFile(outputPath, "utf8")).resolves.toContain("world");
	});

	it("writes structured JSON from a persisted messages artifact", async () => {
		tempDir = await mkdtemp(join(tmpdir(), "cline-history-export-"));
		const artifact = {
			version: 1,
			updated_at: "2026-04-22T17:42:10.123Z",
			sessionId: "sess_1",
			systemPrompt: "Be helpful",
			messages: [
				{
					id: "m1",
					role: "user",
					content: [{ type: "text", text: "hello" }],
				},
				{
					id: "m2",
					role: "assistant",
					content: [{ type: "text", text: "world" }],
				},
			],
		} satisfies NonNullable<
			Awaited<ReturnType<typeof readSessionMessagesArtifact>>
		>;
		mockedReadSessionMessagesArtifact.mockResolvedValue(artifact);

		const targetPath = await exportHistorySession({
			sessionId: "sess_1",
			format: "json",
			outputDirectory: tempDir,
		});

		expect(targetPath).toBe(join(tempDir, "sess_1.json"));
		await expect(
			readFile(targetPath, "utf8").then((contents) => JSON.parse(contents)),
		).resolves.toEqual(artifact);
	});

	it("exports run_commands history with structured command objects", async () => {
		tempDir = await mkdtemp(join(tmpdir(), "cline-history-export-"));
		const outputPath = join(tempDir, "export.html");
		const artifact = {
			version: 1,
			updated_at: "2026-04-22T17:42:10.123Z",
			sessionId: "sess_1",
			messages: [
				{
					id: "m1",
					role: "assistant",
					content: [
						{
							type: "tool_use",
							id: "tool_1",
							name: "run_commands",
							input: {
								commands: [{ command: "cmd", args: ["/c", "dir"] }],
							},
						},
					],
				},
			],
		} satisfies NonNullable<
			Awaited<ReturnType<typeof readSessionMessagesArtifact>>
		>;
		mockedReadSessionMessagesArtifact.mockResolvedValue(artifact);
		const io = {
			writeln: vi.fn(),
			writeErr: vi.fn(),
		};

		const code = await runHistoryExport("sess_1", outputPath, "text", io);

		expect(code).toBe(0);
		expect(io.writeErr).not.toHaveBeenCalled();
		await expect(readFile(outputPath, "utf8")).resolves.toContain("cmd /c dir");
	});

	it("fails when the session artifact is missing", async () => {
		mockedReadSessionMessagesArtifact.mockResolvedValue(undefined);
		const io = {
			writeln: vi.fn(),
			writeErr: vi.fn(),
		};

		const code = await runHistoryExport("sess_missing", undefined, "text", io);

		expect(code).toBe(1);
		expect(io.writeErr).toHaveBeenCalledWith(
			"Session sess_missing not found or has no messages.json",
		);
	});
});
