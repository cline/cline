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

async function readFileHandleWithLimit(
	handle: fs.FileHandle,
	maxBytes?: number,
): Promise<Buffer> {
	if (maxBytes === undefined) return handle.readFile();
	if (!Number.isFinite(maxBytes) || maxBytes < 0) {
		throw new RangeError(`Invalid maximum file size: ${maxBytes}`);
	}

	const chunks: Buffer[] = [];
	let totalBytes = 0;
	while (totalBytes <= maxBytes) {
		// Read one byte beyond the limit so growth after fstat cannot bypass
		// the bound. Keep each allocation bounded instead of reading the whole
		// file into memory before checking its actual size.
		const bytesRemaining = Math.floor(maxBytes - totalBytes) + 1;
		const buffer = Buffer.allocUnsafe(Math.min(64 * 1024, bytesRemaining));
		const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
		if (bytesRead === 0) break;
		totalBytes += bytesRead;
		if (totalBytes > maxBytes) {
			throw new Error(`File too large: ${totalBytes} bytes (max: ${maxBytes} bytes).`);
		}
		chunks.push(buffer.subarray(0, bytesRead));
	}
	return Buffer.concat(chunks, totalBytes);
}

async function assertSafeParents(cwd: string, filePath: string): Promise<void> {
	const root = path.resolve(cwd);
	const target = path.resolve(filePath);
	const relative = path.relative(root, target);
	if (
		!(
			relative === "" ||
			(relative !== ".." &&
				!relative.startsWith(`..${path.sep}`) &&
				!path.isAbsolute(relative))
		)
	) {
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
		return (await readFileHandleWithLimit(handle, maxBytes)).toString(encoding);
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
		return await readFileHandleWithLimit(handle, maxBytes);
	} finally {
		await handle.close();
	}
}

async function ensureSafeParentsExist(cwd: string, filePath: string): Promise<void> {
	const root = path.resolve(cwd);
	const target = path.resolve(filePath);
	const relative = path.relative(root, target);
	if (
		!(
			relative === "" ||
			(relative !== ".." &&
				!relative.startsWith(`..${path.sep}`) &&
				!path.isAbsolute(relative))
		)
	) {
		throw new Error(`Refusing write outside workspace: ${filePath}`);
	}

	const rootStat = await fs.lstat(root);
	if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
		throw new Error(`Refusing write through symbolic-link or invalid workspace root: ${root}`);
	}

	const parentSegments = path.dirname(relative)
		.split(path.sep)
		.filter((segment) => segment.length > 0 && segment !== ".");
	let current = root;
	for (const segment of parentSegments) {
		current = path.join(current, segment);
		try {
			await fs.mkdir(current);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
		}
		const parentStat = await fs.lstat(current);
		if (!parentStat.isDirectory() || parentStat.isSymbolicLink()) {
			throw new Error(`Refusing write through non-directory or symbolic-link parent: ${current}`);
		}
	}
}

export async function writeFileWithPathProtection(
	cwd: string,
	filePath: string,
	content: string,
	encoding: BufferEncoding,
): Promise<void> {
	await ensureSafeParentsExist(cwd, filePath);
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
