import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readFileBufferWithPathProtection, readFileWithPathProtection, writeFileWithPathProtection } from "./secure-file-write";

describe("writeFileWithPathProtection", () => {
	const roots: string[] = [];
	afterEach(async () => {
		await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
	});

	it("refuses a final-component symbolic link without changing its target", async () => {
		const root = await fs.mkdtemp(path.join(os.tmpdir(), "secure-write-"));
		roots.push(root);
		const target = path.join(root, "target.txt");
		const link = path.join(root, "link.txt");
		await fs.writeFile(target, "original", "utf8");
		await fs.symlink(target, link);
		await expect(writeFileWithPathProtection(root, link, "modified", "utf8")).rejects.toThrow();
		await expect(fs.readFile(target, "utf8")).resolves.toBe("original");
	});

	it("refuses a symbolic-link parent directory without writing outside it", async () => {
		const root = await fs.mkdtemp(path.join(os.tmpdir(), "secure-write-root-"));
		const outside = await fs.mkdtemp(path.join(os.tmpdir(), "secure-write-outside-"));
		roots.push(root, outside);
		const outsideFile = path.join(outside, "target.txt");
		await fs.writeFile(outsideFile, "original", "utf8");
		const linkedParent = path.join(root, "linked");
		await fs.symlink(outside, linkedParent, "dir");
		await expect(writeFileWithPathProtection(root, path.join(linkedParent, "target.txt"), "modified", "utf8")).rejects.toThrow();
		await expect(fs.readFile(outsideFile, "utf8")).resolves.toBe("original");
	});
	it("allows workspace filenames beginning with two dots", async () => {
		const root = await fs.mkdtemp(path.join(os.tmpdir(), "secure-write-dot-name-"));
		roots.push(root);
		const filePath = path.join(root, "..notes.txt");
		await expect(writeFileWithPathProtection(root, filePath, "workspace file", "utf8")).resolves.toBeUndefined();
		await expect(fs.readFile(filePath, "utf8")).resolves.toBe("workspace file");
	});

	it("refuses to overwrite a multiply-linked file", async () => {
		const root = await fs.mkdtemp(path.join(os.tmpdir(), "secure-write-hardlink-"));
		roots.push(root);
		const filePath = path.join(root, "source.txt");
		const aliasPath = path.join(root, "alias.txt");
		await fs.writeFile(filePath, "original", "utf8");
		await fs.link(filePath, aliasPath);
		await expect(writeFileWithPathProtection(root, filePath, "modified", "utf8")).rejects.toThrow();
		await expect(fs.readFile(aliasPath, "utf8")).resolves.toBe("original");
	});

	it("reads regular workspace files through a checked file descriptor", async () => {
		const root = await fs.mkdtemp(path.join(os.tmpdir(), "secure-read-"));
		roots.push(root);
		const filePath = path.join(root, "source.txt");
		await fs.writeFile(filePath, "workspace content", "utf8");
		await expect(readFileWithPathProtection(root, filePath, "utf8")).resolves.toBe("workspace content");
	});

	it("reads workspace filenames beginning with two dots", async () => {
		const root = await fs.mkdtemp(path.join(os.tmpdir(), "secure-read-dot-name-"));
		roots.push(root);
		const filePath = path.join(root, "..notes.txt");
		await fs.writeFile(filePath, "workspace content", "utf8");
		await expect(readFileWithPathProtection(root, filePath, "utf8")).resolves.toBe("workspace content");
	});

	it("enforces the size limit against the opened file descriptor", async () => {
		const root = await fs.mkdtemp(path.join(os.tmpdir(), "secure-read-size-"));
		roots.push(root);
		const filePath = path.join(root, "large.txt");
		await fs.writeFile(filePath, "123456", "utf8");
		await expect(readFileWithPathProtection(root, filePath, "utf8", 5)).rejects.toThrow(
			/File too large: 6 bytes \(max: 5 bytes\)/,
		);
	});

	it("enforces the size limit for binary reads", async () => {
		const root = await fs.mkdtemp(path.join(os.tmpdir(), "secure-read-buffer-size-"));
		roots.push(root);
		const filePath = path.join(root, "large.bin");
		await fs.writeFile(filePath, Buffer.from([1, 2, 3, 4, 5, 6]));
		await expect(readFileBufferWithPathProtection(root, filePath, 5)).rejects.toThrow(
			/File too large: 6 bytes \(max: 5 bytes\)/,
		);
	});

	it("refuses to read a final-component symbolic link", async () => {
		const root = await fs.mkdtemp(path.join(os.tmpdir(), "secure-read-root-"));
		const outside = await fs.mkdtemp(path.join(os.tmpdir(), "secure-read-outside-"));
		roots.push(root, outside);
		const target = path.join(outside, "secret.txt");
		const link = path.join(root, "link.txt");
		await fs.writeFile(target, "outside content", "utf8");
		await fs.symlink(target, link);
		await expect(readFileWithPathProtection(root, link, "utf8")).rejects.toThrow(/Refusing to read a symlink/);
	});

	it("refuses to read through a symbolic-link parent directory", async () => {
		const root = await fs.mkdtemp(path.join(os.tmpdir(), "secure-read-parent-"));
		const outside = await fs.mkdtemp(path.join(os.tmpdir(), "secure-read-outside-parent-"));
		roots.push(root, outside);
		const target = path.join(outside, "secret.txt");
		await fs.writeFile(target, "outside content", "utf8");
		const link = path.join(root, "linked");
		await fs.symlink(outside, link, "dir");
		await expect(readFileWithPathProtection(root, path.join(link, "secret.txt"), "utf8")).rejects.toThrow();
	});

});
