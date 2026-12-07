import { describe, expect, it } from "vitest";
import {
	buildDelegatedAgentConfig,
	createDelegatedAgentConfigProvider,
} from "./delegated-agent";

describe("buildDelegatedAgentConfig", () => {
	it("inherits the parent distinctId and sessionId for telemetry grouping", () => {
		const configProvider = createDelegatedAgentConfigProvider({
			providerId: "anthropic",
			modelId: "claude-sonnet-4-5",
			distinctId: "user-123",
			sessionId: "sess-parent",
		});

		const config = buildDelegatedAgentConfig({
			kind: "subagent",
			prompt: "review the diff",
			tools: [],
			configProvider,
			parentAgentId: "agent-lead",
		});

		expect(config.distinctId).toBe("user-123");
		expect(config.sessionId).toBe("sess-parent");
		expect(config.parentAgentId).toBe("agent-lead");
	});

	it("leaves identity fields undefined when the parent has none", () => {
		const configProvider = createDelegatedAgentConfigProvider({
			providerId: "anthropic",
			modelId: "claude-sonnet-4-5",
		});

		const config = buildDelegatedAgentConfig({
			kind: "subagent",
			prompt: "review the diff",
			tools: [],
			configProvider,
		});

		expect(config.distinctId).toBeUndefined();
		expect(config.sessionId).toBeUndefined();
	});

	it.each([
		"subagent",
		"teammate",
	] as const)("marks a %s config with its agent role", (kind) => {
		const configProvider = createDelegatedAgentConfigProvider({
			providerId: "anthropic",
			modelId: "claude-sonnet-4-5",
			sessionId: "sess-parent",
		});

		const config = buildDelegatedAgentConfig({
			kind,
			prompt: "review the diff",
			tools: [],
			configProvider,
		});

		expect(config.agentRole).toBe(kind);
	});

	it("keeps a teammate's role prompt out of agentRole and leaves parentAgentId unset", () => {
		const configProvider = createDelegatedAgentConfigProvider({
			providerId: "anthropic",
			modelId: "claude-sonnet-4-5",
			sessionId: "sess-parent",
		});

		const config = buildDelegatedAgentConfig({
			kind: "teammate",
			prompt: "Investigate code boundaries",
			role: "Investigate code boundaries",
			tools: [],
			configProvider,
		});

		expect(config.agentRole).toBe("teammate");
		expect(config.role).toBe("Investigate code boundaries");
		expect(config.parentAgentId).toBeUndefined();
	});
});
