import {
	existsSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { resolveClineDataDir, resolveClineDir } from "./paths";

/**
 * Folders the user has agreed to let Cline work in. A workspace can carry
 * rules, skills, hooks, and plugins that Cline picks up automatically, so each
 * client asks before starting in a folder that is not listed here. The list is
 * shared by the CLI, the desktop app, and the VS Code extension.
 */
export function resolveTrustedWorkspacesPath(): string {
	return join(resolveClineDataDir(), "settings", "trusted-workspaces.json");
}

// Resolve symlinks so approval stays with the folder if the link is repointed.
// Missing paths resolve their deepest existing ancestor so they still match
// through a symlinked parent.
function canonicalize(path: string): string {
	const resolved = resolve(path);
	let existing = resolved;
	const missing: string[] = [];
	while (!existsSync(existing)) {
		const parent = dirname(existing);
		if (parent === existing) {
			return resolved;
		}
		missing.unshift(basename(existing));
		existing = parent;
	}
	try {
		const canonical = realpathSync.native(existing);
		return missing.length > 0 ? join(canonical, ...missing) : canonical;
	} catch {
		return resolved;
	}
}

function normalize(path: string): string {
	const canonical = canonicalize(path);
	return process.platform === "win32" ? canonical.toLowerCase() : canonical;
}

function writeTrustedWorkspaces(entries: string[]): void {
	const filePath = resolveTrustedWorkspacesPath();
	const tempPath = `${filePath}.${process.pid}.tmp`;
	mkdirSync(dirname(filePath), { recursive: true });
	writeFileSync(
		tempPath,
		`${JSON.stringify({ trustedWorkspaces: entries }, null, 2)}\n`,
	);
	renameSync(tempPath, filePath);
}

function readTrustedWorkspaces(): string[] {
	let entries: string[];
	try {
		const parsed = JSON.parse(
			readFileSync(resolveTrustedWorkspacesPath(), "utf8"),
		);
		const raw = parsed?.trustedWorkspaces;
		entries = Array.isArray(raw)
			? raw.filter((entry): entry is string => typeof entry === "string")
			: [];
	} catch {
		return [];
	}
	const canonical = entries.map(canonicalize);
	// Rewrite legacy entries once so a repointed symlink cannot move approval.
	if (canonical.some((entry, index) => entry !== entries[index])) {
		try {
			writeTrustedWorkspaces(canonical);
		} catch {
			// Keep matching the resolved entries if the stored file cannot be rewritten.
		}
	}
	return canonical;
}

/**
 * True when the folder is on the allow list. Folders inside Cline's own
 * directories (the no-project chat workspace, task worktrees cut from an
 * already trusted repo) never need a prompt.
 */
export function isWorkspaceTrusted(workspacePath: string): boolean {
	const target = normalize(workspacePath);
	return (
		readTrustedWorkspaces().some((entry) => normalize(entry) === target) ||
		[resolveClineDir(), resolveClineDataDir()]
			.map(normalize)
			.some((root) => target === root || target.startsWith(root + sep))
	);
}

export function trustWorkspace(workspacePath: string): void {
	if (isWorkspaceTrusted(workspacePath)) {
		return;
	}
	writeTrustedWorkspaces([
		...readTrustedWorkspaces(),
		canonicalize(workspacePath),
	]);
}
