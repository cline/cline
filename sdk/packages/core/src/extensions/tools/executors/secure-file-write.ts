/**
 * Hardened workspace file I/O.
 *
 * Existing files are opened without following a final-component symlink, then
 * their device/inode identity is checked before truncation. Writes happen through
 * the opened descriptor, preventing later final-path substitutions from
 * redirecting the write. Workspace parent components are checked for symlinks.
 */
import * as fs from "node:fs/promises";
import { constants } from "node:fs";
import * as path from "node:path";

async function assertSafeParents(cwd: string, filePath: string): Promise<void> {
	const root = path.resolve(cwd);
	const target = path.resolve(filePath);
	const relative = path.relative(root, target);
	if (relative.startsWith("..") || path.isAbsolute(relative)) {
		throw new Error(`Refusing write outside workspace: ${filePath}`);
	}
	let current = path.dirname(target);
	while (current !== root) {
		const stat = await fs.lstat(current);
		if (!stat.isDirectory() || stat.isSymbolicLink()) {
			throw new Error(`Refusing write through non-directory or symbolic-link parent: ${current}`);
		}
		const parent = path.dirname(current);
		if (parent === current) throw new Error(`Workspace root is not an ancestor of target: ${filePath}`);
		current = parent;
	}
	const rootStat = await fs.lstat(root);
	if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
		throw new Error(`Refusing write through symbolic-link or invalid workspace root: ${root}`);
	}
}

export async function readFileWithPathProtection(
	cwd: string,
	filePath: string,
	encoding: BufferEncoding,
	maxBytes?: number,
): Promise<string> {
	await assertSafeParents(cwd, filePath);
	const before = await fs.lstat(filePath);
	if (before.isSymbolicLink() || !before.isFile() || before.nlink > 1) {
		throw new Error(`Refusing to read a symlink, non-regular file, or multiply-linked file: ${filePath}`);
	}
	const noFollow = constants.O_NOFOLLOW ?? 0;
	const handle = await fs.open(filePath, constants.O_RDONLY | noFollow);
	try {
		const opened = await handle.stat();
		const current = await fs.lstat(filePath);
		if (maxBytes !== undefined && opened.size > maxBytes) {
			throw new Error(`File too large: ${opened.size} bytes (max: ${maxBytes} bytes).`);
		}
		if (
			!opened.isFile() ||
			opened.dev !== before.dev ||
			opened.ino !== before.ino ||
			current.isSymbolicLink() ||
			current.dev !== before.dev ||
			current.ino !== before.ino ||
			current.nlink > 1
		) {
			throw new Error(`File identity changed during secure read: ${filePath}`);
		}
		return await handle.readFile({ encoding });
	} finally {
		await handle.close();
	}
}


export async function readFileBufferWithPathProtection(
	cwd: string,
	filePath: string,
	maxBytes?: number,
): Promise<Buffer> {
	await assertSafeParents(cwd, filePath);
	const before = await fs.lstat(filePath);
	if (before.isSymbolicLink() || !before.isFile() || before.nlink > 1) {
		throw new Error(`Refusing to read a symlink, non-regular file, or multiply-linked file: ${filePath}`);
	}
	const noFollow = constants.O_NOFOLLOW ?? 0;
	const handle = await fs.open(filePath, constants.O_RDONLY | noFollow);
	try {
		const opened = await handle.stat();
		const current = await fs.lstat(filePath);
		if (maxBytes !== undefined && opened.size > maxBytes) {
			throw new Error(`File too large: ${opened.size} bytes (max: ${maxBytes} bytes).`);
		}
		if (
			!opened.isFile() ||
			opened.dev !== before.dev ||
			opened.ino !== before.ino ||
			current.isSymbolicLink() ||
			current.dev !== before.dev ||
			current.ino !== before.ino ||
			current.nlink > 1
		) {
			throw new Error(`File identity changed during secure read: ${filePath}`);
		}
		return await handle.readFile();
	} finally {
		await handle.close();
	}
}

export async function writeFileWithPathProtection(
	cwd: string,
	filePath: string,
	content: string,
	encoding: BufferEncoding,
): Promise<void> {
	await assertSafeParents(cwd, filePath);
	const noFollow = constants.O_NOFOLLOW ?? 0;
	let before: Awaited<ReturnType<typeof fs.lstat>>;
	try {
		before = await fs.lstat(filePath);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		const created = await fs.open(
			filePath,
			constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | noFollow,
			0o666,
		);
		try {
			await created.writeFile(content, { encoding });
		} finally {
			await created.close();
		}
		return;
	}
	if (before.isSymbolicLink() || !before.isFile() || before.nlink > 1) {
		throw new Error(`Refusing to overwrite a symlink, non-regular file, or multiply-linked file: ${filePath}`);
	}
	const handle = await fs.open(filePath, constants.O_WRONLY | noFollow);
	try {
		const opened = await handle.stat();
		const current = await fs.lstat(filePath);
		if (
			!opened.isFile() ||
			opened.dev !== before.dev ||
			opened.ino !== before.ino ||
			opened.nlink > 1 ||
			current.isSymbolicLink() ||
			current.dev !== before.dev ||
			current.ino !== before.ino ||
			current.nlink > 1
		) {
			throw new Error(`File identity changed or became multiply-linked during secure write: ${filePath}`);
		}
		await handle.truncate(0);
		await handle.writeFile(content, { encoding });
	} finally {
		await handle.close();
	}
}
