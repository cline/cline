import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { trustWorkspace } from "@cline/shared/storage";
import { afterEach, beforeEach, vi } from "vitest";
import type { SidecarContext } from "./types";

export function localRuntimeContext(
	sessionManager: Record<string, unknown>,
	options: { sessionIds?: string[]; workspaceRoot?: string } = {},
) {
	const workspaceRoot = options.workspaceRoot ?? "/workspace";
	return {
		runtimeBindings: new Map([
			[
				"local",
				{
					environmentId: "local",
					kind: "local" as const,
					workspaceRoot,
					sessionManager: {
						get: vi.fn(async () => undefined),
						hasSessionSubscription: () => false,
						...sessionManager,
					},
					hubClient: {
						command: vi.fn(async (command: string) =>
							command === "session.pending_prompts"
								? { ok: true, payload: { prompts: [] } }
								: { ok: true, payload: {} },
						),
					},
					unsubscribeSessionEvents: () => {},
				},
			],
		]),
		sessionEnvironmentIds: new Map(
			(options.sessionIds ?? []).map((sessionId) => [sessionId, "local"]),
		),
		activeEnvironmentId: "local",
		remoteEnvironments: null,
		localWorkspaceRoot: workspaceRoot,
	};
}

export function localSessionManager(
	ctx: SidecarContext,
): Record<string, unknown> {
	return ctx.runtimeBindings.get("local")?.sessionManager as unknown as Record<
		string,
		unknown
	>;
}

const handoffOptInDataDirs: string[] = [];

export function enableCloudHandoffGates(): void {
	const dataDir = mkdtempSync(join(tmpdir(), "cline-handoff-optin-"));
	handoffOptInDataDirs.push(dataDir);
	process.env.CLINE_DATA_DIR = dataDir;
	process.env.CLINE_CODE_CLOUD_AGENTS = "1";
}

export function cleanupCloudHandoffGates(): void {
	delete process.env.CLINE_CODE_CLOUD_AGENTS;
	delete process.env.CLINE_DATA_DIR;
	for (const dataDir of handoffOptInDataDirs.splice(0)) {
		rmSync(dataDir, { recursive: true, force: true });
	}
}

/** Gives each test in the enclosing scope its own trusted-folder list. */
export function useIsolatedTrustList(trusted: string[] = []): void {
	let dataDir = "";
	beforeEach(() => {
		dataDir = mkdtempSync(join(tmpdir(), "cline-trust-list-"));
		process.env.CLINE_DATA_DIR = dataDir;
		for (const workspacePath of trusted) trustWorkspace(workspacePath);
	});
	afterEach(() => {
		delete process.env.CLINE_DATA_DIR;
		rmSync(dataDir, { recursive: true, force: true });
	});
}
