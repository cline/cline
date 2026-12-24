/**
 * Apply Patch Executor
 *
 * Built-in implementation for the documented GPT-5 apply_patch grammar.
 * It accepts the freeform patch body directly and tolerates the legacy shell
 * wrapper form used by older prompts.
 */

import * as fs from "node:fs/promises";
import * as path from "node:path";
import { readFileWithPathProtection, writeFileWithPathProtection } from "./secure-file-write";
import type { AgentToolContext } from "@cline/shared";
import type { ApplyPatchInput } from "../schemas";
import type { ApplyPatchExecutor } from "../types";
import {
	BASH_WRAPPERS,
	DiffError,
	PATCH_MARKERS,
	PatchActionType,
	type PatchChunk,
	PatchParser,
	type PatchWarning,
} from "./apply-patch-parser";
import {
	detectLineEnding,
	type LineEnding,
	normalizeLineEndings,
	normalizeNewFileLineEndings,
} from "./line-endings";

export interface PatchFileChange {
	type: PatchActionType;
	oldContent?: string;
	newContent?: string;
	movePath?: string;
}

interface NormalizedPatchInput {
	lines: string[];
}

/**
 * Options for the apply_patch executor
 */
export interface ApplyPatchExecutorOptions {
	/**
	 * File encoding used for read/write operations
	 * @default "utf-8"
	 */
	encoding?: BufferEncoding;

	/**
	 * Restrict relative-path file operations to paths inside cwd.
	 * @default true
	 */
	restrictToCwd?: boolean;

	/** Restrict absolute paths to cwd as well as relative paths. @default true */
	restrictAbsoluteToCwd?: boolean;
}

function isPathWithinCwd(cwd: string, filePath: string): boolean {
	const relative = path.relative(path.resolve(cwd), path.resolve(filePath));
	return (
		relative === "" ||
		(relative !== ".." &&
			!relative.startsWith(`..${path.sep}`) &&
			!path.isAbsolute(relative))
	);
}

function resolveFilePath(
	cwd: string,
	inputPath: string,
	restrictToCwd: boolean,
	restrictAbsoluteToCwd: boolean,
): string {
	const isAbsoluteInput = path.isAbsolute(inputPath);
	const resolved = isAbsoluteInput
		? path.normalize(inputPath)
		: path.resolve(cwd, inputPath);
	if (!restrictToCwd || (isAbsoluteInput && !restrictAbsoluteToCwd)) {
		return resolved;
	}

	if (!isPathWithinCwd(cwd, resolved)) {
		throw new DiffError(`Path must stay within cwd: ${inputPath}`);
	}
	return resolved;
}

function splitPatchInputLines(input: string): string[] {
	return input.split("\n").map((line) => line.replace(/\r$/, ""));
}

function isWrapperLine(line: string): boolean {
	if (line.trim() === "") {
		return false;
	}
	return BASH_WRAPPERS.some((wrapper) => line.startsWith(wrapper));
}

function trimWrapperLines(lines: string[]): string[] {
	let start = 0;
	let end = lines.length;

	while (start < end && isWrapperLine(lines[start] ?? "")) {
		start++;
	}

	while (end > start && isWrapperLine(lines[end - 1] ?? "")) {
		end--;
	}

	return lines.slice(start, end);
}

function normalizePatchInput(input: string): NormalizedPatchInput {
	const rawLines = splitPatchInputLines(input);
	const beginIndex = rawLines.findIndex((line) =>
		line.startsWith(PATCH_MARKERS.BEGIN),
	);
	let endIndex = -1;
	for (let i = rawLines.length - 1; i >= 0; i--) {
		if (rawLines[i]?.startsWith(PATCH_MARKERS.END)) {
			endIndex = i;
			break;
		}
	}

	if (beginIndex !== -1 || endIndex !== -1) {
		if (beginIndex === -1 || endIndex === -1 || endIndex < beginIndex) {
			throw new DiffError(
				"Invalid patch text - incomplete sentinels. Try breaking it into smaller patches.",
			);
		}
		const lines = rawLines.slice(beginIndex, endIndex + 1);
		return {
			lines,
		};
	}

	const stripped = trimWrapperLines(rawLines);
	while (stripped.length > 0 && stripped[0] === "") {
		stripped.shift();
	}
	while (stripped.length > 0 && stripped[stripped.length - 1] === "") {
		stripped.pop();
	}

	const lines = [PATCH_MARKERS.BEGIN, ...stripped, PATCH_MARKERS.END];
	return {
		lines,
	};
}

function extractFilesForOperations(
	lines: readonly string[],
	markers: readonly string[],
): string[] {
	const files = new Set<string>();

	for (const line of lines) {
		for (const marker of markers) {
			if (line.startsWith(marker)) {
				files.add(line.substring(marker.length).trim());
				break;
			}
		}
	}

	return [...files];
}

function applyChunks(
	content: string,
	chunks: PatchChunk[],
	filePath: string,
): string {
	if (chunks.length === 0) {
		return content;
	}

	const lines = content.split("\n");
	const result: string[] = [];
	let currentIndex = 0;

	for (const chunk of chunks) {
		if (chunk.origIndex > lines.length) {
			throw new DiffError(
				`${filePath}: chunk.origIndex ${chunk.origIndex} > lines.length ${lines.length}`,
			);
		}
		if (currentIndex > chunk.origIndex) {
			throw new DiffError(
				`${filePath}: currentIndex ${currentIndex} > chunk.origIndex ${chunk.origIndex}`,
			);
		}
		result.push(...lines.slice(currentIndex, chunk.origIndex));
		result.push(...chunk.insLines);
		currentIndex = chunk.origIndex + chunk.delLines.length;
	}

	result.push(...lines.slice(currentIndex));
	return result.join("\n");
}

interface LoadedFiles {
	/**
	 * File contents normalized to LF. The parser and chunk math work in LF
	 * space because models emit LF-only patch text even for CRLF files.
	 */
	files: Record<string, string>;
	/** Each file's own EOL, restored onto the output after chunks apply. */
	eols: Record<string, LineEnding>;
}

async function loadFiles(
	lines: readonly string[],
	cwd: string,
	encoding: BufferEncoding,
	restrictToCwd: boolean,
	restrictAbsoluteToCwd: boolean,
): Promise<LoadedFiles> {
	const filesToLoad = extractFilesForOperations(lines, [
		PATCH_MARKERS.UPDATE,
		PATCH_MARKERS.DELETE,
	]);
	const files: Record<string, string> = {};
	const eols: Record<string, LineEnding> = {};

	for (const filePath of filesToLoad) {
		const absolutePath = resolveFilePath(cwd, filePath, restrictToCwd, restrictAbsoluteToCwd);
		let fileContent: string;
		try {
			fileContent = isPathWithinCwd(cwd, absolutePath)
				? await readFileWithPathProtection(cwd, absolutePath, encoding)
				: await fs.readFile(absolutePath, encoding);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") {
				throw new DiffError(`File not found: ${filePath}`);
			}
			throw error;
		}
		files[filePath] = fileContent.replace(/\r\n/g, "\n");
		eols[filePath] = detectLineEnding(fileContent);
	}

	// ADD targets are loaded only when they already exist, so the parser's
	// "File already exists" guard reflects the real filesystem instead of
	// silently overwriting the file.
	for (const filePath of extractFilesForOperations(lines, [
		PATCH_MARKERS.ADD,
	])) {
		const absolutePath = resolveFilePath(cwd, filePath, restrictToCwd, restrictAbsoluteToCwd);
		try {
			files[filePath] = isPathWithinCwd(cwd, absolutePath)
				? await readFileWithPathProtection(cwd, absolutePath, encoding)
				: await fs.readFile(absolutePath, encoding);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
			// Missing file is the expected case for ADD.
		}
	}

	return { files, eols };
}

function patchToChanges(
	patch: ReturnType<PatchParser["parse"]>["patch"],
	loaded: LoadedFiles,
): Record<string, PatchFileChange> {
	const changes: Record<string, PatchFileChange> = {};
	const originalFiles = loaded.files;
	// Chunk math ran in LF space; restore each file's own EOL on the way out
	// so an UPDATE never rewrites a CRLF file to LF wholesale.
	const withFileEol = (
		filePath: string,
		content: string | undefined,
	): string | undefined =>
		content === undefined
			? undefined
			: normalizeLineEndings(content, loaded.eols[filePath] ?? "\n");

	for (const [filePath, action] of Object.entries(patch.actions)) {
		switch (action.type) {
			case PatchActionType.DELETE:
				changes[filePath] = {
					type: PatchActionType.DELETE,
					oldContent: withFileEol(filePath, originalFiles[filePath]),
				};
				break;
			case PatchActionType.ADD:
				if (action.newFile === undefined) {
					throw new DiffError("ADD action without file content");
				}
				changes[filePath] = {
					type: PatchActionType.ADD,
					newContent: normalizeNewFileLineEndings(action.newFile),
				};
				break;
			case PatchActionType.UPDATE:
				changes[filePath] = {
					type: PatchActionType.UPDATE,
					oldContent: withFileEol(filePath, originalFiles[filePath]),
					newContent: withFileEol(
						filePath,
						applyChunks(originalFiles[filePath] ?? "", action.chunks, filePath),
					),
					movePath: action.movePath,
				};
				break;
		}
	}

	return changes;
}

function formatSkippedHunkFailure(warnings: readonly PatchWarning[]): string {
	const lines = [
		`Patch could not be applied because ${warnings.length} hunk${warnings.length === 1 ? "" : "s"} did not match the current file content.`,
	];

	for (const warning of warnings) {
		const hunkNumber =
			warning.chunkIndex === undefined
				? "unknown"
				: String(warning.chunkIndex + 1);
		lines.push(`${warning.path}: hunk ${hunkNumber}: ${warning.message}`);
		if (warning.context) {
			lines.push(`Context:\n${warning.context}`);
		}
	}

	return lines.join("\n");
}

async function applyChanges(
	changes: Record<string, PatchFileChange>,
	cwd: string,
	encoding: BufferEncoding,
	restrictToCwd: boolean,
	restrictAbsoluteToCwd: boolean,
): Promise<string[]> {
	// Reject operations that are not yet safe before applying any earlier
	// changes. Otherwise a mixed patch could update files and only then fail
	// when it reaches a secure DELETE or MOVE, leaving a partial application.
	// Workspace targets keep secure I/O even when absolute paths may leave cwd.
	for (const [filePath, change] of Object.entries(changes)) {
		const sourceAbsPath = resolveFilePath(cwd, filePath, restrictToCwd, restrictAbsoluteToCwd);
		const sourceSecure = isPathWithinCwd(cwd, sourceAbsPath);
		let destSecure = false;
		if (change.movePath) {
			const moveAbsPath = resolveFilePath(cwd, change.movePath, restrictToCwd, restrictAbsoluteToCwd);
			destSecure = isPathWithinCwd(cwd, moveAbsPath);
		}
		if (sourceSecure || destSecure) {
			if (change.type === PatchActionType.DELETE) {
				throw new DiffError("Secure DELETE is temporarily unavailable until descriptor-relative filesystem operations are implemented.");
			}
			if (change.type === PatchActionType.UPDATE && change.movePath) {
				throw new DiffError("Secure MOVE is temporarily unavailable until descriptor-relative filesystem operations are implemented.");
			}
		}
	}

	const touched: string[] = [];

	for (const [filePath, change] of Object.entries(changes)) {
		const sourceAbsPath = resolveFilePath(cwd, filePath, restrictToCwd, restrictAbsoluteToCwd);
		const sourceSecure = isPathWithinCwd(cwd, sourceAbsPath);
		switch (change.type) {
			case PatchActionType.DELETE:
				if (sourceSecure) {
					throw new DiffError("Secure DELETE is temporarily unavailable until descriptor-relative filesystem operations are implemented.");
				}
				await fs.rm(sourceAbsPath, { force: true });
				touched.push(`${filePath}: [deleted]`);
				break;
			case PatchActionType.ADD:
				if (change.newContent === undefined) {
					throw new DiffError(`Cannot create ${filePath} with no content`);
				}
				if (sourceSecure) {
					await writeFileWithPathProtection(cwd, sourceAbsPath, change.newContent, encoding);
				} else {
					await fs.mkdir(path.dirname(sourceAbsPath), { recursive: true });
					await fs.writeFile(sourceAbsPath, change.newContent, { encoding });
				}
				touched.push(filePath);
				break;
			case PatchActionType.UPDATE: {
				if (change.newContent === undefined) {
					throw new DiffError(
						`UPDATE change for ${filePath} has no new content`,
					);
				}

				if (change.movePath) {
					const moveAbsPath = resolveFilePath(
						cwd,
						change.movePath,
						restrictToCwd,
						restrictAbsoluteToCwd,
					);
					const destSecure = isPathWithinCwd(cwd, moveAbsPath);
					if (sourceSecure || destSecure) {
						throw new DiffError("Secure MOVE is temporarily unavailable until descriptor-relative filesystem operations are implemented.");
					}
					await fs.mkdir(path.dirname(moveAbsPath), { recursive: true });
					await fs.writeFile(moveAbsPath, change.newContent, { encoding });
					await fs.rm(sourceAbsPath, { force: true });
					touched.push(`${filePath} -> ${change.movePath}`);
				} else {
					if (sourceSecure) {
						await writeFileWithPathProtection(cwd, sourceAbsPath, change.newContent, encoding);
					} else {
						await fs.writeFile(sourceAbsPath, change.newContent, { encoding });
					}
					touched.push(filePath);
				}
				break;
			}
		}
	}

	return touched;
}

/**
 * Parse a patch and compute the per-file changes it would apply, without
 * writing anything to disk. Reads the current contents of the files the patch
 * references. Exposed so hosts can preview a patch (e.g. in a diff editor)
 * before the executor applies it.
 */
export async function computePatchChanges(
	patchText: string,
	cwd: string,
	options: ApplyPatchExecutorOptions = {},
): Promise<{ changes: Record<string, PatchFileChange>; fuzz: number }> {
	const { encoding = "utf-8", restrictToCwd = true, restrictAbsoluteToCwd = true } = options;
	const normalizedInput = normalizePatchInput(patchText);
	const loaded = await loadFiles(
		normalizedInput.lines,
		cwd,
		encoding,
		restrictToCwd,
		restrictAbsoluteToCwd,
	);
	const parser = new PatchParser(normalizedInput.lines, loaded.files);
	const { patch, fuzz } = parser.parse();
	if (patch.warnings && patch.warnings.length > 0) {
		throw new DiffError(formatSkippedHunkFailure(patch.warnings));
	}

	return { changes: patchToChanges(patch, loaded), fuzz };
}

/**
 * Create an apply_patch executor using Node.js fs module.
 */
export function createApplyPatchExecutor(
	options: ApplyPatchExecutorOptions = {},
): ApplyPatchExecutor {
	const { encoding = "utf-8", restrictToCwd = true, restrictAbsoluteToCwd = true } = options;

	return async (
		input: ApplyPatchInput,
		cwd: string,
		_context: AgentToolContext,
	): Promise<string> => {
		const { changes, fuzz } = await computePatchChanges(input.input, cwd, {
			encoding,
			restrictToCwd,
			restrictAbsoluteToCwd,
		});
		const touched = await applyChanges(changes, cwd, encoding, restrictToCwd, restrictAbsoluteToCwd);

		const responseLines = [
			"Successfully applied patch to the following files:",
		];
		for (const file of touched) {
			responseLines.push(file);
		}
		if (fuzz > 0) {
			responseLines.push(`Note: Patch applied with fuzz factor ${fuzz}`);
		}
		return responseLines.join("\n");
	};
}
