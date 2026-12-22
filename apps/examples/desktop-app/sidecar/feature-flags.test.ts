import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	buildClinePostHogClient: vi.fn(() => ({ kind: "posthog-client" })),
	getAllFlagsAndPayloads: vi.fn(
		async (): Promise<Record<string, unknown>> => ({ featureFlags: {} }),
	),
	PostHogFeatureFlagsProvider: vi.fn(function PostHogFeatureFlagsProvider(
		this: Record<string, unknown>,
		options: unknown,
	) {
		this.kind = "posthog";
		this.enabled = true;
		this.options = options;
		this.getAllFlagsAndPayloads = mocks.getAllFlagsAndPayloads;
	}),
	NoOpFeatureFlagsProvider: vi.fn(function NoOpFeatureFlagsProvider(
		this: Record<string, unknown>,
	) {
		this.kind = "noop";
	}),
	resolveCoreDistinctId: vi.fn(() => "machine-distinct-id"),
	poll: vi.fn(async () => {}),
	dispose: vi.fn(async () => {}),
	setContext: vi.fn(),
	getBooleanFlagEnabled: vi.fn((_flag: unknown): boolean => false),
	getFlagPayload: vi.fn((_flag: unknown): unknown => undefined),
	getCacheSnapshot: vi.fn((): Record<string, unknown> => ({})),
}));

vi.mock("@cline/core", async () => {
	const actual =
		await vi.importActual<typeof import("@cline/core")>("@cline/core");
	return {
		...actual,
		// Two known flags keep the snapshot assertions meaningful even as the
		// real registry changes.
		FEATURE_FLAGS: ["ext-cline-pass", "ext-demo-flag"],
		NoOpFeatureFlagsProvider: mocks.NoOpFeatureFlagsProvider,
		resolveCoreDistinctId: mocks.resolveCoreDistinctId,
		FeatureFlagsService: class {
			options: Record<string, unknown>;
			constructor(options: Record<string, unknown>) {
				this.options = options;
			}
			poll = mocks.poll;
			dispose = mocks.dispose;
			setContext = mocks.setContext;
			getBooleanFlagEnabled = mocks.getBooleanFlagEnabled;
			getFlagPayload = mocks.getFlagPayload;
			getCacheSnapshot = mocks.getCacheSnapshot;
		},
	};
});

vi.mock("@cline/core/services/feature-flags/posthog", () => ({
	buildClinePostHogClient: mocks.buildClinePostHogClient,
	PostHogFeatureFlagsProvider: mocks.PostHogFeatureFlagsProvider,
}));

import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	buildFeatureFlagsSnapshot,
	disposeDesktopFeatureFlagsService,
	getDesktopFeatureFlagsContext,
	getDesktopFeatureFlagsService,
	refreshDesktopFeatureFlags,
	resetDesktopFeatureFlagsForTesting,
	setDesktopFeatureFlagsAccountContext,
} from "./feature-flags";

const originalApiKey = process.env.TELEMETRY_SERVICE_API_KEY;
const originalIsTest = process.env.IS_TEST;
const originalDataDir = process.env.CLINE_DATA_DIR;
let tempDataDir: string;

function accountContextPath(): string {
	return join(tempDataDir, "cache", "feature-flags-account.cline-code.json");
}

beforeEach(() => {
	vi.clearAllMocks();
	mocks.getBooleanFlagEnabled.mockReset().mockReturnValue(false);
	mocks.getCacheSnapshot.mockReset().mockReturnValue({});
	resetDesktopFeatureFlagsForTesting();
	delete process.env.IS_TEST;
	delete process.env.E2E_TEST;
	// Account context persists under the data dir; sandbox it per test.
	tempDataDir = mkdtempSync(join(tmpdir(), "desktop-ff-test-"));
	process.env.CLINE_DATA_DIR = tempDataDir;
});

afterEach(() => {
	if (originalApiKey === undefined) {
		delete process.env.TELEMETRY_SERVICE_API_KEY;
	} else {
		process.env.TELEMETRY_SERVICE_API_KEY = originalApiKey;
	}
	if (originalIsTest === undefined) {
		delete process.env.IS_TEST;
	} else {
		process.env.IS_TEST = originalIsTest;
	}
	if (originalDataDir === undefined) {
		delete process.env.CLINE_DATA_DIR;
	} else {
		process.env.CLINE_DATA_DIR = originalDataDir;
	}
	rmSync(tempDataDir, { recursive: true, force: true });
});

describe("getDesktopFeatureFlagsService", () => {
	it("uses PostHog when the build-time key is inlined", () => {
		process.env.TELEMETRY_SERVICE_API_KEY = "phc_key";
		getDesktopFeatureFlagsService();
		expect(mocks.PostHogFeatureFlagsProvider).toHaveBeenCalledTimes(1);
		expect(mocks.buildClinePostHogClient).toHaveBeenCalledWith("phc_key");
		expect(mocks.NoOpFeatureFlagsProvider).not.toHaveBeenCalled();
	});

	it("falls back to the no-op provider when no key was inlined", () => {
		delete process.env.TELEMETRY_SERVICE_API_KEY;
		getDesktopFeatureFlagsService();
		expect(mocks.NoOpFeatureFlagsProvider).toHaveBeenCalledTimes(1);
		expect(mocks.PostHogFeatureFlagsProvider).not.toHaveBeenCalled();
	});

	it("never calls PostHog under IS_TEST even with a key present", () => {
		process.env.TELEMETRY_SERVICE_API_KEY = "phc_key";
		process.env.IS_TEST = "true";
		getDesktopFeatureFlagsService();
		expect(mocks.NoOpFeatureFlagsProvider).toHaveBeenCalledTimes(1);
		expect(mocks.PostHogFeatureFlagsProvider).not.toHaveBeenCalled();
	});

	it("returns one shared instance so the core and the webview agree", () => {
		process.env.TELEMETRY_SERVICE_API_KEY = "phc_key";
		expect(getDesktopFeatureFlagsService()).toBe(
			getDesktopFeatureFlagsService(),
		);
		expect(mocks.PostHogFeatureFlagsProvider).toHaveBeenCalledTimes(1);
	});
});

describe("feature flags context", () => {
	it("defaults to the machine distinct ID under the cline-code client name", () => {
		const context = getDesktopFeatureFlagsContext();
		expect(context.clientName).toBe("cline-code");
		expect(context.distinctId).toBe("machine-distinct-id");
	});

	it("switches to the account ID once signed in, and pushes it to the service", () => {
		process.env.TELEMETRY_SERVICE_API_KEY = "phc_key";
		getDesktopFeatureFlagsService();
		setDesktopFeatureFlagsAccountContext({
			id: "acct-1",
			email: "dev@example.com",
		});
		const context = getDesktopFeatureFlagsContext();
		expect(context.distinctId).toBe("acct-1");
		expect(context.userId).toBe("acct-1");
		expect(mocks.setContext).toHaveBeenCalledTimes(1);
	});

	it("keeps the device identity when the account ID is blank", () => {
		setDesktopFeatureFlagsAccountContext({ id: "   " });
		expect(getDesktopFeatureFlagsContext().distinctId).toBe(
			"machine-distinct-id",
		);
	});

	it("clears the account identity on sign-out and falls back to the device", () => {
		setDesktopFeatureFlagsAccountContext({ id: "acct-1" });
		expect(getDesktopFeatureFlagsContext().userId).toBe("acct-1");

		expect(setDesktopFeatureFlagsAccountContext({})).toBe(true);

		const context = getDesktopFeatureFlagsContext();
		expect(context.userId).toBeUndefined();
		// Must not be left on the signed-out account's ID.
		expect(context.distinctId).toBe("machine-distinct-id");
	});

	it("reports no change when the same account is re-confirmed", () => {
		expect(setDesktopFeatureFlagsAccountContext({ id: "acct-1" })).toBe(true);
		expect(setDesktopFeatureFlagsAccountContext({ id: "acct-1" })).toBe(false);
	});

	it("reports no change when signed out twice", () => {
		expect(setDesktopFeatureFlagsAccountContext({})).toBe(false);
	});

	it("re-points at the new account when switching accounts", () => {
		setDesktopFeatureFlagsAccountContext({ id: "acct-1" });
		expect(setDesktopFeatureFlagsAccountContext({ id: "acct-2" })).toBe(true);

		const context = getDesktopFeatureFlagsContext();
		expect(context.userId).toBe("acct-2");
		expect(context.distinctId).toBe("acct-2");
	});

	it("keeps the known email when an ID-only sync re-confirms the same account", () => {
		setDesktopFeatureFlagsAccountContext({
			id: "acct-1",
			email: "beatrix@cline.bot",
		});
		// e.g. syncFeatureFlagsAccountFromSettings only knows the account ID.
		expect(setDesktopFeatureFlagsAccountContext({ id: "acct-1" })).toBe(false);
		expect(getDesktopFeatureFlagsContext().email).toBe("beatrix@cline.bot");
	});

	it("drops the email when the account changes or signs out", () => {
		setDesktopFeatureFlagsAccountContext({
			id: "acct-1",
			email: "beatrix@cline.bot",
		});
		setDesktopFeatureFlagsAccountContext({ id: "acct-2" });
		expect(getDesktopFeatureFlagsContext().email).toBeUndefined();

		setDesktopFeatureFlagsAccountContext({
			id: "acct-2",
			email: "other@cline.bot",
		});
		setDesktopFeatureFlagsAccountContext({});
		expect(getDesktopFeatureFlagsContext().email).toBeUndefined();
	});
});

describe("account context persistence", () => {
	it("remembers the account identity across a sidecar restart", () => {
		setDesktopFeatureFlagsAccountContext({
			id: "acct-1",
			email: "beatrix@cline.bot",
		});
		expect(existsSync(accountContextPath())).toBe(true);

		// Simulate a fresh sidecar process: in-memory state gone, file kept.
		resetDesktopFeatureFlagsForTesting();

		const context = getDesktopFeatureFlagsContext();
		expect(context.userId).toBe("acct-1");
		expect(context.distinctId).toBe("acct-1");
		expect(context.email).toBe("beatrix@cline.bot");
	});

	it("deletes the persisted identity on sign-out", () => {
		setDesktopFeatureFlagsAccountContext({
			id: "acct-1",
			email: "beatrix@cline.bot",
		});
		setDesktopFeatureFlagsAccountContext({});
		expect(existsSync(accountContextPath())).toBe(false);

		resetDesktopFeatureFlagsForTesting();
		expect(getDesktopFeatureFlagsContext().userId).toBeUndefined();
	});

	it("a fetched account wins over a stale hydrated one", () => {
		setDesktopFeatureFlagsAccountContext({
			id: "acct-old",
			email: "old@cline.bot",
		});
		resetDesktopFeatureFlagsForTesting();
		setDesktopFeatureFlagsAccountContext({
			id: "acct-new",
			email: "new@example.com",
		});
		const context = getDesktopFeatureFlagsContext();
		expect(context.userId).toBe("acct-new");
		expect(context.email).toBe("new@example.com");
	});
});

describe("buildFeatureFlagsSnapshot", () => {
	it("resolves every known flag so the client needs no defaults", () => {
		mocks.getFlagPayload.mockImplementation((flag: unknown) =>
			flag === "ext-cline-pass" ? true : undefined,
		);
		const snapshot = buildFeatureFlagsSnapshot(
			getDesktopFeatureFlagsService() as never,
		);
		expect(snapshot.flags).toEqual({
			"ext-cline-pass": true,
			// Unreturned flags resolve to false rather than being absent.
			"ext-demo-flag": false,
		});
	});

	it("passes non-boolean payloads through untouched", () => {
		mocks.getFlagPayload.mockImplementation((flag: unknown) =>
			flag === "ext-cline-pass" ? { variant: "b", limit: 3 } : false,
		);
		const snapshot = buildFeatureFlagsSnapshot(
			getDesktopFeatureFlagsService() as never,
		);
		expect(snapshot.flags["ext-cline-pass"]).toEqual({
			variant: "b",
			limit: 3,
		});
	});
});

describe("Cline provider stage", () => {
	function wrappedProvider() {
		process.env.TELEMETRY_SERVICE_API_KEY = "phc_key";
		return (
			getDesktopFeatureFlagsService() as unknown as {
				options: {
					provider: {
						getAllFlagsAndPayloads(options: {
							flagKeys?: string[];
						}): Promise<unknown>;
					};
				};
			}
		).options.provider;
	}

	it("requests the stage flag without mutating the shared registry", async () => {
		const flagKeys = ["ext-cline-pass"];
		mocks.getAllFlagsAndPayloads.mockResolvedValueOnce({
			featureFlags: { "ext-cline-pass": true },
		});
		await wrappedProvider().getAllFlagsAndPayloads({ flagKeys });
		expect(mocks.getAllFlagsAndPayloads).toHaveBeenCalledWith({
			flagKeys: ["ext-cline-pass", "code-cline-provider-stage"],
		});
		expect(flagKeys).toEqual(["ext-cline-pass"]);
	});

	it("throws on an empty PostHog result so the last good cache is kept", async () => {
		for (const empty of [{}, { featureFlags: {}, featureFlagPayloads: {} }]) {
			mocks.getAllFlagsAndPayloads.mockResolvedValueOnce(empty);
			await expect(
				wrappedProvider().getAllFlagsAndPayloads({ flagKeys: [] }),
			).rejects.toThrow("no flags");
		}
	});

	it("reads the stage from the variant, not the payload", () => {
		mocks.getCacheSnapshot.mockReturnValue({
			flagsPayload: {
				featureFlags: { "code-cline-provider-stage": "paused" },
			},
		});
		expect(
			buildFeatureFlagsSnapshot(getDesktopFeatureFlagsService())
				.clineProviderStage,
		).toEqual({ stage: "paused" });

		mocks.getCacheSnapshot.mockReturnValue({
			flagsPayload: {
				featureFlags: { "code-cline-provider-stage": false },
				featureFlagPayloads: { "code-cline-provider-stage": { any: 1 } },
			},
		});
		expect(
			buildFeatureFlagsSnapshot(getDesktopFeatureFlagsService())
				.clineProviderStage,
		).toBeUndefined();
	});

	it("passes the variant payload copy through", () => {
		mocks.getCacheSnapshot.mockReturnValue({
			flagsPayload: {
				featureFlags: { "code-cline-provider-stage": "warning" },
				featureFlagPayloads: {
					"code-cline-provider-stage": JSON.stringify({ title: "Heads up" }),
				},
			},
		});
		expect(
			buildFeatureFlagsSnapshot(getDesktopFeatureFlagsService())
				.clineProviderStage,
		).toEqual({ stage: "warning", announcement: { title: "Heads up" } });
	});
});

describe("refreshDesktopFeatureFlags", () => {
	it("polls before returning the snapshot", async () => {
		mocks.getFlagPayload.mockReturnValue(true);
		const snapshot = await refreshDesktopFeatureFlags();
		expect(mocks.poll).toHaveBeenCalledTimes(1);
		expect(snapshot.flags["ext-cline-pass"]).toBe(true);
	});

	it("still returns cached values when the poll fails", async () => {
		mocks.poll.mockRejectedValueOnce(new Error("offline"));
		mocks.getFlagPayload.mockReturnValue(false);
		const logger = { error: vi.fn(), log: vi.fn(), debug: vi.fn() };

		const snapshot = await refreshDesktopFeatureFlags({ logger });

		expect(snapshot.flags["ext-cline-pass"]).toBe(false);
		expect(logger.error).toHaveBeenCalled();
	});
});

describe("disposeDesktopFeatureFlagsService", () => {
	it("disposes the live service and clears it", async () => {
		process.env.TELEMETRY_SERVICE_API_KEY = "phc_key";
		getDesktopFeatureFlagsService();
		await disposeDesktopFeatureFlagsService();
		expect(mocks.dispose).toHaveBeenCalledTimes(1);

		// A later call builds a fresh service rather than reusing a disposed one.
		getDesktopFeatureFlagsService();
		expect(mocks.PostHogFeatureFlagsProvider).toHaveBeenCalledTimes(2);
	});

	it("is a no-op when nothing was created", async () => {
		await expect(disposeDesktopFeatureFlagsService()).resolves.toBeUndefined();
		expect(mocks.dispose).not.toHaveBeenCalled();
	});
});

describe("cloud agents gate", () => {
	beforeEach(() => {
		delete process.env.CLINE_CODE_CLOUD_AGENTS;
	});

	it("is disabled while the rollout flag is off", async () => {
		const { isCloudAgentsEnabled } = await import("./feature-flags");
		expect(isCloudAgentsEnabled()).toBe(false);
	});

	it("does not enable a boolean rollout from a truthy variant payload", async () => {
		const { isCloudAgentsEnabled } = await import("./feature-flags");
		mocks.getFlagPayload.mockReturnValue("control");
		expect(isCloudAgentsEnabled()).toBe(false);
		expect(mocks.getBooleanFlagEnabled).toHaveBeenCalledWith(
			"code-cloud-agents",
		);
	});

	it("is enabled by the rollout flag alone", async () => {
		const { isCloudAgentsEnabled } = await import("./feature-flags");
		mocks.getBooleanFlagEnabled.mockImplementation(
			(flag: unknown) => flag === "code-cloud-agents",
		);
		expect(isCloudAgentsEnabled()).toBe(true);
	});

	it("lets the env override force the gate in both directions", async () => {
		const { isCloudAgentsEnabled } = await import("./feature-flags");
		mocks.getFlagPayload.mockReturnValue(undefined);
		process.env.CLINE_CODE_CLOUD_AGENTS = "1";
		expect(isCloudAgentsEnabled()).toBe(true);
		process.env.CLINE_CODE_CLOUD_AGENTS = "0";
		expect(isCloudAgentsEnabled()).toBe(false);
	});

	it("is disabled by any Cline provider stage, even with the env override", async () => {
		const { isCloudAgentsEnabled } = await import("./feature-flags");
		mocks.getBooleanFlagEnabled.mockReturnValue(true);
		process.env.CLINE_CODE_CLOUD_AGENTS = "1";
		for (const stage of ["paused", "warning", "removed", "unknown"]) {
			mocks.getCacheSnapshot.mockReturnValue({
				flagsPayload: { featureFlags: { "code-cline-provider-stage": stage } },
			});
			expect(isCloudAgentsEnabled()).toBe(false);
		}
	});
});
