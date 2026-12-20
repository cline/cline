import { describe, expect, it } from "vitest";
import {
	buildReadFilesKeys,
	extractFullOutputText,
	parseReadFilesInput,
	shortenPath,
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

describe("shortenPath", () => {
	it("keeps short paths unchanged", () => {
		expect(shortenPath("src/a.ts")).toBe("src/a.ts");
	});

	it("shortens long posix paths from the tail", () => {
		const long = "one/two/three/four/five/six/seven/eight/nine/file-name.ts";
		const short = shortenPath(long);
		expect(short.length).toBeLessThanOrEqual(50);
		expect(short.startsWith(".../")).toBe(true);
		expect(short.endsWith("file-name.ts")).toBe(true);
	});

	it("shortens long Windows paths instead of keeping them in full", () => {
		const long =
			"C:\\Users\\guest\\project\\src\\components\\some-really-long-file-name.ts";
		expect(shortenPath(long)).toBe(
			".../src/components/some-really-long-file-name.ts",
		);
	});

	it("handles mixed separators and an exact length limit", () => {
		expect(shortenPath("C:\\workspace/src\\main.ts", 15)).toBe(
			".../src/main.ts",
		);
	});

	it("keeps the extension when the file name alone is too long", () => {
		expect(shortenPath("C:\\src\\long-file-name.ts", 11)).toBe("...-name.ts");
	});

	it("does not split a surrogate pair when clipping a file name", () => {
		expect(shortenPath("src/long-name🌍ok.ts", 9)).toBe("...ok.ts");
	});

	it("respects limits smaller than the prefix", () => {
		expect(shortenPath("C:\\src\\name.ts", 3)).toBe("...");
		expect(shortenPath("C:\\src\\name.ts", 0)).toBe("");
	});
});
