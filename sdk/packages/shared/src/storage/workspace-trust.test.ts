import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmdirSync,
	rmSync,
	symlinkSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveClineDir, setHomeDir } from "./paths";
import {
	isWorkspaceTrusted,
	resolveTrustedWorkspacesPath,
	trustWorkspace,
} from "./workspace-trust";

function removeLink(path: string): void {
	if (process.platform === "win32") {
		rmdirSync(path);
	} else {
		unlinkSync(path);
	}
}

describe("workspace trust", () => {
	const originalDataDir = process.env.CLINE_DATA_DIR;
	let dataDir = "";

	beforeEach(() => {
		dataDir = mkdtempSync(join(tmpdir(), "workspace-trust-"));
		process.env.CLINE_DATA_DIR = dataDir;
	});

	afterEach(() => {
		if (originalDataDir === undefined) {
			delete process.env.CLINE_DATA_DIR;
		} else {
			process.env.CLINE_DATA_DIR = originalDataDir;
		}
		rmSync(dataDir, { recursive: true, force: true });
	});

	it("trusts only the folders that were allowed", () => {
		const repo = join(tmpdir(), "repo");
		expect(isWorkspaceTrusted(repo)).toBe(false);

		trustWorkspace(repo);

		expect(isWorkspaceTrusted(repo)).toBe(true);
		expect(isWorkspaceTrusted(join(repo, "packages", "app"))).toBe(false);
		expect(isWorkspaceTrusted(`${repo}-other`)).toBe(false);
		expect(isWorkspaceTrusted(tmpdir())).toBe(false);
	});

	it("persists each folder once", () => {
		const repo = join(tmpdir(), "repo");
		trustWorkspace(repo);
		trustWorkspace(repo);

		expect(
			JSON.parse(readFileSync(resolveTrustedWorkspacesPath(), "utf8")),
		).toEqual({
			trustedWorkspaces: [join(realpathSync.native(tmpdir()), "repo")],
		});
	});

	it("never prompts for Cline's own directories", () => {
		expect(isWorkspaceTrusted(join(dataDir, "workspaces", "chat"))).toBe(true);
		expect(
			isWorkspaceTrusted(join(resolveClineDir(), "worktrees", "repo", "abc")),
		).toBe(true);
	});

	it("resolves symlinks when trusting and checking folders", () => {
		const root = mkdtempSync(join(tmpdir(), "workspace-trust-symlink-"));
		const realA = join(root, "real-a");
		const realB = join(root, "real-b");
		const link = join(root, "link");
		try {
			mkdirSync(realA);
			mkdirSync(realB);
			symlinkSync(realA, link, "junction");

			trustWorkspace(link);

			expect(isWorkspaceTrusted(link)).toBe(true);
			expect(isWorkspaceTrusted(realA)).toBe(true);
			expect(isWorkspaceTrusted(realB)).toBe(false);
			expect(
				JSON.parse(readFileSync(resolveTrustedWorkspacesPath(), "utf8")),
			).toEqual({ trustedWorkspaces: [realpathSync.native(realA)] });

			removeLink(link);
			symlinkSync(realB, link, "junction");

			expect(isWorkspaceTrusted(link)).toBe(false);
			expect(isWorkspaceTrusted(realB)).toBe(false);
			expect(isWorkspaceTrusted(realA)).toBe(true);

			trustWorkspace(realB);
			expect(isWorkspaceTrusted(link)).toBe(true);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	it("keeps approval with the resolved folder for legacy symlink entries", () => {
		const root = mkdtempSync(join(tmpdir(), "workspace-trust-legacy-"));
		const realA = join(root, "real-a");
		const realB = join(root, "real-b");
		const link = join(root, "link");
		try {
			mkdirSync(realA);
			mkdirSync(realB);
			symlinkSync(realA, link, "junction");
			const filePath = resolveTrustedWorkspacesPath();
			mkdirSync(dirname(filePath), { recursive: true });
			writeFileSync(filePath, JSON.stringify({ trustedWorkspaces: [link] }));

			expect(isWorkspaceTrusted(realA)).toBe(true);
			expect(JSON.parse(readFileSync(filePath, "utf8"))).toEqual({
				trustedWorkspaces: [realpathSync.native(realA)],
			});

			removeLink(link);
			symlinkSync(realB, link, "junction");

			expect(isWorkspaceTrusted(link)).toBe(false);
			expect(isWorkspaceTrusted(realB)).toBe(false);
			expect(isWorkspaceTrusted(realA)).toBe(true);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	it("trusts Cline's own directories through symlinked parents", () => {
		const root = mkdtempSync(join(tmpdir(), "workspace-trust-home-"));
		const realHome = join(root, "home-real");
		const linkedHome = join(root, "home-link");
		const linkedClineDir = join(root, "cline-link");
		const { HOME, USERPROFILE } = process.env;
		const previousHome = HOME?.trim() || USERPROFILE?.trim() || tmpdir();
		const previousClineDir = process.env.CLINE_DIR;
		const previousDataDir = process.env.CLINE_DATA_DIR;
		try {
			mkdirSync(join(realHome, ".cline", "data", "workspaces", "chat"), {
				recursive: true,
			});
			mkdirSync(join(realHome, ".cline", "worktrees", "repo", "abc"), {
				recursive: true,
			});
			symlinkSync(realHome, linkedHome, "junction");
			symlinkSync(join(realHome, ".cline"), linkedClineDir, "junction");
			delete process.env.CLINE_DIR;
			delete process.env.CLINE_DATA_DIR;
			setHomeDir(linkedHome);

			expect(
				isWorkspaceTrusted(
					join(linkedHome, ".cline", "data", "workspaces", "chat"),
				),
			).toBe(true);
			expect(
				isWorkspaceTrusted(
					join(realHome, ".cline", "data", "workspaces", "chat"),
				),
			).toBe(true);
			expect(
				isWorkspaceTrusted(
					join(realHome, ".cline", "worktrees", "repo", "abc"),
				),
			).toBe(true);

			process.env.CLINE_DIR = linkedClineDir;
			expect(
				isWorkspaceTrusted(
					join(realHome, ".cline", "worktrees", "repo", "abc"),
				),
			).toBe(true);
			expect(
				isWorkspaceTrusted(join(linkedClineDir, "worktrees", "repo", "abc")),
			).toBe(true);
		} finally {
			setHomeDir(previousHome);
			if (previousClineDir === undefined) {
				delete process.env.CLINE_DIR;
			} else {
				process.env.CLINE_DIR = previousClineDir;
			}
			if (previousDataDir === undefined) {
				delete process.env.CLINE_DATA_DIR;
			} else {
				process.env.CLINE_DATA_DIR = previousDataDir;
			}
			rmSync(root, { recursive: true, force: true });
		}
	});
});
