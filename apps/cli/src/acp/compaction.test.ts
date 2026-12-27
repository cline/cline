import type { AgentSideConnection } from "@agentclientprotocol/sdk";
import { describe, expect, it, vi } from "vitest";
import type { Config } from "../utils/types";

vi.mock("../runtime/prompt", () => ({
	resolveSystemPrompt: vi.fn().mockResolvedValue("system prompt"),
}));

const { AcpAgent } = await import("./acpAgent");

type AgentWithConfig = {
	buildConfig(session: unknown): Promise<Config>;
};

describe("ACP compaction", () => {
	it.each([
		[undefined, { enabled: true }],
		["agentic", { enabled: true, strategy: "agentic" }],
		["basic", { enabled: true, strategy: "basic" }],
		["off", { enabled: false }],
	] as const)("configures %s for the core session", async (mode, expected) => {
		const agent = new AcpAgent({} as AgentSideConnection, {
			compactionMode: mode,
		});
		const config = await (agent as unknown as AgentWithConfig).buildConfig({
			cwd: process.cwd(),
			currentMode: "act",
			currentProviderId: "anthropic",
			currentModelId: "claude-sonnet",
			autoApproveTools: false,
		});
		expect(config.compaction).toEqual(expected);
	});
});
