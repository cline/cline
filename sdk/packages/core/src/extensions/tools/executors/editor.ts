/**
 * Editor Executor
 *
 * Built-in implementation for filesystem editing operations.
 */

import * as fs from "node:fs/promises";
import * as path from "node:path";
import { readFileWithPathProtection, writeFileWithPathProtection } from "./secure-file-write";
import type { AgentToolContext } from "@cline/shared";
import type { EditFileInput } from "../schemas";
import type { EditorExecutor } from "../types";
import {
	detectLineEnding,
	normalizeLineEndings,
	normalizeNewFileLineEndings,
} from "./line-endings";

/**
 * Options for the editor executor
 */
export interface EditorExecutorOptions {
	/**
	 * File encoding used for read/write operations
	 * @default "utf-8"
	 */
	encoding?: BufferEncoding;

	/**
	 * Restrict relative-path file operations to paths inside cwd.
	 * Absolute paths must remain inside cwd.
	 * @default true
	 */
	restrictToCwd?: boolean;

	/** Restrict absolute paths to cwd as well as relative paths. @default true */
	restrictAbsoluteToCwd?: boolean;

	/**
	 * Maximum number of diff lines in str_replace output
	 * @default 200
	 */
	maxDiffLines?: number;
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
		throw new Error(`Path must stay within cwd: ${inputPath}`);
	}
	return resolved;
}

// Resolve aliases before selecting the in-process transaction lock. Existing files
// use their real path. For new files, resolve the nearest existing ancestor and
// append the missing path segments so nested file creation can be serialized too.
// Windows paths are case-folded because the default filesystem is case-insensitive.
async function resolveOperationLockKey(filePath: string): Promise<string> {
	let canonicalPath: string;
	try {
		canonicalPath = await fs.realpath(filePath);
	} catch (error) {
		if (
			!(error instanceof Error) ||
			!("code" in error) ||
			(error as NodeJS.ErrnoException).code !== "ENOENT"
		) {
			throw error;
		}

		const missingSegments: string[] = [path.basename(filePath)];
		let ancestor = path.dirname(filePath);
		let resolvedAncestor: string;
		while (true) {
			try {
				resolvedAncestor = await fs.realpath(ancestor);
				break;
			} catch (ancestorError) {
				if (
					!(ancestorError instanceof Error) ||
					!("code" in ancestorError) ||
					(ancestorError as NodeJS.ErrnoException).code !== "ENOENT"
				) {
					throw ancestorError;
				}
				const parent = path.dirname(ancestor);
				if (parent === ancestor) {
					throw ancestorError;
				}
				missingSegments.unshift(path.basename(ancestor));
				ancestor = parent;
			}
		}
		canonicalPath = path.join(resolvedAncestor, ...missingSegments);
	}
	return process.platform === "win32" ? canonicalPath.toLowerCase() : canonicalPath;
}

// Serialize editor transactions per resolved path within this process. This
// prevents concurrent tool calls from reading the same version and silently
// overwriting one another. This is not an inter-process lock; external writers
// still require an OS-level transaction mechanism.
const fileOperationTails = new Map<string, Promise<void>>();

async function withFileOperationLock<T>(
	filePath: string,
	operation: () => Promise<T>,
): Promise<T> {
	const previous = fileOperationTails.get(filePath) ?? Promise.resolve();
	let release!: () => void;
	const current = new Promise<void>((resolve) => {
		release = resolve;
	});
	const tail = previous.then(() => current);
	fileOperationTails.set(filePath, tail);
	await previous;
	try {
		return await operation();
	} finally {
		release();
		if (fileOperationTails.get(filePath) === tail) {
			fileOperationTails.delete(filePath);
		}
	}
}

function countOccurrences(content: string, needle: string): number {
	if (needle.length === 0) return 0;
	return content.split(needle).length - 1;
}

// Reads produced via readline strip "\r", so models emit LF-only text even
// for CRLF files; edits must be normalized to the file's own EOL (see
// ./line-endings) or they create mixed line endings and break subsequent
// exact-match replacements.

function createLineDiff(
	oldContent: string,
	newContent: string,
	maxLines: number,
): string {
	const oldLines = oldContent.split(/\r\n|\n/);
	const newLines = newContent.split(/\r\n|\n/);

	// Trim the common prefix and suffix so only the changed region is emitted;
	// a naive positional compare would mispair every line after an edit that
	// changes the line count.
	let start = 0;
	while (
		start < oldLines.length &&
		start < newLines.length &&
		oldLines[start] === newLines[start]
	) {
		start++;
	}
	let oldEnd = oldLines.length;
	let newEnd = newLines.length;
	while (
		oldEnd > start &&
		newEnd > start &&
		oldLines[oldEnd - 1] === newLines[newEnd - 1]
	) {
		oldEnd--;
		newEnd--;
	}

	// Split the line budget between removals and additions so neither side is
	// silently dropped when the other alone would exhaust maxLines.
	const removedCount = oldEnd - start;
	const addedCount = newEnd - start;
	let removedBudget = removedCount;
	let addedBudget = addedCount;
	if (removedCount + addedCount > maxLines) {
		removedBudget = Math.min(
			removedCount,
			Math.max(Math.ceil(maxLines / 2), maxLines - addedCount),
		);
		addedBudget = Math.min(addedCount, maxLines - removedBudget);
	}

	const out: string[] = ["```diff"];
	for (let i = start; i < start + removedBudget; i++) {
		out.push(`-${i + 1}: ${oldLines[i]}`);
	}
	for (let i = start; i < start + addedBudget; i++) {
		out.push(`+${i + 1}: ${newLines[i]}`);
	}

	const omittedRemoved = removedCount - removedBudget;
	const omittedAdded = addedCount - addedBudget;
	if (omittedRemoved > 0 || omittedAdded > 0) {
		out.push(
			`... diff truncated (${omittedRemoved} more removed, ${omittedAdded} more added lines) ...`,
		);
	}

	out.push("```");
	return out.join("\n");
}

async function createFile(
	filePath: string,
	fileText: string,
	encoding: BufferEncoding,
	secureWrites: boolean,
	cwd: string,
): Promise<string> {
	const content = normalizeNewFileLineEndings(fileText);
	if (secureWrites) {
		await writeFileWithPathProtection(cwd, filePath, content, encoding);
	} else {
		await fs.mkdir(path.dirname(filePath), { recursive: true });
		await fs.writeFile(filePath, content, { encoding });
	}
	return `File created successfully at: ${filePath}`;
}

async function fileExists(filePath: string): Promise<boolean> {
	try {
		await fs.access(filePath);
		return true;
	} catch {
		return false;
	}
}

async function replaceInFile(
	filePath: string,
	oldStr: string,
	newStr: string | null | undefined,
	encoding: BufferEncoding,
	maxDiffLines: number,
	secureWrites: boolean,
	cwd: string,
): Promise<string> {
	const content = secureWrites
		? await readFileWithPathProtection(cwd, filePath, encoding)
		: await fs.readFile(filePath, encoding);
	const eol = detectLineEnding(content);
	const normalizedOldStr = normalizeLineEndings(oldStr, eol);
	const normalizedNewStr = normalizeLineEndings(newStr ?? "", eol);
	const occurrences = countOccurrences(content, normalizedOldStr);

	if (occurrences === 0) {
		throw new Error(`No replacement performed: text not found in ${filePath}.`);
	}

	if (occurrences > 1) {
		throw new Error(
			`No replacement performed: multiple occurrences of text found in ${filePath}.`,
		);
	}

	// Replacer function so "$"-sequences in new_text ($&, $', $`, $$, $n)
	// are inserted literally instead of being expanded by String.replace.
	const updated = content.replace(normalizedOldStr, () => normalizedNewStr);
	if (secureWrites) await writeFileWithPathProtection(cwd, filePath, updated, encoding);
	else await fs.writeFile(filePath, updated, { encoding });

	const diff = createLineDiff(content, updated, maxDiffLines);
	return `Edited ${filePath}\n${diff}`;
}

async function insertInFile(
	filePath: string,
	insertLineOneBased: number,
	newStr: string,
	encoding: BufferEncoding,
	secureWrites: boolean,
	cwd: string,
): Promise<string> {
	const content = secureWrites
		? await readFileWithPathProtection(cwd, filePath, encoding)
		: await fs.readFile(filePath, encoding);
	const eol = detectLineEnding(content);
	const lines = content.split(/\r\n|\n/);
	const maxBoundaryLine = lines.length + 1;

	if (insertLineOneBased < 1 || insertLineOneBased > maxBoundaryLine) {
		throw new Error(
			`Invalid insert_line: ${insertLineOneBased}. insert_line must be a positive one-based boundary line in the range 1-${maxBoundaryLine}. Use ${maxBoundaryLine} to append at EOF.`,
		);
	}

	const insertLine = insertLineOneBased - 1;
	lines.splice(insertLine, 0, ...newStr.split(/\r\n|\n/));
	const updated = lines.join(eol);
	if (secureWrites) await writeFileWithPathProtection(cwd, filePath, updated, encoding);
	else await fs.writeFile(filePath, updated, { encoding });

	return `Inserted content at line ${insertLineOneBased} in ${filePath}.`;
}

/**
 * Create an editor executor using Node.js fs module
 */
export function createEditorExecutor(
	options: EditorExecutorOptions = {},
): EditorExecutor {
	const {
		encoding = "utf-8",
		restrictToCwd = true,
		restrictAbsoluteToCwd = true,
		maxDiffLines = 200,
	} = options;

	return async (
		input: EditFileInput,
		cwd: string,
		_context: AgentToolContext,
	): Promise<string> => {
		const filePath = resolveFilePath(
			cwd,
			input.path,
			restrictToCwd,
			restrictAbsoluteToCwd,
		);

		// restrictAbsoluteToCwd only controls whether absolute paths may leave cwd.
		// Workspace files keep path-protected I/O even when that opt-out is set.
		const secureWrites = isPathWithinCwd(cwd, filePath);
		const lockKey = await resolveOperationLockKey(filePath);
		return withFileOperationLock(lockKey, async () => {
			if (input.insert_line != null) {
				return insertInFile(
					filePath,
					input.insert_line, // One-based index
					input.new_text,
					encoding,
					secureWrites,
					cwd,
				);
			}

			if (!(await fileExists(filePath))) {
				return createFile(
					filePath,
					input.new_text,
					encoding,
					secureWrites,
					cwd,
				);
			}
			if (input.old_text == null) {
				// Models that fill optional params with null hit this repeatedly and
				// tend to re-send the identical call; spell out the recovery so the
				// next call differs.
				throw new Error(
					`${filePath} already exists, but \`old_text\` was ${
						input.old_text === null ? "null" : "omitted"
					}. To edit an existing file, set \`old_text\` to the exact text in the file that \`new_text\` should replace (read the file first if needed). To insert instead, provide \`insert_line\`. Do not re-send this call unchanged.`,
				);
			}

			return replaceInFile(
				filePath,
				input.old_text,
				input.new_text,
				encoding,
				maxDiffLines,
				secureWrites,
				cwd,
			);
		});
	};
}
