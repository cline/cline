import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { createEditorExecutor } from "./editor";

async function tryCreateDirectoryLink(target: string, linkPath: string): Promise<boolean> {
	try {
		await fs.symlink(target, linkPath, "dir");
		return true;
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (process.platform === "win32") {
			try {
				await fs.symlink(target, linkPath, "junction");
				return true;
			} catch (junctionError) {
				const junctionCode = (junctionError as NodeJS.ErrnoException).code;
				if (
					junctionCode === "EPERM" ||
					junctionCode === "ENOSYS" ||
					code === "EPERM" ||
					code === "ENOSYS"
				) {
					return false;
				}
				throw junctionError;
			}
		}
		if (code === "EPERM" || code === "ENOSYS") {
			return false;
		}
		throw error;
	}
}

const context = {
	agentId: "agent-1",
	conversationId: "conv-1",
	iteration: 1,
};

async function withTempFile(
	content: string,
	run: (filePath: string, dir: string) => Promise<void>,
): Promise<void> {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "agents-editor-"));
	const filePath = path.join(dir, "example.txt");
	await fs.writeFile(filePath, content, "utf-8");
	try {
		await run(filePath, dir);
	} finally {
		await fs.rm(dir, { recursive: true, force: true });
	}
}

describe("createEditorExecutor", () => {
	it("creates a missing file when edit is used", async () => {
		const dir = await fs.mkdtemp(path.join(os.tmpdir(), "agents-editor-"));
		const filePath = path.join(dir, "example.txt");

		try {
			const editor = createEditorExecutor();
			const result = await editor(
				{
					path: filePath,
					new_text: "created with edit",
				},
				dir,
				{
					agentId: "agent-1",
					conversationId: "conv-1",
					iteration: 1,
				},
			);

			expect(result).toBe(`File created successfully at: ${filePath}`);
			await expect(fs.readFile(filePath, "utf-8")).resolves.toBe(
				"created with edit",
			);
		} finally {
			await fs.rm(dir, { recursive: true, force: true });
		}
	});

	it("inserts before a one-based line and appends at the EOF boundary", async () => {
		const dir = await fs.mkdtemp(path.join(os.tmpdir(), "agents-editor-"));
		const filePath = path.join(dir, "example.txt");
		await fs.writeFile(filePath, "one\ntwo", "utf-8");

		try {
			const editor = createEditorExecutor();
			await editor(
				{
					path: filePath,
					new_text: "inserted",
					insert_line: 2,
				},
				dir,
				{
					agentId: "agent-1",
					conversationId: "conv-1",
					iteration: 1,
				},
			);

			await expect(fs.readFile(filePath, "utf-8")).resolves.toBe(
				"one\ninserted\ntwo",
			);

			await editor(
				{
					path: filePath,
					new_text: "tail",
					insert_line: 4,
				},
				dir,
				{
					agentId: "agent-1",
					conversationId: "conv-1",
					iteration: 1,
				},
			);

			await expect(fs.readFile(filePath, "utf-8")).resolves.toBe(
				"one\ninserted\ntwo\ntail",
			);
		} finally {
			await fs.rm(dir, { recursive: true, force: true });
		}
	});

	it("emits a minimal diff for an in-place single-line edit", async () => {
		await withTempFile("a\nb\nc", async (filePath, dir) => {
			const editor = createEditorExecutor();
			const result = await editor(
				{ path: filePath, old_text: "b", new_text: "B" },
				dir,
				context,
			);

			expect(result).toBe(
				`Edited ${filePath}\n\`\`\`diff\n-2: b\n+2: B\n\`\`\``,
			);
		});
	});

	it("only emits the changed region when the edit changes the line count", async () => {
		await withTempFile("a\nb\nc\nd\ne\nf", async (filePath, dir) => {
			const editor = createEditorExecutor();
			const result = await editor(
				{ path: filePath, old_text: "b\nc\nd", new_text: "B" },
				dir,
				context,
			);

			// The trailing unchanged lines (e, f) must not be mispaired into
			// the diff even though their positions shifted.
			expect(result).toBe(
				`Edited ${filePath}\n\`\`\`diff\n-2: b\n-3: c\n-4: d\n+2: B\n\`\`\``,
			);
			await expect(fs.readFile(filePath, "utf-8")).resolves.toBe("a\nB\ne\nf");
		});
	});

	it("emits only additions for a pure insertion via str_replace", async () => {
		await withTempFile("a\nb\nc", async (filePath, dir) => {
			const editor = createEditorExecutor();
			const result = await editor(
				{ path: filePath, old_text: "a\nb", new_text: "a\nnew\nb" },
				dir,
				context,
			);

			expect(result).toBe(`Edited ${filePath}\n\`\`\`diff\n+2: new\n\`\`\``);
		});
	});

	it("truncates long diffs at maxDiffLines while keeping both sides visible", async () => {
		const oldLines = Array.from({ length: 10 }, (_, i) => `old-${i}`);
		await withTempFile(oldLines.join("\n"), async (filePath, dir) => {
			const editor = createEditorExecutor({ maxDiffLines: 3 });
			const result = await editor(
				{
					path: filePath,
					old_text: oldLines.join("\n"),
					new_text: "replaced",
				},
				dir,
				context,
			);

			expect(result).toBe(
				`Edited ${filePath}\n\`\`\`diff\n-1: old-0\n-2: old-1\n+1: replaced\n... diff truncated (8 more removed, 0 more added lines) ...\n\`\`\``,
			);
		});
	});

	it("does not drop additions when removals alone exhaust maxDiffLines", async () => {
		const oldLines = Array.from({ length: 6 }, (_, i) => `old-${i}`);
		const newLines = Array.from({ length: 4 }, (_, i) => `new-${i}`);
		await withTempFile(oldLines.join("\n"), async (filePath, dir) => {
			const editor = createEditorExecutor({ maxDiffLines: 6 });
			const result = await editor(
				{
					path: filePath,
					old_text: oldLines.join("\n"),
					new_text: newLines.join("\n"),
				},
				dir,
				context,
			);

			// Budget splits 3/3 instead of removals consuming all 6 lines and
			// reporting +0 additions.
			expect(result).toBe(
				`Edited ${filePath}\n\`\`\`diff\n-1: old-0\n-2: old-1\n-3: old-2\n+1: new-0\n+2: new-1\n+3: new-2\n... diff truncated (3 more removed, 1 more added lines) ...\n\`\`\``,
			);
		});
	});

	it("preserves CRLF line endings when inserting LF-only text into a CRLF file", async () => {
		await withTempFile("one\r\ntwo\r\nthree", async (filePath, dir) => {
			const editor = createEditorExecutor();
			await editor(
				{
					path: filePath,
					new_text: "first\nsecond",
					insert_line: 2,
				},
				dir,
				context,
			);

			await expect(fs.readFile(filePath, "utf-8")).resolves.toBe(
				"one\r\nfirst\r\nsecond\r\ntwo\r\nthree",
			);
		});
	});

	it("replaces multi-line LF old_text in a CRLF file and keeps CRLF endings", async () => {
		await withTempFile("a\r\nb\r\nc\r\nd", async (filePath, dir) => {
			const editor = createEditorExecutor();
			// Reads strip "\r", so the model round-trips LF-only text even
			// though the file on disk is CRLF.
			const result = await editor(
				{ path: filePath, old_text: "b\nc", new_text: "B\nC\nX" },
				dir,
				context,
			);

			expect(result).toBe(
				`Edited ${filePath}\n\`\`\`diff\n-2: b\n-3: c\n+2: B\n+3: C\n+4: X\n\`\`\``,
			);
			await expect(fs.readFile(filePath, "utf-8")).resolves.toBe(
				"a\r\nB\r\nC\r\nX\r\nd",
			);
		});
	});

	// The CRLF branch is exercised for real by Windows CI, where os.EOL is
	// "\r\n" (github.com/cline/cline/issues/13504).
	it("creates new files with the platform-native line ending", async () => {
		const dir = await fs.mkdtemp(path.join(os.tmpdir(), "agents-editor-"));
		const filePath = path.join(dir, "fresh.txt");

		try {
			const editor = createEditorExecutor();
			await editor(
				{ path: filePath, new_text: "one\ntwo\nthree" },
				dir,
				context,
			);

			await expect(fs.readFile(filePath, "utf-8")).resolves.toBe(
				["one", "two", "three"].join(os.EOL),
			);
		} finally {
			await fs.rm(dir, { recursive: true, force: true });
		}
	});

	it("replaces text in a pure-LF file without introducing CRLF", async () => {
		await withTempFile("a\nb\nc", async (filePath, dir) => {
			const editor = createEditorExecutor();
			await editor(
				{ path: filePath, old_text: "b\nc", new_text: "B\r\nC" },
				dir,
				context,
			);

			await expect(fs.readFile(filePath, "utf-8")).resolves.toBe("a\nB\nC");
		});
	});

	it("inserts $-sequences in new_text literally", async () => {
		await withTempFile("a\nb\nc", async (filePath, dir) => {
			const editor = createEditorExecutor();
			await editor(
				{
					path: filePath,
					old_text: "b",
					new_text: "cost=$100 pid=$$ match=$& rest=$'",
				},
				dir,
				context,
			);

			await expect(fs.readFile(filePath, "utf-8")).resolves.toBe(
				"a\ncost=$100 pid=$$ match=$& rest=$'\nc",
			);
		});
	});

	it("serializes concurrent edits to the same file instead of losing an update", async () => {
		await withTempFile("original", async (filePath, dir) => {
			const editor = createEditorExecutor();
			const results = await Promise.allSettled([
				editor(
					{ path: filePath, old_text: "original", new_text: "first" },
					dir,
					context,
				),
				editor(
					{ path: filePath, old_text: "original", new_text: "second" },
					dir,
					context,
				),
			]);

			expect(
				results.filter((result) => result.status === "fulfilled"),
			).toHaveLength(1);
			expect(
				results.filter((result) => result.status === "rejected"),
			).toHaveLength(1);
			await expect(fs.readFile(filePath, "utf-8")).resolves.toMatch(/^(first|second)$/);
		});
	});

	it("creates a file when multiple parent directories do not yet exist", async () => {
		const dir = await fs.mkdtemp(path.join(os.tmpdir(), "agents-editor-"));
		const filePath = path.join(dir, "nested", "deeper", "example.txt");
		try {
			const editor = createEditorExecutor();
			const result = await editor(
				{ path: filePath, new_text: "created in nested directories" },
				dir,
				context,
			);
			expect(result).toBe(`File created successfully at: ${filePath}`);
			await expect(fs.readFile(filePath, "utf-8")).resolves.toBe(
				"created in nested directories",
			);
		} finally {
			await fs.rm(dir, { recursive: true, force: true });
		}
	});

	it("serializes edits addressed through a symlink alias", async () => {
		if (process.platform === "win32") return;
		await withTempFile("original", async (filePath, dir) => {
			const aliasPath = path.join(dir, "alias.txt");
			await fs.symlink(filePath, aliasPath);
			const editor = createEditorExecutor();
			const results = await Promise.allSettled([
				editor({ path: filePath, old_text: "original", new_text: "first" }, dir, context),
				editor({ path: aliasPath, old_text: "original", new_text: "second" }, dir, context),
			]);
			expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
			expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
			await expect(fs.readFile(filePath, "utf-8")).resolves.toMatch(/^(first|second)$/);
		});
	});

	it("rejects insert_line 0 with the valid one-based boundary range", async () => {
		const dir = await fs.mkdtemp(path.join(os.tmpdir(), "agents-editor-"));
		const filePath = path.join(dir, "example.txt");
		await fs.writeFile(filePath, "one\ntwo", "utf-8");

		try {
			const editor = createEditorExecutor();

			await expect(
				editor(
					{
						path: filePath,
						new_text: "invalid",
						insert_line: 0,
					},
					dir,
					{
						agentId: "agent-1",
						conversationId: "conv-1",
						iteration: 1,
					},
				),
			).rejects.toThrow(
				"Invalid insert_line: 0. insert_line must be a positive one-based boundary line in the range 1-3. Use 3 to append at EOF.",
			);
			await expect(fs.readFile(filePath, "utf-8")).resolves.toBe("one\ntwo");
		} finally {
			await fs.rm(dir, { recursive: true, force: true });
		}
	});
	it("creates a workspace file whose name begins with two dots", async () => {
		const dir = await fs.mkdtemp(path.join(os.tmpdir(), "agents-editor-dot-name-"));
		const filePath = path.join(dir, "..notes.txt");
		try {
			const editor = createEditorExecutor();
			await editor({ path: filePath, new_text: "valid workspace file" }, dir, context);
			await expect(fs.readFile(filePath, "utf-8")).resolves.toBe("valid workspace file");
		} finally {
			await fs.rm(dir, { recursive: true, force: true });
		}
	});

	it("rejects absolute paths outside cwd by default", async () => {
		const root = await fs.mkdtemp(path.join(os.tmpdir(), "agents-editor-root-"));
		const outside = await fs.mkdtemp(path.join(os.tmpdir(), "agents-editor-outside-"));
		const target = path.join(outside, "outside.txt");
		try {
			await fs.writeFile(target, "unchanged", "utf-8");
			const editor = createEditorExecutor();
			await expect(editor({ path: target, new_text: "blocked" }, root, context)).rejects.toThrow("Path must stay within cwd");
			await expect(fs.readFile(target, "utf-8")).resolves.toBe("unchanged");
		} finally {
			await fs.rm(root, { recursive: true, force: true });
			await fs.rm(outside, { recursive: true, force: true });
		}
	});

	it("keeps workspace path protections when external absolute paths are allowed", async () => {
		const root = await fs.mkdtemp(path.join(os.tmpdir(), "agents-editor-root-"));
		const outside = await fs.mkdtemp(path.join(os.tmpdir(), "agents-editor-outside-"));
		const workspaceFile = path.join(root, "workspace.txt");
		const outsideFile = path.join(outside, "outside.txt");
		try {
			await fs.writeFile(outsideFile, "unchanged", "utf-8");

			const defaultEditor = createEditorExecutor();
			await expect(defaultEditor({ path: outsideFile, new_text: "blocked" }, root, context)).rejects.toThrow("Path must stay within cwd");
			await expect(fs.readFile(outsideFile, "utf-8")).resolves.toBe("unchanged");

			const restrictedEditor = createEditorExecutor({ restrictAbsoluteToCwd: true });
			await expect(restrictedEditor({ path: outsideFile, new_text: "blocked" }, root, context)).rejects.toThrow("Path must stay within cwd");
			await expect(fs.readFile(outsideFile, "utf-8")).resolves.toBe("unchanged");

			const editor = createEditorExecutor({ restrictAbsoluteToCwd: false });
			await editor({ path: "workspace.txt", new_text: "workspace update" }, root, context);
			await expect(fs.readFile(workspaceFile, "utf-8")).resolves.toBe("workspace update");

			const linked = await tryCreateDirectoryLink(outside, path.join(root, "linked-directory"));
			if (!linked) {
				throw new Error(
					"Directory symlink/junction setup failed; workspace symlink-parent rejection was not verified",
				);
			}
			await expect(
				editor({ path: path.join("linked-directory", "outside.txt"), old_text: "unchanged", new_text: "tampered" }, root, context),
			).rejects.toThrow(/symbolic-link|Refusing write/);
			await expect(fs.readFile(outsideFile, "utf-8")).resolves.toBe("unchanged");
		} finally {
			await fs.rm(root, { recursive: true, force: true });
			await fs.rm(outside, { recursive: true, force: true });
		}
	});

	it("rejects absolute paths outside cwd when explicitly restricted", async () => {
		const root = await fs.mkdtemp(path.join(os.tmpdir(), "agents-editor-root-"));
		const outside = await fs.mkdtemp(path.join(os.tmpdir(), "agents-editor-outside-"));
		const target = path.join(outside, "outside.txt");
		try {
			await fs.writeFile(target, "unchanged", "utf-8");
			const editor = createEditorExecutor({ restrictAbsoluteToCwd: true });
			await expect(editor({ path: target, new_text: "blocked" }, root, context)).rejects.toThrow("Path must stay within cwd");
			await expect(fs.readFile(target, "utf-8")).resolves.toBe("unchanged");
		} finally {
			await fs.rm(root, { recursive: true, force: true });
			await fs.rm(outside, { recursive: true, force: true });
		}
	});
});
