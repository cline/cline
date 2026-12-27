import { afterEach, describe, expect, it, vi } from "vitest";

describe("runAcpMode", () => {
	afterEach(() => {
		vi.doUnmock("@agentclientprotocol/sdk");
		vi.doUnmock("./acpAgent");
		vi.restoreAllMocks();
	});

	it("writes the startup diagnostic without labeling it as an error", async () => {
		const stderrWrite = vi
			.spyOn(process.stderr, "write")
			.mockImplementation(() => true);

		vi.doMock("@agentclientprotocol/sdk", () => ({
			ndJsonStream: vi.fn(() => ({})),
			AgentSideConnection: class {
				closed = Promise.resolve();
			},
		}));
		vi.doMock("./acpAgent", () => ({
			AcpAgent: class {},
		}));

		const { runAcpMode } = await import("./index");

		await runAcpMode();

		expect(stderrWrite).toHaveBeenCalledWith(
			"[acp] starting ACP mode over stdio…\n",
		);
		expect(stderrWrite).not.toHaveBeenCalledWith(
			expect.stringContaining("error:"),
		);
	});

	it("passes compaction mode to the ACP agent", async () => {
		const agentCreated = vi.fn();
		vi.doMock("@agentclientprotocol/sdk", () => ({
			ndJsonStream: vi.fn(() => ({})),
			AgentSideConnection: class {
				closed = Promise.resolve();
				constructor(factory: (connection: unknown) => unknown) {
					factory(this);
				}
			},
		}));
		vi.doMock("./acpAgent", () => ({
			AcpAgent: class {
				constructor(connection: unknown, options: unknown) {
					agentCreated(connection, options);
				}
			},
		}));
		vi.resetModules();
		const { runAcpMode } = await import("./index");
		await runAcpMode({ compactionMode: "basic" });
		expect(agentCreated).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({ compactionMode: "basic" }),
		);
	});
});
