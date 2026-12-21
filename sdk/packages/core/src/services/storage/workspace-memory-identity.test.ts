import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { trustWorkspace } from "@cline/shared/storage";
import { resolveTrustedWorkspaceMemoryIdentity } from "./workspace-memory-identity";

const originalDataDir = process.env.CLINE_DATA_DIR;
const tempRoots: string[] = [];

function makeTempRoot(): string {
	const root = mkdtempSync(join(tmpdir(), "bf2b-memory-identity-"));
	tempRoots.push(root);
	return root;
}

afterEach(() => {
	if (originalDataDir === undefined) delete process.env.CLINE_DATA_DIR;
	else process.env.CLINE_DATA_DIR = originalDataDir;
	for (const root of tempRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("resolveTrustedWorkspaceMemoryIdentity", () => {
	it("rejects an untrusted workspace", () => {
		const root = makeTempRoot();
		process.env.CLINE_DATA_DIR = join(root, "cline-data");
		const workspace = join(root, "project");
		mkdirSync(workspace);
		expect(() => resolveTrustedWorkspaceMemoryIdentity(workspace)).toThrow(/not trusted/);
	});

	it("requires an existing directory", () => {
		const root = makeTempRoot();
		process.env.CLINE_DATA_DIR = join(root, "cline-data");
		expect(() => resolveTrustedWorkspaceMemoryIdentity(join(root, "missing"))).toThrow(/must exist/);
		const file = join(root, "file.txt");
		writeFileSync(file, "not a directory");
		expect(() => resolveTrustedWorkspaceMemoryIdentity(file)).toThrow(/must be a directory/);
	});

	it("derives the same identity from a trusted canonical path and its symlink alias", () => {
		const root = makeTempRoot();
		process.env.CLINE_DATA_DIR = join(root, "cline-data");
		const workspace = join(root, "project");
		mkdirSync(workspace);
		trustWorkspace(workspace);

		const direct = resolveTrustedWorkspaceMemoryIdentity(workspace);
		const normalized = resolveTrustedWorkspaceMemoryIdentity(join(workspace, ".", "sub", ".."));
		expect(normalized.workspaceId).toBe(direct.workspaceId);
		expect(normalized.canonicalRoot).toBe(direct.canonicalRoot);
		expect(direct.workspaceId).toMatch(/^workspace-sha256-v1:[a-f0-9]{64}$/);
		expect(direct.workspaceId).not.toContain(direct.canonicalRoot);

		const alias = join(root, "project-alias");
		symlinkSync(workspace, alias, "dir");
		const throughAlias = resolveTrustedWorkspaceMemoryIdentity(alias);
		expect(throughAlias.workspaceId).toBe(direct.workspaceId);
		expect(throughAlias.canonicalRoot).toBe(direct.canonicalRoot);
	});

	it("does not treat a trusted symlink alias as trust for an untrusted target", () => {
		const root = makeTempRoot();
		process.env.CLINE_DATA_DIR = join(root, "cline-data");
		const target = join(root, "untrusted-target");
		mkdirSync(target);
		const alias = join(root, "trusted-alias");
		symlinkSync(target, alias, "dir");
		trustWorkspace(alias);
		expect(() => resolveTrustedWorkspaceMemoryIdentity(alias)).toThrow(/not trusted/);
	});
});
