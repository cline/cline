import { FeatureFlagsService, type IFeatureFlagsProvider } from "@cline/core";
import { afterEach, describe, expect, it } from "vitest";
import {
	CLINE_PROVIDER_STAGE_FLAG,
	disposeCliFeatureFlagsService,
	getCliFeatureFlagsService,
	withCliFeatureFlags,
} from "./feature-flags";

describe("CLI feature flags singleton", () => {
	afterEach(async () => {
		await disposeCliFeatureFlagsService();
	});

	it("recreates the singleton after disposal", async () => {
		const service = getCliFeatureFlagsService();

		await disposeCliFeatureFlagsService();

		expect(getCliFeatureFlagsService()).not.toBe(service);
	});
});

describe("withCliFeatureFlags", () => {
	it("keeps the last good flags when a later fetch returns none", async () => {
		const results = [
			{ featureFlags: { [CLINE_PROVIDER_STAGE_FLAG]: "paused" } },
			{},
		];
		const requestedKeys: (readonly string[] | undefined)[] = [];
		const provider: IFeatureFlagsProvider = {
			enabled: true,
			getSettings: () => ({ enabled: true }),
			getAllFlagsAndPayloads: async ({ flagKeys }) => {
				requestedKeys.push(flagKeys);
				return results.shift();
			},
			dispose: async () => {},
		};
		const service = new FeatureFlagsService({
			provider: withCliFeatureFlags(provider),
			cacheTtlMs: 0,
		});

		await service.poll();
		await expect(service.poll()).rejects.toThrow("no flags");

		expect(requestedKeys[0]).toContain(CLINE_PROVIDER_STAGE_FLAG);
		expect(
			service.getCacheSnapshot().flagsPayload?.featureFlags?.[
				CLINE_PROVIDER_STAGE_FLAG
			],
		).toBe("paused");
	});
});
