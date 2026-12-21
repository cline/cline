import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	FEATURE_FLAGS,
	type FeatureFlagsAndPayloads,
	type IFeatureFlagsProvider,
} from "@cline/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FeatureFlagsService } from "./FeatureFlagsService";

const TEST_BOOLEAN_FLAG = "test_boolean_flag";
const TEST_PAYLOAD_FLAG = "test_payload_flag";

function createProvider(
	overrides: Partial<IFeatureFlagsProvider> = {},
): IFeatureFlagsProvider {
	return {
		getAllFlagsAndPayloads: vi.fn(async () => ({
			featureFlags: {
				[TEST_BOOLEAN_FLAG]: true,
			},
			featureFlagPayloads: {
				[TEST_PAYLOAD_FLAG]: 1234,
			},
		})),
		enabled: true,
		getSettings: vi.fn(() => ({ enabled: true, timeoutMs: 1000 })),
		dispose: vi.fn(async () => {}),
		...overrides,
	};
}

describe("FeatureFlagsService", () => {
	beforeEach(() => {
		vi.useRealTimers();
	});

	it("polls provider values into the cache", async () => {
		const provider = createProvider();
		const telemetry = { capture: vi.fn() };
		const service = new FeatureFlagsService({
			provider,
			telemetry: telemetry as never,
			context: { distinctId: "machine-1", clientName: "unit-test" },
		});

		await service.poll("user-1");

		expect(provider.getAllFlagsAndPayloads).toHaveBeenCalledWith({
			flagKeys: FEATURE_FLAGS.length > 0 ? FEATURE_FLAGS : undefined,
			context: {
				distinctId: "machine-1",
				clientName: "unit-test",
				userId: "user-1",
			},
		});
		expect(service.getBooleanFlagEnabled(TEST_BOOLEAN_FLAG)).toBe(true);
		expect(service.getFlagPayload(TEST_PAYLOAD_FLAG)).toBe(1234);
		expect(telemetry.capture).toHaveBeenCalledWith({
			event: "$feature_flag_called",
			properties: {
				$feature_flag: TEST_BOOLEAN_FLAG,
				$feature_flag_response: true,
			},
		});
	});

	it("skips polling while the cache is fresh and user context is unchanged", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-06-10T10:00:00Z"));
		const provider = createProvider();
		const service = new FeatureFlagsService({ provider });

		await service.poll("user-1");
		expect(provider.getAllFlagsAndPayloads).toHaveBeenCalledTimes(1);

		await service.poll("user-1");

		expect(provider.getAllFlagsAndPayloads).toHaveBeenCalledTimes(1);
	});

	it("waits for an in-flight poll before returning flags to concurrent callers", async () => {
		let resolve!: (value: FeatureFlagsAndPayloads) => void;
		const pending = new Promise<FeatureFlagsAndPayloads>((done) => {
			resolve = done;
		});
		const provider = createProvider({
			getAllFlagsAndPayloads: vi.fn(() => pending),
		});
		const service = new FeatureFlagsService({ provider });
		const first = service.poll("user-1");
		const readFlag = vi.fn(() =>
			service.getBooleanFlagEnabled(TEST_BOOLEAN_FLAG),
		);
		const second = service.poll("user-1").then(readFlag);

		await Promise.resolve();
		expect(readFlag).not.toHaveBeenCalled();
		resolve({ featureFlags: { [TEST_BOOLEAN_FLAG]: true } });
		await first;
		expect(await second).toBe(true);
		await service.poll("user-1");

		expect(provider.getAllFlagsAndPayloads).toHaveBeenCalledTimes(1);
	});

	it("rejects concurrent callers on failure and allows a subsequent retry", async () => {
		let reject!: (error: Error) => void;
		const pending = new Promise<FeatureFlagsAndPayloads>((_resolve, fail) => {
			reject = fail;
		});
		const provider = createProvider();
		vi.mocked(provider.getAllFlagsAndPayloads).mockReturnValueOnce(pending);
		const service = new FeatureFlagsService({ provider });
		const results = Promise.allSettled([
			service.poll("user-1"),
			service.poll("user-1"),
		]);
		const error = new Error("offline");
		reject(error);

		expect(await results).toEqual([
			{ status: "rejected", reason: error },
			{ status: "rejected", reason: error },
		]);
		await service.poll("user-1");
		expect(service.getBooleanFlagEnabled(TEST_BOOLEAN_FLAG)).toBe(true);
		expect(provider.getAllFlagsAndPayloads).toHaveBeenCalledTimes(2);
	});

	it("does not make a new account wait for the previous account's poll", async () => {
		let resolve!: (value: FeatureFlagsAndPayloads) => void;
		const pending = new Promise<FeatureFlagsAndPayloads>((done) => {
			resolve = done;
		});
		const provider = createProvider();
		vi.mocked(provider.getAllFlagsAndPayloads).mockReturnValueOnce(pending);
		const service = new FeatureFlagsService({
			provider,
			context: { userId: "user-1" },
		});
		const first = service.poll();
		service.setContext({ userId: "user-2" });
		await service.poll();
		resolve({ featureFlags: { [TEST_BOOLEAN_FLAG]: false } });
		await first;

		expect(service.getBooleanFlagEnabled(TEST_BOOLEAN_FLAG)).toBe(true);
		expect(provider.getAllFlagsAndPayloads).toHaveBeenCalledTimes(2);
	});

	it("re-polls when the user context changes within the cache ttl", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-06-10T10:00:00Z"));
		const provider = createProvider();
		const service = new FeatureFlagsService({ provider });

		await service.poll("user-1");
		await service.poll("user-2");

		expect(provider.getAllFlagsAndPayloads).toHaveBeenCalledTimes(2);
	});

	it("does not expose cached flags after the account context changes", async () => {
		const service = new FeatureFlagsService({
			provider: createProvider(),
			context: { userId: "user-1" },
		});
		await service.poll();

		service.setContext({ userId: "user-2" });

		expect(service.getBooleanFlagEnabled(TEST_BOOLEAN_FLAG)).toBe(false);
		expect(service.getFlagPayload(TEST_PAYLOAD_FLAG)).toBeUndefined();
	});

	it("keeps serving the last flags while a stale refresh is in flight", async () => {
		let resolve!: (value: FeatureFlagsAndPayloads) => void;
		const provider = createProvider();
		vi.mocked(provider.getAllFlagsAndPayloads).mockReturnValueOnce(
			new Promise((done) => {
				resolve = done;
			}),
		);
		const service = new FeatureFlagsService({ provider, cacheTtlMs: 1000 });
		service.hydrateCache({
			userId: "user-1",
			updateTime: Date.now() - 60_000,
			flagsPayload: { featureFlags: { [TEST_BOOLEAN_FLAG]: true } },
		});
		service.setContext({ userId: "user-1" });

		const refresh = service.poll();
		expect(service.getCacheSnapshot().flagsPayload?.featureFlags).toEqual({
			[TEST_BOOLEAN_FLAG]: true,
		});
		resolve({ featureFlags: { [TEST_BOOLEAN_FLAG]: false } });
		await refresh;
		expect(service.getBooleanFlagEnabled(TEST_BOOLEAN_FLAG)).toBe(false);
	});

	it("keeps anonymous flags after signing in until the account's flags arrive", async () => {
		let resolve!: (value: FeatureFlagsAndPayloads) => void;
		const provider = createProvider();
		const service = new FeatureFlagsService({ provider });
		await service.poll();
		vi.mocked(provider.getAllFlagsAndPayloads).mockReturnValueOnce(
			new Promise((done) => {
				resolve = done;
			}),
		);

		service.setContext({ userId: "user-1" });
		const refresh = service.poll();
		expect(service.getBooleanFlagEnabled(TEST_BOOLEAN_FLAG)).toBe(true);
		expect(service.getCacheSnapshot().flagsPayload).toBeDefined();
		resolve({ featureFlags: { [TEST_BOOLEAN_FLAG]: false } });
		await refresh;
		expect(service.getBooleanFlagEnabled(TEST_BOOLEAN_FLAG)).toBe(false);
	});

	it("keeps anonymous flags after signing in when the account's poll fails", async () => {
		const provider = createProvider();
		const service = new FeatureFlagsService({ provider });
		await service.poll();
		vi.mocked(provider.getAllFlagsAndPayloads).mockRejectedValueOnce(
			new Error("offline"),
		);

		service.setContext({ userId: "user-1" });
		await expect(service.poll()).rejects.toThrow("offline");
		expect(service.getCacheSnapshot().flagsPayload).toBeDefined();
	});

	it("returns false or undefined before polling", () => {
		const service = new FeatureFlagsService({ provider: createProvider() });

		expect(service.getBooleanFlagEnabled(TEST_BOOLEAN_FLAG)).toBe(false);
		expect(service.getFlagPayload(TEST_PAYLOAD_FLAG)).toBeUndefined();
	});

	it("preserves the hydrated cache when the same account resolves and polling fails", async () => {
		const service = new FeatureFlagsService({
			provider: createProvider({
				getAllFlagsAndPayloads: vi.fn().mockRejectedValue(new Error("offline")),
			}),
			cacheTtlMs: 0,
		});
		service.hydrateCache({
			userId: "user-1",
			updateTime: Date.now(),
			flagsPayload: { featureFlags: { [TEST_BOOLEAN_FLAG]: true } },
		});

		service.setContext({ userId: "user-1" });
		expect(service.getBooleanFlagEnabled(TEST_BOOLEAN_FLAG)).toBe(true);
		await expect(service.poll()).rejects.toThrow("offline");
		expect(service.getBooleanFlagEnabled(TEST_BOOLEAN_FLAG)).toBe(true);
	});

	it("hydrates from a persistent cache file before polling", () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-06-10T10:00:00Z"));
		const cacheFilePath = join(
			mkdtempSync(join(tmpdir(), "cline-feature-flags-")),
			"feature-flags.json",
		);
		writeFileSync(
			cacheFilePath,
			`${JSON.stringify({
				version: 2,
				updatedAt: Date.now(),
				userId: "user-1",
				flagsPayload: {
					featureFlags: { [TEST_BOOLEAN_FLAG]: true },
					featureFlagPayloads: { [TEST_PAYLOAD_FLAG]: 1234 },
				},
			})}\n`,
			"utf8",
		);

		const service = new FeatureFlagsService({
			provider: createProvider(),
			cacheFilePath,
			context: { userId: "user-1" },
		});

		expect(service.getBooleanFlagEnabled(TEST_BOOLEAN_FLAG)).toBe(true);
		expect(service.getFlagPayload(TEST_PAYLOAD_FLAG)).toBe(1234);
	});

	it("writes a persistent cache file after polling", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-06-10T10:00:00Z"));
		const cacheFilePath = join(
			mkdtempSync(join(tmpdir(), "cline-feature-flags-")),
			"nested",
			"feature-flags.json",
		);
		const service = new FeatureFlagsService({
			provider: createProvider(),
			cacheFilePath,
		});

		await service.poll("user-1");

		const cache = JSON.parse(readFileSync(cacheFilePath, "utf8")) as {
			version: number;
			updatedAt: number;
			userId: string | null;
			flagsPayload?: {
				featureFlags?: Record<string, unknown>;
				featureFlagPayloads?: Record<string, unknown>;
			};
		};
		expect(cache).toMatchObject({
			version: 2,
			updatedAt: Date.now(),
			userId: "user-1",
			flagsPayload: {
				featureFlags: { [TEST_BOOLEAN_FLAG]: true },
				featureFlagPayloads: { [TEST_PAYLOAD_FLAG]: 1234 },
			},
		});
	});

	it("disposes the provider", async () => {
		const provider = createProvider();
		const service = new FeatureFlagsService({ provider });

		await service.dispose();

		expect(provider.dispose).toHaveBeenCalledTimes(1);
	});

	it("an identity change drops the previous identity's cached flags", async () => {
		const provider = createProvider();
		const service = new FeatureFlagsService({
			provider,
			context: { distinctId: "user-a", userId: "user-a" },
		});
		await service.poll();
		expect(service.getBooleanFlagEnabled(TEST_BOOLEAN_FLAG)).toBe(true);

		service.setContext({ distinctId: "user-b", userId: "user-b" });

		// User B must not inherit A's values; defaults apply until B's poll.
		expect(service.getBooleanFlagEnabled(TEST_BOOLEAN_FLAG)).toBe(false);
		expect(service.getFlagPayload(TEST_PAYLOAD_FLAG)).toBeUndefined();
	});

	it("a failed poll after an identity change does not resurrect the previous identity's flags", async () => {
		const responses: Array<() => Promise<never> | Promise<unknown>> = [];
		const provider = createProvider({
			getAllFlagsAndPayloads: vi.fn(async () => {
				const next = responses.shift();
				if (next) {
					return (await next()) as never;
				}
				return {
					featureFlags: { [TEST_BOOLEAN_FLAG]: true },
					featureFlagPayloads: {},
				};
			}),
		});
		const service = new FeatureFlagsService({
			provider,
			context: { distinctId: "user-a", userId: "user-a" },
		});
		await service.poll();
		expect(service.getBooleanFlagEnabled(TEST_BOOLEAN_FLAG)).toBe(true);

		service.setContext({ distinctId: "user-b", userId: "user-b" });
		responses.push(() => Promise.reject(new Error("offline")));
		await expect(service.poll()).rejects.toThrow("offline");

		expect(service.getBooleanFlagEnabled(TEST_BOOLEAN_FLAG)).toBe(false);
	});

	it("does not hydrate a persistent cache written by a different identity", async () => {
		const cacheDir = mkdtempSync(join(tmpdir(), "flags-identity-"));
		const cacheFilePath = join(cacheDir, "flags.json");
		const providerA = createProvider();
		const serviceA = new FeatureFlagsService({
			provider: providerA,
			cacheFilePath,
			context: { distinctId: "user-a", userId: "user-a" },
		});
		await serviceA.poll();
		expect(serviceA.getBooleanFlagEnabled(TEST_BOOLEAN_FLAG)).toBe(true);

		// A new process starts already knowing it is user B; A's persisted
		// snapshot must not seed B's flags.
		const serviceB = new FeatureFlagsService({
			provider: createProvider(),
			cacheFilePath,
			context: { distinctId: "user-b", userId: "user-b" },
		});
		expect(serviceB.getBooleanFlagEnabled(TEST_BOOLEAN_FLAG)).toBe(false);

		// The unresolved-identity fallback stays: a process that has not
		// resolved its account yet may hydrate (setContext clears on mismatch).
		const serviceUnresolved = new FeatureFlagsService({
			provider: createProvider(),
			cacheFilePath,
			context: { distinctId: "machine-1" },
		});
		expect(serviceUnresolved.getBooleanFlagEnabled(TEST_BOOLEAN_FLAG)).toBe(
			true,
		);
		serviceUnresolved.setContext({ distinctId: "user-b", userId: "user-b" });
		expect(serviceUnresolved.getBooleanFlagEnabled(TEST_BOOLEAN_FLAG)).toBe(
			false,
		);
	});
});
