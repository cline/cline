import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type {
	AgentPlugin,
	AgentTool,
	AgentToolContext,
	Message,
} from "@cline/core";

// Run on Windows with: bun test sdk/examples/plugins/background-terminal.test.ts

describe.skipIf(process.platform !== "win32")(
	"background-terminal on Windows",
	() => {
		const tools = new Map<string, AgentTool>();
		const notifications: string[] = [];
		const context: AgentToolContext = {
			agentId: "fixture",
			iteration: 0,
			sessionId: "fixture",
		};
		let cwd: string;
		const previousDataDir = process.env.CLINE_DATA_DIR;
		const previousShell = process.env.SHELL;
		const previousHost = globalThis.__clinePluginHost;

		beforeAll(async () => {
			cwd = mkdtempSync(join(tmpdir(), "cline-background-terminal-test-"));
			process.env.CLINE_DATA_DIR = join(cwd, "data");
			delete process.env.SHELL;
			globalThis.__clinePluginHost = {
				emitEvent(name, payload) {
					if (name === "steer_message") {
						notifications.push((payload as { prompt: string }).prompt);
					}
				},
			};
			const { createContributionRegistry } = await import("@cline/core");
			const { default: plugin } = await import("./background-terminal");
			const registry = createContributionRegistry<
				AgentPlugin,
				AgentTool,
				Message[]
			>({
				extensions: [plugin],
				setupContext: { session: { sessionId: context.sessionId } },
			});
			await registry.initialize();
			for (const tool of registry.getRegisteredTools())
				tools.set(tool.name, tool);
		});

		afterAll(() => {
			if (previousDataDir === undefined) delete process.env.CLINE_DATA_DIR;
			else process.env.CLINE_DATA_DIR = previousDataDir;
			if (previousShell === undefined) delete process.env.SHELL;
			else process.env.SHELL = previousShell;
			globalThis.__clinePluginHost = previousHost;
			if (cwd) rmSync(cwd, { recursive: true, force: true });
		});

		async function run(command: string, shell?: string, notifyParent = true) {
			const start = tools.get("start_background_command");
			const get = tools.get("get_background_command");
			assert.ok(start && get);
			const started = (await start.execute(
				{ command, cwd, shell, notifyParent },
				context,
			)) as { jobId: string };
			const deadline = Date.now() + 10_000;
			let result: Record<string, unknown>;
			do {
				await sleep(20);
				result = (await get.execute(
					{ jobId: started.jobId },
					context,
				)) as Record<string, unknown>;
			} while (result.status === "running" && Date.now() < deadline);
			expect(result.status).not.toBe("running");
			// A failed spawn may emit both error and close. Allow the second event to arrive.
			await sleep(200);
			return {
				...((await get.execute({ jobId: started.jobId }, context)) as Record<
					string,
					unknown
				>),
				notifications: notifications.filter((message) =>
					message.includes(started.jobId),
				).length,
			};
		}

		test("executes the default PowerShell command and captures unicode output", async () => {
			const result = await run(
				"Set-Content -LiteralPath marker.txt -Value 'marker'; Write-Output 'héllo 世界'",
			);
			expect(result).toMatchObject({
				shell: "powershell",
				status: "completed",
				exitCode: 0,
				stdoutTail: "héllo 世界",
				notifications: 1,
			});
			expect(readFileSync(join(cwd, "marker.txt"), "utf8").trim()).toBe(
				"marker",
			);
		}, 15_000);

		test("supports an explicit cmd.exe shell", async () => {
			expect(await run("echo cmd-output", "cmd.exe")).toMatchObject({
				status: "completed",
				exitCode: 0,
				stdoutTail: "cmd-output",
				notifications: 1,
			});
		}, 15_000);

		test("notifies exactly once when spawning fails", async () => {
			expect(
				await run("echo never", join(cwd, "missing-shell.exe")),
			).toMatchObject({ status: "failed", exitCode: null, notifications: 1 });
		}, 15_000);

		test("reports a nonzero PowerShell exit once", async () => {
			expect(await run("exit 7")).toMatchObject({
				status: "failed",
				exitCode: 7,
				notifications: 1,
			});
		}, 15_000);

		test("respects notifyParent false", async () => {
			expect(await run("Write-Output 'quiet'", undefined, false)).toMatchObject(
				{
					status: "completed",
					exitCode: 0,
					stdoutTail: "quiet",
					notifications: 0,
				},
			);
		}, 15_000);
	},
);
