import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { writeFileWithPathProtection } from "./secure-file-write";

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
});
