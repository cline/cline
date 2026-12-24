import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApplyPatchExecutor } from "./apply-patch";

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

describe("createApplyPatchExecutor", () => {
	let tempDir: string;

	beforeEach(async () => {
		tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "apply-patch-"));
	});

	afterEach(async () => {
		await fs.rm(tempDir, { recursive: true, force: true });
	});

	it("applies the documented freeform patch format without shell wrappers", async () => {
		const filePath = path.join(tempDir, "page.tsx");
		await fs.writeFile(
			filePath,
			[
				"export default function Page() {",
				"\treturn (",
				"\t\t<div>",
				'\t\t\t<button onClick={() => console.log("clicked")}>Click me</button>',
				"\t\t</div>",
				"\t);",
				"}",
			].join("\n"),
			"utf-8",
		);

		const execute = createApplyPatchExecutor();
		const result = await execute(
			{
				input: [
					"*** Update File: page.tsx",
					"@@",
					" export default function Page() {",
					" \treturn (",
					" \t\t<div>",
					' \t\t\t<button onClick={() => console.log("clicked")}>Click me</button>',
					'+\t\t\t<button onClick={() => console.log("cancel clicked")}>Cancel</button>',
					" \t\t</div>",
					" \t);",
					" }",
				].join("\n"),
			},
			tempDir,
			{} as never,
		);

		await expect(fs.readFile(filePath, "utf-8")).resolves.toContain(
			'console.log("cancel clicked")',
		);
		expect(result).toContain("Successfully applied patch");
		expect(result).toContain("page.tsx");
	});

	it("accepts the legacy shell wrapper around the patch", async () => {
		const filePath = path.join(tempDir, "note.txt");
		const execute = createApplyPatchExecutor();

		await execute(
			{
				input: [
					"%%bash",
					'apply_patch <<"EOF"',
					"*** Begin Patch",
					"*** Add File: note.txt",
					"+hello",
					"*** End Patch",
					"EOF",
				].join("\n"),
			},
			tempDir,
			{} as never,
		);

		await expect(fs.readFile(filePath, "utf-8")).resolves.toBe("hello");
	});

	it("does not strip valid patch lines that begin with wrapper tokens after the patch prefix", async () => {
		const filePath = path.join(tempDir, "note.txt");
		await fs.writeFile(
			filePath,
			["alpha", "EOF literal", "``` fence", "omega"].join("\n"),
			"utf-8",
		);

		const execute = createApplyPatchExecutor();
		await execute(
			{
				input: [
					"*** Update File: note.txt",
					"@@",
					" alpha",
					" EOF literal",
					" ``` fence",
					"+tail",
					" omega",
				].join("\n"),
			},
			tempDir,
			{} as never,
		);

		await expect(fs.readFile(filePath, "utf-8")).resolves.toBe(
			["alpha", "EOF literal", "``` fence", "tail", "omega"].join("\n"),
		);
	});

	it("accepts an end sentinel with trailing whitespace", async () => {
		const filePath = path.join(tempDir, "note.txt");
		const execute = createApplyPatchExecutor();

		await execute(
			{
				input: [
					"*** Begin Patch",
					"*** Add File: note.txt",
					"+hello",
					"*** End Patch ",
				].join("\n"),
			},
			tempDir,
			{} as never,
		);

		await expect(fs.readFile(filePath, "utf-8")).resolves.toBe("hello");
	});

	// The CRLF branch is exercised for real by Windows CI, where os.EOL is
	// "\r\n" (github.com/cline/cline/issues/13504).
	it("adds new files with the platform-native line ending", async () => {
		const filePath = path.join(tempDir, "added.txt");
		const execute = createApplyPatchExecutor();

		await execute(
			{
				input: [
					"*** Begin Patch",
					"*** Add File: added.txt",
					"+one",
					"+two",
					"*** End Patch",
				].join("\n"),
			},
			tempDir,
			{} as never,
		);

		await expect(fs.readFile(filePath, "utf-8")).resolves.toBe(
			["one", "two"].join(os.EOL),
		);
	});

	it("preserves CRLF line endings when updating a CRLF file", async () => {
		const filePath = path.join(tempDir, "note.txt");
		await fs.writeFile(filePath, "alpha\r\nbeta\r\ngamma", "utf-8");
		const execute = createApplyPatchExecutor();

		// Models emit LF-only patch text even for CRLF files.
		await execute(
			{
				input: [
					"*** Update File: note.txt",
					"@@",
					" alpha",
					"-beta",
					"+BETA",
					"+inserted",
					" gamma",
				].join("\n"),
			},
			tempDir,
			{} as never,
		);

		await expect(fs.readFile(filePath, "utf-8")).resolves.toBe(
			"alpha\r\nBETA\r\ninserted\r\ngamma",
		);
	});

	it("preserves CRLF line endings when a patch moves a CRLF file", async () => {
		const outside = await fs.mkdtemp(path.join(os.tmpdir(), "apply-patch-move-"));
		const filePath = path.join(outside, "old.txt");
		await fs.writeFile(filePath, "one\r\ntwo", "utf-8");
		const execute = createApplyPatchExecutor({ restrictAbsoluteToCwd: false });

		try {
			await execute(
				{
					input: [
						`*** Update File: ${filePath}`,
						`*** Move to: ${path.join(outside, "new.txt")}`,
						"@@",
						" one",
						"-two",
						"+TWO",
					].join("\n"),
				},
				tempDir,
				{} as never,
			);

			await expect(
				fs.readFile(path.join(outside, "new.txt"), "utf-8"),
			).resolves.toBe("one\r\nTWO");
		} finally {
			await fs.rm(outside, { recursive: true, force: true });
		}
	});

	it("updates a pure-LF file without introducing CRLF", async () => {
		const filePath = path.join(tempDir, "lf.txt");
		await fs.writeFile(filePath, "one\ntwo\nthree", "utf-8");
		const execute = createApplyPatchExecutor();

		await execute(
			{
				input: [
					"*** Update File: lf.txt",
					"@@",
					" one",
					"-two",
					"+TWO",
					" three",
				].join("\n"),
			},
			tempDir,
			{} as never,
		);

		await expect(fs.readFile(filePath, "utf-8")).resolves.toBe(
			"one\nTWO\nthree",
		);
	});

	it("refuses to add a file that already exists", async () => {
		const filePath = path.join(tempDir, "note.txt");
		await fs.writeFile(filePath, "important data", "utf-8");
		const execute = createApplyPatchExecutor();

		await expect(
			execute(
				{
					input: [
						"*** Begin Patch",
						"*** Add File: note.txt",
						"+overwritten",
						"*** End Patch",
					].join("\n"),
				},
				tempDir,
				{} as never,
			),
		).rejects.toThrow("Add File Error: File already exists: note.txt");

		await expect(fs.readFile(filePath, "utf-8")).resolves.toBe(
			"important data",
		);
	});

	it("rejects incomplete patch sentinels", async () => {
		const execute = createApplyPatchExecutor();

		await expect(
			execute(
				{
					input: "*** Begin Patch\n*** Add File: note.txt\n+hello",
				},
				tempDir,
				{} as never,
			),
		).rejects.toThrow("Invalid patch text - incomplete sentinels");
	});

	it("rejects a patch when a hunk context does not match", async () => {
		const filePath = path.join(tempDir, "note.txt");
		const original = ["alpha", "beta", "gamma"].join("\n");
		await fs.writeFile(filePath, original, "utf-8");
		const execute = createApplyPatchExecutor();

		await expect(
			execute(
				{
					input: [
						"*** Update File: note.txt",
						"@@",
						" unrelated heading",
						" missing middle",
						"+replacement",
						" absent footer",
					].join("\n"),
				},
				tempDir,
				{} as never,
			),
		).rejects.toThrow(/note\.txt: hunk 1: Could not find matching context/);

		await expect(fs.readFile(filePath, "utf-8")).resolves.toBe(original);
	});
	it("rejects DELETE in secure mode until descriptor-relative unlink is available", async () => {
		const filePath = path.join(tempDir, "protected.txt");
		await fs.writeFile(filePath, "preserve me", "utf-8");
		const execute = createApplyPatchExecutor();
		const patch = ["*** Begin Patch", "*** Delete File: protected.txt", "*** End Patch"].join("\n");
		await expect(execute({ input: patch }, tempDir, {} as never)).rejects.toThrow("Secure DELETE is temporarily unavailable");
		await expect(fs.readFile(filePath, "utf-8")).resolves.toBe("preserve me");
	});

	it("preflights secure DELETE before applying earlier updates", async () => {
		const updatePath = path.join(tempDir, "update-first.txt");
		const deletePath = path.join(tempDir, "delete-second.txt");
		await fs.writeFile(updatePath, "before", "utf-8");
		await fs.writeFile(deletePath, "preserve me", "utf-8");
		const execute = createApplyPatchExecutor();
		const patch = [
			"*** Begin Patch",
			"*** Update File: update-first.txt",
			"@@",
			"-before",
			"+after",
			"*** Delete File: delete-second.txt",
			"*** End Patch",
		].join("\n");

		await expect(execute({ input: patch }, tempDir, {} as never)).rejects.toThrow(
			"Secure DELETE is temporarily unavailable",
		);
		await expect(fs.readFile(updatePath, "utf-8")).resolves.toBe("before");
		await expect(fs.readFile(deletePath, "utf-8")).resolves.toBe("preserve me");
	});

	it("rejects MOVE in secure mode until descriptor-relative rename is available", async () => {
		const filePath = path.join(tempDir, "source.txt");
		await fs.writeFile(filePath, "preserve me", "utf-8");
		const execute = createApplyPatchExecutor();
		const patch = ["*** Begin Patch", "*** Update File: source.txt", "*** Move to: destination.txt", "@@", " preserve me", "*** End Patch"].join("\n");
		await expect(execute({ input: patch }, tempDir, {} as never)).rejects.toThrow("Secure MOVE is temporarily unavailable");
		await expect(fs.readFile(filePath, "utf-8")).resolves.toBe("preserve me");
		await expect(fs.access(path.join(tempDir, "destination.txt"))).rejects.toThrow();
	});

	it("rejects workspace DELETE when external absolute paths are allowed", async () => {
		const filePath = path.join(tempDir, "protected.txt");
		await fs.writeFile(filePath, "preserve me", "utf-8");
		const execute = createApplyPatchExecutor({ restrictAbsoluteToCwd: false });
		const patch = ["*** Begin Patch", "*** Delete File: protected.txt", "*** End Patch"].join("\n");
		await expect(execute({ input: patch }, tempDir, {} as never)).rejects.toThrow("Secure DELETE is temporarily unavailable");
		await expect(fs.readFile(filePath, "utf-8")).resolves.toBe("preserve me");
	});

	it("rejects workspace MOVE when external absolute paths are allowed", async () => {
		const filePath = path.join(tempDir, "source.txt");
		await fs.writeFile(filePath, "preserve me", "utf-8");
		const execute = createApplyPatchExecutor({ restrictAbsoluteToCwd: false });
		const patch = ["*** Begin Patch", "*** Update File: source.txt", "*** Move to: destination.txt", "@@", " preserve me", "*** End Patch"].join("\n");
		await expect(execute({ input: patch }, tempDir, {} as never)).rejects.toThrow("Secure MOVE is temporarily unavailable");
		await expect(fs.readFile(filePath, "utf-8")).resolves.toBe("preserve me");
		await expect(fs.access(path.join(tempDir, "destination.txt"))).rejects.toThrow();
	});

	it("adds a workspace file whose name begins with two dots", async () => {
		const filePath = path.join(tempDir, "..notes.txt");
		const execute = createApplyPatchExecutor();
		await execute(
			{
				input: [
					"*** Begin Patch",
					"*** Add File: ..notes.txt",
					"+valid workspace file",
					"*** End Patch",
				].join("\n"),
			},
			tempDir,
			{} as never,
		);
		await expect(fs.readFile(filePath, "utf-8")).resolves.toBe("valid workspace file");
	});

	it("keeps workspace path protections when external absolute paths are allowed", async () => {
		const outside = await fs.mkdtemp(path.join(os.tmpdir(), "apply-patch-outside-"));
		const outsideFile = path.join(outside, "outside.txt");
		const workspaceFile = path.join(tempDir, "workspace.txt");
		try {
			await fs.writeFile(outsideFile, "unchanged", "utf-8");
			await fs.writeFile(workspaceFile, "before", "utf-8");
			const execute = createApplyPatchExecutor({ restrictAbsoluteToCwd: false });

			await execute(
				{
					input: [
						"*** Begin Patch",
						"*** Update File: workspace.txt",
						"@@",
						"-before",
						"+after",
						"*** End Patch",
					].join("\n"),
				},
				tempDir,
				{} as never,
			);
			await expect(fs.readFile(workspaceFile, "utf-8")).resolves.toBe("after");

			const linked = await tryCreateDirectoryLink(outside, path.join(tempDir, "linked-directory"));
			if (!linked) {
				throw new Error(
					"Directory symlink/junction setup failed; workspace symlink-parent rejection was not verified",
				);
			}
			await expect(
				execute(
					{
						input: [
							"*** Begin Patch",
							"*** Update File: linked-directory/outside.txt",
							"@@",
							"-unchanged",
							"+tampered",
							"*** End Patch",
						].join("\n"),
					},
					tempDir,
					{} as never,
				),
			).rejects.toThrow(/symbolic-link|Refusing write|symlink|hard.?link/i);
			await expect(fs.readFile(outsideFile, "utf-8")).resolves.toBe("unchanged");
		} finally {
			await fs.rm(outside, { recursive: true, force: true });
		}
	});

	it("rejects absolute patch targets outside cwd when explicitly restricted", async () => {
		const outside = await fs.mkdtemp(path.join(os.tmpdir(), "apply-patch-outside-"));
		const target = path.join(outside, "blocked.txt");
		try {
			const execute = createApplyPatchExecutor({ restrictAbsoluteToCwd: true });
			const patch = ["*** Begin Patch", `*** Add File: ${target}`, "+blocked", "*** End Patch"].join("\n");
			await expect(execute({ input: patch }, tempDir, {} as never)).rejects.toThrow("Path must stay within cwd");
			await expect(fs.access(target)).rejects.toThrow();
		} finally {
			await fs.rm(outside, { recursive: true, force: true });
		}
	});
});
