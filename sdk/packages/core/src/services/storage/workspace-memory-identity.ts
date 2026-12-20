import { createHash } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { isWorkspaceTrusted } from "@cline/shared/storage";

export interface TrustedWorkspaceMemoryIdentity {
	/** Stable opaque identifier; it is not a substitute for checking trust. */
	workspaceId: string;
	/** Canonical filesystem root after resolving symlinks. */
	canonicalRoot: string;
}

/**
 * Resolve a workspace to a stable identity only after checking that its
 * canonical filesystem root is trusted. Call this at every host boundary
 * before using the returned workspaceId with ProjectMemoryStore.
 */
export function resolveTrustedWorkspaceMemoryIdentity(
	workspaceRoot: string,
): TrustedWorkspaceMemoryIdentity {
	if (typeof workspaceRoot !== "string" || !workspaceRoot.trim()) {
		throw new Error("workspaceRoot is required");
	}

	let canonicalRoot: string;
	try {
		canonicalRoot = realpathSync(workspaceRoot.trim());
	} catch {
		throw new Error("Workspace root must exist and be resolvable");
	}

	let stats: ReturnType<typeof statSync>;
	try {
		stats = statSync(canonicalRoot);
	} catch {
		throw new Error("Workspace root cannot be inspected");
	}
	if (!stats.isDirectory()) {
		throw new Error("Workspace root must be a directory");
	}

	// Trust is evaluated against the canonical target, never the symlink alias.
	if (!isWorkspaceTrusted(canonicalRoot)) {
		throw new Error("Workspace is not trusted for project memory access");
	}

	const identityPath =
		process.platform === "win32" ? canonicalRoot.toLowerCase() : canonicalRoot;
	const digest = createHash("sha256").update(identityPath, "utf8").digest("hex");

	return {
		workspaceId: "workspace-sha256-v1:" + digest,
		canonicalRoot,
	};
}
