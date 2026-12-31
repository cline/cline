import type { AgentConfig, AgentEvent, AgentResult } from "@cline/shared";
import { describe, expect, it, vi } from "vitest";
import {
	AgentTeamsRuntime,
	type TeamEvent,
	TeamMessageType,
} from "./multi-agent";

const { createSessionRuntimeMock } = vi.hoisted(() => {
	// The mock must work with `new SessionRuntime(...)` which the
	// production code uses. Arrow functions cannot be called with `new`,
	// so we declare the default impl as a regular function expression.
	// biome-ignore lint/complexity/useArrowFunction: `new SessionRuntime(...)` requires a non-arrow callable.
	const createSessionRuntimeMock = vi.fn(function (_config?: unknown) {
		return {
			abort: vi.fn(),
			run: vi.fn(),
			continue: vi.fn(),
			canStartRun: vi.fn(() => true),
			getAgentId: vi.fn(() => "teammate-1"),
			getConversationId: vi.fn(() => "conv-1"),
			getMessages: vi.fn(() => []),
			subscribeEvents: vi.fn(() => () => {}),
		};
	});

	return { createSessionRuntimeMock };
});

type SessionRuntimeCtorConfig = AgentConfig & {
	consumePendingUserMessage?: () => string | undefined;
	onEvent?: (event: AgentEvent) => void;
};

vi.mock("../../../runtime/orchestration/session-runtime-orchestrator", () => {
	return {
		SessionRuntime: createSessionRuntimeMock,
	};
});

type TestSessionRuntimeMock = ReturnType<typeof createSessionRuntimeMock>;

function mockNextSessionRuntime(
	overrides: Partial<TestSessionRuntimeMock> = {},
): void {
	// biome-ignore lint/complexity/useArrowFunction: `new SessionRuntime(...)` requires a non-arrow callable.
	createSessionRuntimeMock.mockImplementationOnce(function () {
		return {
			abort: vi.fn(),
			run: vi.fn(),
			continue: vi.fn(),
			canStartRun: vi.fn(() => true),
			getAgentId: vi.fn(() => "teammate-1"),
			getConversationId: vi.fn(() => "conv-1"),
			getMessages: vi.fn(() => []),
			subscribeEvents: vi.fn(() => () => {}),
			...overrides,
		};
	});
}

function spawnTestTeammate(runtime: AgentTeamsRuntime, agentId: string): void {
	runtime.spawnTeammate({
		agentId,
		config: {
			providerId: "anthropic",
			modelId: "claude-sonnet-4-5-20250929",
			systemPrompt: `Helper teammate ${agentId}`,
			tools: [],
		},
	});
}

function createAbortedResult(): AgentResult {
	return {
		text: "cancelled",
		iterations: 1,
		finishReason: "aborted",
		durationMs: 1,
		usage: {
			inputTokens: 1,
			outputTokens: 0,
			cacheReadTokens: 0,
			cacheWriteTokens: 0,
			totalCost: 0,
		},
		messages: [],
		toolCalls: [],
		model: { id: "mock-model", provider: "mock-provider" },
		startedAt: new Date("2026-01-01T00:00:00.000Z"),
		endedAt: new Date("2026-01-01T00:00:00.001Z"),
	};
}

describe("AgentTeamsRuntime teammate lifecycle events", () => {
	it("spawns teammates with a 10 minute API timeout", () => {
		// biome-ignore lint/complexity/useArrowFunction: `new SessionRuntime(...)` requires a non-arrow callable.
		createSessionRuntimeMock.mockImplementationOnce(function () {
			return {
				abort: vi.fn(),
				run: vi.fn(),
				continue: vi.fn(),
				canStartRun: vi.fn(() => true),
				getAgentId: vi.fn(() => "teammate-1"),
				getConversationId: vi.fn(() => "conv-1"),
				getMessages: vi.fn(() => []),
				subscribeEvents: vi.fn(() => () => {}),
			};
		});
		const runtime = new AgentTeamsRuntime({
			teamName: "test-team",
		});

		runtime.spawnTeammate({
			agentId: "python-poet",
			config: {
				providerId: "anthropic",
				modelId: "claude-sonnet-4-5-20250929",
				systemPrompt: "Write concise Python-focused haiku",
				tools: [],
			},
		});

		expect(createSessionRuntimeMock).toHaveBeenCalledWith(
			expect.objectContaining({
				apiTimeoutMs: 10 * 60 * 1000,
			}),
		);
	});

	it("does not emit task_start when teammate is already busy", async () => {
		const events: TeamEvent[] = [];
		// biome-ignore lint/complexity/useArrowFunction: `new SessionRuntime(...)` requires a non-arrow callable.
		createSessionRuntimeMock.mockImplementationOnce(function () {
			return {
				abort: vi.fn(),
				run: vi.fn(),
				continue: vi.fn(),
				canStartRun: vi.fn(() => false),
				getAgentId: vi.fn(() => "teammate-1"),
				getConversationId: vi.fn(() => "conv-1"),
				getMessages: vi.fn(() => []),
				subscribeEvents: vi.fn(() => () => {}),
			};
		});
		const runtime = new AgentTeamsRuntime({
			teamName: "test-team",
			onTeamEvent: (event) => events.push(event),
		});

		runtime.spawnTeammate({
			agentId: "python-poet",
			config: {
				providerId: "anthropic",
				modelId: "claude-sonnet-4-5-20250929",
				systemPrompt: "Write concise Python-focused haiku",
				maxIterations: 7,
				tools: [],
			},
		});

		await expect(
			runtime.routeToTeammate("python-poet", "write something"),
		).rejects.toThrow(
			"Cannot start a new run while another run is already in progress",
		);
		expect(
			events.some((event) => event.type === TeamMessageType.TaskStart),
		).toBe(false);
	});

	it("emits teammate_spawned with lifecycle payload", () => {
		const events: TeamEvent[] = [];
		// biome-ignore lint/complexity/useArrowFunction: `new SessionRuntime(...)` requires a non-arrow callable.
		createSessionRuntimeMock.mockImplementationOnce(function () {
			return {
				abort: vi.fn(),
				run: vi.fn(),
				continue: vi.fn(),
				canStartRun: vi.fn(() => true),
				getAgentId: vi.fn(() => "teammate-1"),
				getConversationId: vi.fn(() => "conv-1"),
				getMessages: vi.fn(() => []),
				subscribeEvents: vi.fn(() => () => {}),
			};
		});
		const runtime = new AgentTeamsRuntime({
			teamName: "test-team",
			onTeamEvent: (event) => events.push(event),
		});

		runtime.spawnTeammate({
			agentId: "python-poet",
			config: {
				providerId: "anthropic",
				modelId: "claude-sonnet-4-5-20250929",
				systemPrompt: "Write concise Python-focused haiku",
				maxIterations: 7,
				tools: [],
			},
		});

		expect(events).toContainEqual({
			type: TeamMessageType.TeammateSpawned,
			agentId: "python-poet",
			role: undefined,
			teammate: {
				rolePrompt: "Write concise Python-focused haiku",
				modelId: "claude-sonnet-4-5-20250929",
				maxIterations: 7,
				runtimeAgentId: "teammate-1",
				conversationId: "conv-1",
				parentAgentId: null,
			},
		});
	});

	it("swallows abort-like shutdown errors from teammates", () => {
		const events: TeamEvent[] = [];
		// biome-ignore lint/complexity/useArrowFunction: `new SessionRuntime(...)` requires a non-arrow callable.
		createSessionRuntimeMock.mockImplementationOnce(function () {
			return {
				abort: vi.fn(() => {
					throw new DOMException("This operation was aborted", "AbortError");
				}),
				run: vi.fn(),
				continue: vi.fn(),
				canStartRun: vi.fn(() => true),
				getAgentId: vi.fn(() => "teammate-1"),
				getConversationId: vi.fn(() => "conv-1"),
				getMessages: vi.fn(() => []),
				subscribeEvents: vi.fn(() => () => {}),
			};
		});
		const runtime = new AgentTeamsRuntime({
			teamName: "test-team",
			onTeamEvent: (event) => events.push(event),
		});

		runtime.spawnTeammate({
			agentId: "python-poet",
			config: {
				providerId: "anthropic",
				modelId: "claude-sonnet-4-5-20250929",
				systemPrompt: "Write concise Python-focused haiku",
				tools: [],
			},
		});

		expect(() =>
			runtime.shutdownTeammate("python-poet", "manual_restart"),
		).not.toThrow();
		expect(runtime.getSnapshot().members).toContainEqual(
			expect.objectContaining({
				agentId: "python-poet",
				status: "stopped",
			}),
		);
		expect(events).toContainEqual({
			type: TeamMessageType.TeammateShutdown,
			agentId: "python-poet",
			reason: "manual_restart",
		});
	});

	it("marks an active queued run as cancelled when teammate shutdown aborts it", async () => {
		const events: TeamEvent[] = [];
		let rejectRun: ((error: Error) => void) | undefined;
		// biome-ignore lint/complexity/useArrowFunction: `new SessionRuntime(...)` requires a non-arrow callable.
		createSessionRuntimeMock.mockImplementationOnce(function () {
			return {
				abort: vi.fn(() => {
					rejectRun?.(
						new DOMException("This operation was aborted", "AbortError"),
					);
				}),
				run: vi.fn(
					() =>
						new Promise((_, reject) => {
							rejectRun = reject;
						}),
				),
				continue: vi.fn(),
				canStartRun: vi.fn(() => true),
				getAgentId: vi.fn(() => "teammate-1"),
				getConversationId: vi.fn(() => "conv-1"),
				getMessages: vi.fn(() => []),
				subscribeEvents: vi.fn(() => () => {}),
			};
		});
		const runtime = new AgentTeamsRuntime({
			teamName: "test-team",
			onTeamEvent: (event) => events.push(event),
		});

		runtime.spawnTeammate({
			agentId: "python-poet",
			config: {
				providerId: "anthropic",
				modelId: "claude-sonnet-4-5-20250929",
				systemPrompt: "Write concise Python-focused haiku",
				tools: [],
			},
		});

		const run = runtime.startTeammateRun("python-poet", "write something");
		runtime.shutdownTeammate("python-poet", "manual_restart");

		const settledRun = await runtime.awaitRun(run.id, 1);
		expect(settledRun.status).toBe("cancelled");
		expect(events).toContainEqual({
			type: TeamMessageType.RunCancelled,
			run: expect.objectContaining({
				id: run.id,
				agentId: "python-poet",
				status: "cancelled",
			}),
			reason: "This operation was aborted",
		});
	});

	it("cancels an active synchronous teammate run without shutting down the teammate", async () => {
		const events: TeamEvent[] = [];
		let resolveRun: ((result: AgentResult) => void) | undefined;
		const abort = vi.fn(() => {
			resolveRun?.(createAbortedResult());
		});
		mockNextSessionRuntime({
			abort,
			run: vi.fn(
				() =>
					new Promise((resolve) => {
						resolveRun = resolve;
					}),
			),
		});
		const runtime = new AgentTeamsRuntime({
			teamName: "test-team",
			onTeamEvent: (event) => events.push(event),
		});
		spawnTestTeammate(runtime, "python-poet");

		const routePromise = runtime.routeToTeammate(
			"python-poet",
			"write something",
		);
		await vi.waitFor(() => {
			expect(
				events.filter((event) => event.type === TeamMessageType.TaskStart),
			).toHaveLength(1);
		});

		runtime.cancelOutstandingWork("parent_session_abort");

		await expect(routePromise).resolves.toEqual(
			expect.objectContaining({ finishReason: "aborted" }),
		);
		expect(abort).toHaveBeenCalledTimes(1);
		expect(runtime.isTeammateActive("python-poet")).toBe(true);
		expect(runtime.getSnapshot().members).toContainEqual(
			expect.objectContaining({ agentId: "python-poet", status: "idle" }),
		);
		expect(
			events.filter((event) => event.type === TeamMessageType.TeammateShutdown),
		).toHaveLength(0);
		expect(
			events.filter((event) => event.type === TeamMessageType.TaskEnd),
		).toEqual([
			expect.objectContaining({
				agentId: "python-poet",
				status: "cancelled",
			}),
		]);
		expect(
			events.filter(
				(event) =>
					event.type === TeamMessageType.TeamMissionLog &&
					event.entry.summary.includes("Completed a delegated run"),
			),
		).toHaveLength(0);
	});

	it("cancels running and queued async runs exactly once", async () => {
		const events: TeamEvent[] = [];
		let resolveRun: ((result: AgentResult) => void) | undefined;
		const abort = vi.fn(() => {
			resolveRun?.(createAbortedResult());
		});
		mockNextSessionRuntime({
			abort,
			run: vi.fn(
				() =>
					new Promise((resolve) => {
						resolveRun = resolve;
					}),
			),
		});
		const runtime = new AgentTeamsRuntime({
			teamName: "test-team",
			maxConcurrentRuns: 1,
			onTeamEvent: (event) => events.push(event),
		});
		spawnTestTeammate(runtime, "python-poet");

		const running = runtime.startTeammateRun("python-poet", "first task");
		const queued = runtime.startTeammateRun("python-poet", "second task");
		await vi.waitFor(() => {
			expect(runtime.getRun(running.id)?.status).toBe("running");
			expect(runtime.getRun(queued.id)?.status).toBe("queued");
		});

		runtime.cancelOutstandingWork("parent_session_abort");
		runtime.cancelOutstandingWork("parent_session_abort");

		await expect(runtime.awaitAllRuns(1)).resolves.toEqual([
			expect.objectContaining({ id: running.id, status: "cancelled" }),
			expect.objectContaining({ id: queued.id, status: "cancelled" }),
		]);
		await vi.waitFor(() => {
			expect(runtime.getSnapshot().members).toContainEqual(
				expect.objectContaining({ agentId: "python-poet", status: "idle" }),
			);
		});
		expect(abort).toHaveBeenCalledTimes(1);
		for (const run of [running, queued]) {
			expect(
				events.filter(
					(event) =>
						event.type === TeamMessageType.RunCancelled &&
						event.run.id === run.id,
				),
			).toHaveLength(1);
		}
		expect(
			events.filter((event) => event.type === TeamMessageType.RunCompleted),
		).toHaveLength(0);
		expect(
			events.filter((event) => event.type === TeamMessageType.RunFailed),
		).toHaveLength(0);
		expect(events).not.toContainEqual(
			expect.objectContaining({
				type: TeamMessageType.TeamMissionLog,
				entry: expect.objectContaining({
					summary: expect.stringContaining("Completed a delegated run"),
				}),
			}),
		);
	});

	it("aborts the teammate agent and holds the concurrency slot until a cancelled running run settles", async () => {
		const events: TeamEvent[] = [];
		let resolveAliceRun: ((result: AgentResult) => void) | undefined;
		const aliceAbort = vi.fn();
		const createCompletedResult = (text: string): AgentResult => ({
			text,
			iterations: 1,
			finishReason: "completed",
			durationMs: 5,
			usage: {
				inputTokens: 5,
				outputTokens: 5,
				cacheReadTokens: 0,
				cacheWriteTokens: 0,
				totalCost: 0,
			},
			messages: [],
			toolCalls: [],
			model: { id: "mock-model", provider: "mock-provider" },
			startedAt: new Date("2026-01-01T00:00:00.000Z"),
			endedAt: new Date("2026-01-01T00:00:00.005Z"),
		});
		const bobRunMock = vi.fn(async () => createCompletedResult("bob done"));
		const charlieRunMock = vi.fn(async () =>
			createCompletedResult("charlie done"),
		);

		mockNextSessionRuntime({
			abort: aliceAbort,
			run: vi.fn(
				() =>
					new Promise<AgentResult>((resolve) => {
						resolveAliceRun = resolve;
					}),
			),
		});
		mockNextSessionRuntime({
			run: bobRunMock,
		});
		mockNextSessionRuntime({
			run: charlieRunMock,
		});

		const runtime = new AgentTeamsRuntime({
			teamName: "test-team",
			maxConcurrentRuns: 1,
			onTeamEvent: (event) => events.push(event),
		});
		spawnTestTeammate(runtime, "alice");
		spawnTestTeammate(runtime, "bob");
		spawnTestTeammate(runtime, "charlie");

		const aliceRun = runtime.startTeammateRun("alice", "long task");
		const bobRun = runtime.startTeammateRun("bob", "queued task");
		await vi.waitFor(() => {
			expect(runtime.getRun(aliceRun.id)?.status).toBe("running");
			expect(runtime.getRun(bobRun.id)?.status).toBe("queued");
		});

		const cancelled = runtime.cancelRun(aliceRun.id, "no longer needed");
		expect(cancelled).toEqual(
			expect.objectContaining({
				id: aliceRun.id,
				status: "cancelled",
				error: "no longer needed",
			}),
		);
		expect(aliceAbort).toHaveBeenCalledTimes(1);
		expect(aliceAbort).toHaveBeenCalledWith(
			expect.objectContaining({ message: "no longer needed" }),
		);

		// Duplicate cancelRun must not double-abort or overwrite reason
		const duplicateCancel = runtime.cancelRun(aliceRun.id, "second reason");
		expect(duplicateCancel.error).toBe("no longer needed");
		expect(aliceAbort).toHaveBeenCalledTimes(1);

		// While alice's run promise is still settling, its concurrency slot stays occupied:
		// neither already-queued bob nor newly-submitted charlie may start yet.
		const charlieRun = runtime.startTeammateRun("charlie", "newly queued task");
		expect(runtime.getSnapshot().activeRuns).toBe(1);
		expect(runtime.getRun(bobRun.id)?.status).toBe("queued");
		expect(runtime.getRun(charlieRun.id)?.status).toBe("queued");
		expect(bobRunMock).not.toHaveBeenCalled();
		expect(charlieRunMock).not.toHaveBeenCalled();

		// Once alice's in-flight promise settles, the slot frees and queued runs proceed.
		resolveAliceRun?.(createAbortedResult());

		await expect(runtime.awaitRun(bobRun.id, 1)).resolves.toEqual(
			expect.objectContaining({ id: bobRun.id, status: "completed" }),
		);
		await expect(runtime.awaitRun(charlieRun.id, 1)).resolves.toEqual(
			expect.objectContaining({ id: charlieRun.id, status: "completed" }),
		);
		expect(bobRunMock).toHaveBeenCalledTimes(1);
		expect(charlieRunMock).toHaveBeenCalledTimes(1);
		expect(runtime.getSnapshot().activeRuns).toBe(0);
		expect(runtime.isTeammateActive("alice")).toBe(true);
		expect(runtime.getSnapshot().members).toContainEqual(
			expect.objectContaining({ agentId: "alice", status: "idle" }),
		);
		expect(
			events.filter(
				(event) =>
					event.type === TeamMessageType.RunCancelled &&
					event.run.id === aliceRun.id,
			),
		).toHaveLength(1);
		expect(
			events.filter(
				(event) =>
					(event.type === TeamMessageType.RunCompleted ||
						event.type === TeamMessageType.RunFailed) &&
					event.run.id === aliceRun.id,
			),
		).toHaveLength(0);
		expect(
			events.filter(
				(event) =>
					event.type === TeamMessageType.TaskEnd && event.agentId === "alice",
			),
		).toEqual([
			expect.objectContaining({
				agentId: "alice",
				status: "cancelled",
			}),
		]);
	});

	it("does not abort an active teammate when cancelling queued or completed runs", async () => {
		const events: TeamEvent[] = [];
		let resolveRunning: ((result: AgentResult) => void) | undefined;
		const aliceAbort = vi.fn();
		const completedResult: AgentResult = {
			text: "done",
			iterations: 1,
			finishReason: "completed",
			durationMs: 2,
			usage: {
				inputTokens: 1,
				outputTokens: 1,
				cacheReadTokens: 0,
				cacheWriteTokens: 0,
				totalCost: 0,
			},
			messages: [],
			toolCalls: [],
			model: { id: "mock-model", provider: "mock-provider" },
			startedAt: new Date("2026-01-01T00:00:00.000Z"),
			endedAt: new Date("2026-01-01T00:00:00.002Z"),
		};
		let callCount = 0;
		mockNextSessionRuntime({
			abort: aliceAbort,
			run: vi.fn(() => {
				callCount++;
				if (callCount === 1) {
					return Promise.resolve(completedResult);
				}
				return new Promise<AgentResult>((resolve) => {
					resolveRunning = resolve;
				});
			}),
		});

		const runtime = new AgentTeamsRuntime({
			teamName: "test-team",
			maxConcurrentRuns: 1,
			onTeamEvent: (event) => events.push(event),
		});
		spawnTestTeammate(runtime, "alice");

		const first = runtime.startTeammateRun("alice", "quick task");
		await expect(runtime.awaitRun(first.id, 1)).resolves.toEqual(
			expect.objectContaining({ id: first.id, status: "completed" }),
		);

		const afterCompletedCancel = runtime.cancelRun(first.id, "too late");
		expect(afterCompletedCancel.status).toBe("completed");
		expect(afterCompletedCancel.error).toBeUndefined();
		expect(aliceAbort).not.toHaveBeenCalled();

		const running = runtime.startTeammateRun("alice", "active task");
		const queued = runtime.startTeammateRun("alice", "queued task");
		await vi.waitFor(() => {
			expect(runtime.getRun(running.id)?.status).toBe("running");
			expect(runtime.getRun(queued.id)?.status).toBe("queued");
		});

		const cancelledQueued = runtime.cancelRun(queued.id);
		expect(cancelledQueued.status).toBe("cancelled");
		expect(cancelledQueued.error).toBeUndefined();
		expect(aliceAbort).not.toHaveBeenCalled();
		expect(runtime.getRun(running.id)?.status).toBe("running");

		resolveRunning?.(completedResult);
		await expect(runtime.awaitRun(running.id, 1)).resolves.toEqual(
			expect.objectContaining({ id: running.id, status: "completed" }),
		);
		expect(aliceAbort).not.toHaveBeenCalled();
	});

	it("aborts a running teammate whose run rejects with AbortError on cancelRun without recording a failure", async () => {
		const events: TeamEvent[] = [];
		let rejectRun: ((error: Error) => void) | undefined;
		const abort = vi.fn(() => {
			rejectRun?.(new DOMException("This operation was aborted", "AbortError"));
		});
		mockNextSessionRuntime({
			abort,
			run: vi.fn(
				() =>
					new Promise<AgentResult>((_, reject) => {
						rejectRun = reject;
					}),
			),
		});

		const runtime = new AgentTeamsRuntime({
			teamName: "test-team",
			onTeamEvent: (event) => events.push(event),
		});
		spawnTestTeammate(runtime, "alice");

		const run = runtime.startTeammateRun("alice", "streaming work");
		await vi.waitFor(() => {
			expect(runtime.getRun(run.id)?.status).toBe("running");
		});

		const cancelled = runtime.cancelRun(run.id);
		expect(cancelled.status).toBe("cancelled");
		expect(cancelled.error).toBeUndefined();
		expect(abort).toHaveBeenCalledTimes(1);

		await vi.waitFor(() => {
			expect(runtime.getSnapshot().members).toContainEqual(
				expect.objectContaining({ agentId: "alice", status: "idle" }),
			);
		});
		expect(runtime.getRun(run.id)?.status).toBe("cancelled");
		expect(runtime.getRun(run.id)?.error).toBeUndefined();
		expect(
			events.filter(
				(event) =>
					event.type === TeamMessageType.RunCancelled &&
					event.run.id === run.id,
			),
		).toEqual([
			expect.objectContaining({
				type: TeamMessageType.RunCancelled,
				reason: undefined,
			}),
		]);
		expect(
			events.filter((event) => event.type === TeamMessageType.TaskEnd),
		).toEqual([
			expect.objectContaining({
				agentId: "alice",
				status: "cancelled",
			}),
		]);
		expect(runtime.listMissionLog()).toEqual([]);
	});

	it("does not inherit stale abort state on a replacement async run", async () => {
		const events: TeamEvent[] = [];
		let busy = false;
		let resolveRun: (() => void) | undefined;
		mockNextSessionRuntime({
			abort: vi.fn(),
			canStartRun: vi.fn(() => !busy),
			run: vi.fn(() => {
				busy = true;
				return new Promise<AgentResult>((resolve) => {
					resolveRun = () => {
						busy = false;
						resolve(createAbortedResult());
					};
				});
			}),
		});
		const runtime = new AgentTeamsRuntime({
			teamName: "test-team",
			maxConcurrentRuns: 2,
			onTeamEvent: (event) => events.push(event),
		});
		spawnTestTeammate(runtime, "python-poet");

		const predecessor = runtime.startTeammateRun("python-poet", "first task");
		await vi.waitFor(() => {
			expect(runtime.getRun(predecessor.id)?.status).toBe("running");
		});
		runtime.cancelOutstandingWork("parent_session_abort");

		const replacement = runtime.startTeammateRun(
			"python-poet",
			"replacement task",
			{ maxRetries: 1 },
		);
		await vi.waitFor(() => {
			expect(runtime.getRun(replacement.id)).toEqual(
				expect.objectContaining({
					status: "queued",
					error:
						"Cannot start a new run while another run is already in progress",
					retryCount: 1,
				}),
			);
		});
		expect(
			events.filter(
				(event) =>
					event.type === TeamMessageType.RunCancelled &&
					event.run.id === replacement.id,
			),
		).toHaveLength(0);

		resolveRun?.();
		await vi.waitFor(() => {
			expect(runtime.getSnapshot().members).toContainEqual(
				expect.objectContaining({ agentId: "python-poet", status: "idle" }),
			);
		});
		runtime.cancelOutstandingWork("test_cleanup");
	});

	it("does not cancel idle teammates or work owned by another team runtime", async () => {
		const activeAborts = vi.fn();
		const idleAborts = vi.fn();
		const unrelatedAborts = vi.fn();
		let rejectActive: ((error: Error) => void) | undefined;
		mockNextSessionRuntime({
			abort: vi.fn(() => {
				activeAborts();
				rejectActive?.(
					new DOMException("This operation was aborted", "AbortError"),
				);
			}),
			run: vi.fn(
				() =>
					new Promise((_, reject) => {
						rejectActive = reject;
					}),
			),
		});
		mockNextSessionRuntime({ abort: idleAborts });
		mockNextSessionRuntime({ abort: unrelatedAborts });

		const runtime = new AgentTeamsRuntime({ teamName: "target-team" });
		spawnTestTeammate(runtime, "active");
		spawnTestTeammate(runtime, "idle");
		const unrelatedRuntime = new AgentTeamsRuntime({
			teamName: "unrelated-team",
		});
		spawnTestTeammate(unrelatedRuntime, "unrelated");

		const routePromise = runtime.routeToTeammate("active", "keep working");
		const routeResult = routePromise.catch((error: unknown) => error);
		await vi.waitFor(() => {
			expect(runtime.getSnapshot().members).toContainEqual(
				expect.objectContaining({ agentId: "active", status: "running" }),
			);
		});

		runtime.cancelOutstandingWork("parent_session_abort");

		expect(await routeResult).toEqual(
			expect.objectContaining({ message: "This operation was aborted" }),
		);
		expect(activeAborts).toHaveBeenCalledTimes(1);
		expect(idleAborts).not.toHaveBeenCalled();
		expect(unrelatedAborts).not.toHaveBeenCalled();
		expect(runtime.getTeammateIds()).toEqual(["active", "idle"]);
		expect(unrelatedRuntime.getTeammateIds()).toEqual(["unrelated"]);
	});

	it("prepends unread mailbox notification to teammate message", async () => {
		let routedMessage: string | undefined;
		// biome-ignore lint/complexity/useArrowFunction: `new SessionRuntime(...)` requires a non-arrow callable.
		createSessionRuntimeMock.mockImplementationOnce(function () {
			return {
				abort: vi.fn(),
				run: vi.fn(async (message) => {
					routedMessage = message;
					return {
						text: "Task completed",
						iterations: 1,
						finishReason: "end_turn",
						durationMs: 100,
						usage: {
							inputTokens: 10,
							outputTokens: 20,
							cacheReadTokens: 0,
							cacheWriteTokens: 0,
							totalCost: 0,
						},
						messages: [],
					};
				}),
				continue: vi.fn(),
				canStartRun: vi.fn(() => true),
				getAgentId: vi.fn(() => "teammate-1"),
				getConversationId: vi.fn(() => "conv-1"),
				getMessages: vi.fn(() => []),
				subscribeEvents: vi.fn(() => () => {}),
			};
		});
		const runtime = new AgentTeamsRuntime({
			teamName: "test-team",
		});

		runtime.spawnTeammate({
			agentId: "alice",
			config: {
				providerId: "anthropic",
				modelId: "claude-sonnet-4-5-20250929",
				systemPrompt: "Helper teammate",
				tools: [],
			},
		});

		// Send message from lead to alice
		runtime.sendMessage(
			"lead",
			"alice",
			"Status check",
			"How is your work going?",
		);

		// Route task to alice
		await runtime.routeToTeammate("alice", "Complete your task");

		// Verify the routed message includes mailbox notification
		expect(routedMessage).toBeDefined();
		expect(routedMessage).toContain("[MAILBOX]");
		expect(routedMessage).toContain("You have 1 unread message(s)");
		expect(routedMessage).toContain(
			"Message from lead | subject: Status check",
		);
		expect(routedMessage).toContain("How is your work going?");
		expect(routedMessage).toContain("Complete your task");

		// Verify message is marked as read
		const unreadAfter = runtime.listMailbox("alice", { unreadOnly: true });
		expect(unreadAfter).toHaveLength(0);
	});

	it("does not prepend notification when no unread mail", async () => {
		let routedMessage: string | undefined;
		// biome-ignore lint/complexity/useArrowFunction: `new SessionRuntime(...)` requires a non-arrow callable.
		createSessionRuntimeMock.mockImplementationOnce(function () {
			return {
				abort: vi.fn(),
				run: vi.fn(async (message) => {
					routedMessage = message;
					return {
						text: "Task completed",
						iterations: 1,
						finishReason: "end_turn",
						durationMs: 100,
						usage: {
							inputTokens: 10,
							outputTokens: 20,
							cacheReadTokens: 0,
							cacheWriteTokens: 0,
							totalCost: 0,
						},
						messages: [],
					};
				}),
				continue: vi.fn(),
				canStartRun: vi.fn(() => true),
				getAgentId: vi.fn(() => "teammate-1"),
				getConversationId: vi.fn(() => "conv-1"),
				getMessages: vi.fn(() => []),
				subscribeEvents: vi.fn(() => () => {}),
			};
		});
		const runtime = new AgentTeamsRuntime({
			teamName: "test-team",
		});

		runtime.spawnTeammate({
			agentId: "bob",
			config: {
				providerId: "anthropic",
				modelId: "claude-sonnet-4-5-20250929",
				systemPrompt: "Helper teammate",
				tools: [],
			},
		});

		// Route task to bob with no prior messages
		await runtime.routeToTeammate("bob", "Complete your task");

		// Verify the routed message does not contain mailbox notification
		expect(routedMessage).toBeDefined();
		expect(routedMessage).toBe("Complete your task");
		expect(routedMessage).not.toContain("[MAILBOX]");
	});

	it("queues steer message notification when recipient is running", () => {
		let consumePendingMessage: (() => string | undefined) | undefined;
		// biome-ignore lint/complexity/useArrowFunction: `new SessionRuntime(...)` requires a non-arrow callable.
		createSessionRuntimeMock.mockImplementationOnce(function (config) {
			consumePendingMessage = (config as SessionRuntimeCtorConfig)
				.consumePendingUserMessage;
			return {
				abort: vi.fn(),
				run: vi.fn(),
				continue: vi.fn(),
				canStartRun: vi.fn(() => true),
				getAgentId: vi.fn(() => "teammate-1"),
				getConversationId: vi.fn(() => "conv-1"),
				getMessages: vi.fn(() => []),
				subscribeEvents: vi.fn(() => () => {}),
			};
		});
		const runtime = new AgentTeamsRuntime({
			teamName: "test-team",
		});

		runtime.spawnTeammate({
			agentId: "charlie",
			config: {
				providerId: "anthropic",
				modelId: "claude-sonnet-4-5-20250929",
				systemPrompt: "Helper teammate",
				tools: [],
			},
		});

		// Simulate teammate is running by incrementing runningCount
		const runtimeMembers = (
			runtime as unknown as { members: Map<string, { runningCount: number }> }
		).members;
		const member = runtimeMembers.get("charlie");
		if (member) {
			member.runningCount = 1;
		}

		// Send message from lead while charlie is running
		runtime.sendMessage("lead", "charlie", "urgent update", "Fix the bug now!");

		// Verify steer message is queued
		expect(consumePendingMessage).toBeDefined();
		const steerMsg = consumePendingMessage?.();
		expect(steerMsg).toBeDefined();
		expect(steerMsg).toContain("[MAILBOX]");
		expect(steerMsg).toContain("lead");
		expect(steerMsg).toContain("urgent update");
		expect(steerMsg).toContain("team_read_mailbox");

		// Verify consuming again returns undefined
		expect(consumePendingMessage?.()).toBeUndefined();
	});

	it("does not queue steer message when recipient is idle", () => {
		let consumePendingMessage: (() => string | undefined) | undefined;
		// biome-ignore lint/complexity/useArrowFunction: `new SessionRuntime(...)` requires a non-arrow callable.
		createSessionRuntimeMock.mockImplementationOnce(function (config) {
			consumePendingMessage = (config as SessionRuntimeCtorConfig)
				.consumePendingUserMessage;
			return {
				abort: vi.fn(),
				run: vi.fn(),
				continue: vi.fn(),
				canStartRun: vi.fn(() => true),
				getAgentId: vi.fn(() => "teammate-1"),
				getConversationId: vi.fn(() => "conv-1"),
				getMessages: vi.fn(() => []),
				subscribeEvents: vi.fn(() => () => {}),
			};
		});
		const runtime = new AgentTeamsRuntime({
			teamName: "test-team",
		});

		runtime.spawnTeammate({
			agentId: "diana",
			config: {
				providerId: "anthropic",
				modelId: "claude-sonnet-4-5-20250929",
				systemPrompt: "Helper teammate",
				tools: [],
			},
		});

		// Send message from lead while diana is idle (runningCount = 0)
		runtime.sendMessage("lead", "diana", "hello", "Hi there");

		// Verify no steer message is queued
		expect(consumePendingMessage?.()).toBeUndefined();

		// Message should still be in mailbox for next route
		const mailbox = runtime.listMailbox("diana", { unreadOnly: true });
		expect(mailbox).toHaveLength(1);
		expect(mailbox[0].subject).toBe("hello");
	});

	it("includes tool and run error details in run_progress activity", async () => {
		const events: TeamEvent[] = [];
		let wrappedOnEvent: ((event: AgentEvent) => void) | undefined;
		// biome-ignore lint/complexity/useArrowFunction: `new SessionRuntime(...)` requires a non-arrow callable.
		createSessionRuntimeMock.mockImplementationOnce(function (config) {
			wrappedOnEvent = (config as SessionRuntimeCtorConfig).onEvent;
			return {
				abort: vi.fn(),
				run: vi.fn(async () => {
					wrappedOnEvent?.({
						type: "content_end",
						contentType: "tool",
						toolName: "team_mission_log",
						error: "RPC backend returned 500 while appending mission log",
					});
					wrappedOnEvent?.({
						type: "error",
						error: new Error("API request timed out after 120000ms"),
						recoverable: false,
						iteration: 11,
					});
					throw new Error("API request timed out after 120000ms");
				}),
				continue: vi.fn(),
				canStartRun: vi.fn(() => true),
				getAgentId: vi.fn(() => "teammate-1"),
				getConversationId: vi.fn(() => "conv-1"),
				getMessages: vi.fn(() => []),
				subscribeEvents: vi.fn(() => () => {}),
			};
		});
		const runtime = new AgentTeamsRuntime({
			teamName: "test-team",
			onTeamEvent: (event) => events.push(event),
		});

		runtime.spawnTeammate({
			agentId: "providers-investigator",
			config: {
				providerId: "anthropic",
				modelId: "claude-sonnet-4-5-20250929",
				systemPrompt: "Investigate providers thoroughly",
				tools: [],
			},
		});

		const run = runtime.startTeammateRun(
			"providers-investigator",
			"Investigate providers",
		);
		const settled = await runtime.awaitRun(run.id);

		expect(settled.status).toBe("failed");
		expect(events).toContainEqual(
			expect.objectContaining({
				type: TeamMessageType.RunProgress,
				message:
					"tool_team_mission_log_error: RPC backend returned 500 while appending mission log",
			}),
		);
		expect(events).toContainEqual(
			expect.objectContaining({
				type: TeamMessageType.RunProgress,
				message: "run_error: API request timed out after 120000ms",
			}),
		);
	});

	it("honors pending retry backoff when recovering queued runs", async () => {
		vi.useFakeTimers();
		try {
			const runMock = vi.fn(async (_message: string) => ({
				text: "Recovered task completed",
				iterations: 1,
				finishReason: "end_turn",
				durationMs: 100,
				usage: {
					inputTokens: 10,
					outputTokens: 20,
					cacheReadTokens: 0,
					cacheWriteTokens: 0,
					totalCost: 0,
				},
				messages: [],
			}));
			// biome-ignore lint/complexity/useArrowFunction: `new SessionRuntime(...)` requires a non-arrow callable.
			createSessionRuntimeMock.mockImplementation(function () {
				return {
					abort: vi.fn(),
					run: runMock,
					continue: vi.fn(),
					canStartRun: vi.fn(() => true),
					getAgentId: vi.fn(() => "teammate-1"),
					getConversationId: vi.fn(() => "conv-1"),
					getMessages: vi.fn(() => []),
					subscribeEvents: vi.fn(() => () => {}),
				};
			});

			const originalRuntime = new AgentTeamsRuntime({ teamName: "test-team" });
			originalRuntime.spawnTeammate({
				agentId: "alice",
				config: {
					providerId: "anthropic",
					modelId: "claude-sonnet-4-5-20250929",
					systemPrompt: "Helper teammate",
					tools: [],
				},
			});
			const run = originalRuntime.startTeammateRun("alice", "Complete work", {
				maxRetries: 1,
			});
			const retryAt = new Date(Date.now() + 5000);
			const originalRuns = (
				originalRuntime as unknown as {
					runs: Map<string, { status: string; nextAttemptAt?: Date }>;
				}
			).runs;
			const originalRun = originalRuns.get(run.id);
			if (!originalRun) {
				throw new Error("Expected test run to exist");
			}
			originalRun.status = "queued";
			originalRun.nextAttemptAt = retryAt;
			const persistedState = originalRuntime.exportState();
			runMock.mockClear();

			const recoveredRuntime = new AgentTeamsRuntime({ teamName: "test-team" });
			recoveredRuntime.hydrateState(persistedState);
			recoveredRuntime.spawnTeammate({
				agentId: "alice",
				config: {
					providerId: "anthropic",
					modelId: "claude-sonnet-4-5-20250929",
					systemPrompt: "Helper teammate",
					tools: [],
				},
			});

			const recovered = recoveredRuntime.recoverActiveRuns("runtime_recovered");
			expect(recovered).toHaveLength(1);
			expect(recovered[0].nextAttemptAt).toEqual(retryAt);
			expect(runMock).not.toHaveBeenCalled();

			await vi.advanceTimersByTimeAsync(4999);
			expect(runMock).not.toHaveBeenCalled();

			await vi.advanceTimersByTimeAsync(1);
			expect(runMock).toHaveBeenCalledTimes(1);
			expect(runMock.mock.calls[0][0]).toContain(
				"This is an automatic recovery of interrupted team run",
			);
			expect(runMock.mock.calls[0][0]).toContain("Complete work");
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("AgentTeamsRuntime run failure reporting", () => {
	it("marks a run failed when the teammate result finishes with an error", async () => {
		const events: TeamEvent[] = [];
		// biome-ignore lint/complexity/useArrowFunction: `new SessionRuntime(...)` requires a non-arrow callable.
		createSessionRuntimeMock.mockImplementationOnce(function () {
			return {
				abort: vi.fn(),
				run: vi.fn(async () => ({
					text: "Unauthorized: Please re-authenticate your Cline account.",
					iterations: 8,
					finishReason: "error",
					durationMs: 100,
					usage: {
						inputTokens: 10,
						outputTokens: 20,
						cacheReadTokens: 0,
						cacheWriteTokens: 0,
						totalCost: 0,
					},
					messages: [],
				})),
				continue: vi.fn(),
				canStartRun: vi.fn(() => true),
				getAgentId: vi.fn(() => "teammate-1"),
				getConversationId: vi.fn(() => "conv-1"),
				getMessages: vi.fn(() => []),
				subscribeEvents: vi.fn(() => () => {}),
			};
		});
		const runtime = new AgentTeamsRuntime({
			teamName: "test-team",
			onTeamEvent: (event) => events.push(event),
		});

		runtime.spawnTeammate({
			agentId: "alice",
			config: {
				providerId: "anthropic",
				modelId: "claude-sonnet-4-5-20250929",
				systemPrompt: "Helper teammate",
				tools: [],
			},
		});

		const run = runtime.startTeammateRun("alice", "do the thing");
		const settledRun = await runtime.awaitRun(run.id, 1);

		expect(settledRun.status).toBe("failed");
		expect(settledRun.error).toContain("Unauthorized");
		expect(events).toContainEqual(
			expect.objectContaining({
				type: TeamMessageType.RunFailed,
				run: expect.objectContaining({ id: run.id, status: "failed" }),
			}),
		);
		expect(events).toContainEqual(
			expect.objectContaining({
				type: TeamMessageType.TaskEnd,
				agentId: "alice",
				status: "failed",
			}),
		);
	});
});
