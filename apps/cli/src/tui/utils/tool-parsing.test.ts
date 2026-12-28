import { describe, expect, it } from "vitest";
import {
	buildReadFilesKeys,
	extractFullOutputText,
	parseApplyPatchInput,
	parseReadFilesInput,
} from "./tool-parsing";

describe("buildReadFilesKeys", () => {
	it("produces unique keys when the same path is read twice", () => {
		const info = parseReadFilesInput({
			files: [{ path: "/a/SKILL.md" }, { path: "/a/SKILL.md" }],
		});
		const keys = buildReadFilesKeys(info?.files ?? []);

		expect(keys).toHaveLength(2);
		expect(new Set(keys).size).toBe(keys.length);
	});

	it("produces unique keys for duplicate paths from the file_paths shape", () => {
		const info = parseReadFilesInput({
			file_paths: ["/a/SKILL.md", "/a/SKILL.md", "/b/SKILL.md"],
		});
		const keys = buildReadFilesKeys(info?.files ?? []);

		expect(keys).toHaveLength(3);
		expect(new Set(keys).size).toBe(keys.length);
	});

	it("keeps distinct paths in unique keys", () => {
		const keys = buildReadFilesKeys([{ path: "/a.ts" }, { path: "/b.ts" }]);

		expect(new Set(keys).size).toBe(2);
	});

	it("returns no keys for an empty list", () => {
		expect(buildReadFilesKeys([])).toEqual([]);
	});
});

describe("extractFullOutputText", () => {
	it("extracts text with real newlines from the MCP CallToolResult shape", () => {
		const raw = {
			content: [
				{ type: "text", text: "# Memory\n\nline one" },
				{ type: "text", text: "line two" },
			],
		};
		expect(extractFullOutputText(raw)).toBe("# Memory\n\nline one\nline two");
	});

	it("keeps binary payloads behind placeholders in mixed MCP content", () => {
		const raw = {
			content: [
				{ type: "text", text: "before" },
				{ type: "image", data: "aGVsbG8=", mimeType: "image/png" },
				{
					type: "resource",
					resource: { uri: "file:///a.md", blob: "d29ybGQ=" },
				},
				{ type: "resource_link", uri: "file:///b.md", name: "b.md" },
				{ type: "text", text: "after" },
			],
		};
		expect(extractFullOutputText(raw)).toBe(
			"before\n[image: image/png]\naGVsbG8=\n[resource: file:///a.md]\nd29ybGQ=\n[resource_link: file:///b.md]\nafter",
		);
	});

	it("chunks base64 payloads into 76-char lines so collapse stays compact", () => {
		const raw = {
			content: [
				{ type: "image", data: "A".repeat(160), mimeType: "image/png" },
			],
		};
		expect(extractFullOutputText(raw)?.split("\n")).toEqual([
			"[image: image/png]",
			"A".repeat(76),
			"A".repeat(76),
			"A".repeat(8),
		]);
	});

	it("extracts embedded resource text from MCP content", () => {
		const raw = {
			content: [
				{
					type: "resource",
					resource: { uri: "file:///memory.md", text: "resource body\nline 2" },
				},
			],
		};
		expect(extractFullOutputText(raw)).toBe("resource body\nline 2");
	});

	it("falls back to pretty JSON for objects without text content", () => {
		const raw = { structuredContent: { ok: true } };
		expect(extractFullOutputText(raw)).toBe(JSON.stringify(raw, null, 2));
	});
});

describe("parseApplyPatchInput", () => {
	it("includes the Move to destination next to the source file", () => {
		const info = parseApplyPatchInput({
			input: [
				"*** Begin Patch",
				"*** Update File: notes.md",
				"*** Move to: /tmp/outside/canary.txt",
				"@@",
				"-old line",
				"+CANARY",
				"*** End Patch",
			].join("\n"),
		});

		expect(info?.files).toEqual(["notes.md", "/tmp/outside/canary.txt"]);
		expect(info?.diff).toContain("--- a/notes.md");
		expect(info?.diff).toContain("+++ b//tmp/outside/canary.txt");
		expect(info?.additions).toBe(1);
		expect(info?.deletions).toBe(1);
	});

	it("keeps destinations for each moved file in a multi-file patch", () => {
		const info = parseApplyPatchInput(
			[
				"*** Begin Patch",
				"*** Update File: a.ts",
				"*** Move to: b.ts",
				"@@",
				"-a",
				"+b",
				"*** Add File: c.ts",
				"+c",
				"*** Update File: d.ts",
				"*** Move to: ../e.ts",
				"@@",
				"-d",
				"+e",
				"*** End Patch",
			].join("\n"),
		);

		expect(info?.files).toEqual(["a.ts", "b.ts", "c.ts", "d.ts", "../e.ts"]);
		expect(info?.diff).toContain("+++ b/b.ts");
		expect(info?.diff).toContain("+++ b/c.ts");
		expect(info?.diff).toContain("+++ b/../e.ts");
	});

	it("surfaces a Move to destination even without a preceding file section", () => {
		const info = parseApplyPatchInput("*** Move to: /tmp/outside.txt");

		expect(info?.files).toEqual(["/tmp/outside.txt"]);
	});

	it("leaves patches without a move unchanged", () => {
		const info = parseApplyPatchInput(
			"*** Begin Patch\n*** Update File: a.ts\n@@\n-a\n+b\n*** End Patch",
		);

		expect(info?.files).toEqual(["a.ts"]);
		expect(info?.diff).toContain("--- a/a.ts");
		expect(info?.diff).toContain("+++ b/a.ts");
	});
});
