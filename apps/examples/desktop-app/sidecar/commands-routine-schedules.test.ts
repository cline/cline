import { beforeEach, describe, expect, it, vi } from "vitest";
import { ClineProviderRemovedError } from "../webview/lib/cline-provider-stage";
import type { SidecarContext } from "./types";

const hubCommand = vi.hoisted(() => vi.fn());
const refreshFlags = vi.hoisted(() => vi.fn());

vi.mock("./context", async () => ({
	...(await vi.importActual<typeof import("./context")>("./context")),
	ensureSharedHubClient: vi.fn(async () => ({ command: hubCommand })),
}));
vi.mock("./feature-flags", async () => ({
	...(await vi.importActual<typeof import("./feature-flags")>(
		"./feature-flags",
	)),
	refreshDesktopFeatureFlags: refreshFlags,
}));

const ctx = { wsClients: new Set() } as unknown as SidecarContext;
const scheduleArgs = {
	name: "Nightly",
	cron_pattern: "0 0 * * *",
	prompt: "run",
	workspace_root: "/workspace",
};

async function run(command: string, args: Record<string, unknown>) {
	const { handleCommand } = await import("./commands");
	return handleCommand(ctx, command, args);
}

beforeEach(() => {
	hubCommand.mockReset().mockImplementation(async (name: string) => ({
		ok: true,
		payload:
			name === "schedule.get"
				? { schedule: { modelSelection: { providerId: "cline-pass" } } }
				: { schedule: { scheduleId: "s1" } },
	}));
	refreshFlags.mockResolvedValue({
		flags: {},
		clineProviderStage: { stage: "removed" },
	});
});

describe("routine schedules in the removed stage", () => {
	it.each([
		["create_routine_schedule", { ...scheduleArgs }, "schedule.create"],
		[
			"create_routine_schedule",
			{ ...scheduleArgs, provider: "cline-pass" },
			"schedule.create",
		],
		[
			"update_routine_schedule",
			{ ...scheduleArgs, schedule_id: "s1", provider: "cline" },
			"schedule.update",
		],
		["resume_routine_schedule", { schedule_id: "s1" }, "schedule.enable"],
		["trigger_routine_schedule", { schedule_id: "s1" }, "schedule.trigger"],
	])("rejects %s for a Cline provider", async (command, args, hubName) => {
		await expect(run(command, args)).rejects.toBeInstanceOf(
			ClineProviderRemovedError,
		);
		expect(hubCommand.mock.calls.map(([name]) => name)).not.toContain(hubName);
	});

	it("allows switching a schedule to another provider", async () => {
		await run("update_routine_schedule", {
			...scheduleArgs,
			schedule_id: "s1",
			provider: "anthropic",
			model: "claude",
		});
		expect(hubCommand).toHaveBeenCalledWith(
			"schedule.update",
			expect.objectContaining({
				modelSelection: { providerId: "anthropic", modelId: "claude" },
			}),
		);
	});

	it.each([
		["pause_routine_schedule", "schedule.disable"],
		["delete_routine_schedule", "schedule.delete"],
	])("keeps %s available", async (command, hubName) => {
		await run(command, { schedule_id: "s1" });
		expect(hubCommand).toHaveBeenCalledWith(hubName, expect.anything());
	});

	it("still triggers schedules in the warning stage", async () => {
		refreshFlags.mockResolvedValue({
			flags: {},
			clineProviderStage: { stage: "warning" },
		});
		await run("trigger_routine_schedule", { schedule_id: "s1" });
		expect(hubCommand).toHaveBeenCalledWith(
			"schedule.trigger",
			expect.objectContaining({ scheduleId: "s1", wait: false }),
		);
	});
});
