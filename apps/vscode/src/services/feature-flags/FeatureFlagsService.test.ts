import { describe, expect, it, mock } from "bun:test"
import { FeatureFlag } from "@/shared/services/feature-flags/feature-flags"
import type { FeatureFlagsAndPayloads, FeatureFlagsSettings, IFeatureFlagsProvider } from "./providers/IFeatureFlagsProvider"

mock.module("../telemetry", () => ({
	telemetryService: { capture: () => undefined },
}))

type PendingPoll = {
	distinctId?: string
	resolve: (value: FeatureFlagsAndPayloads) => void
	reject: (error: Error) => void
}

class DeferredFeatureFlagsProvider implements IFeatureFlagsProvider {
	readonly pending: PendingPoll[] = []

	getAllFlagsAndPayloads(options: { distinctId?: string }): Promise<FeatureFlagsAndPayloads | undefined> {
		return new Promise((resolve, reject) => {
			this.pending.push({ distinctId: options.distinctId, resolve, reject })
		})
	}

	isEnabled(): boolean {
		return true
	}

	getSettings(): FeatureFlagsSettings {
		return { enabled: true }
	}

	async dispose(): Promise<void> {}
}

describe("FeatureFlagsService", () => {
	it("reads the stage from the variant and copy from the payload", async () => {
		const { FeatureFlagsService } = await import("./FeatureFlagsService")
		const provider = new DeferredFeatureFlagsProvider()
		const service = new FeatureFlagsService(provider)
		const poll = service.poll(null)
		provider.pending[0].resolve({
			featureFlags: { [FeatureFlag.CLINE_PROVIDER_STAGE]: "removed" },
			featureFlagPayloads: {
				[FeatureFlag.CLINE_PROVIDER_STAGE]: { title: "Retired", supportUrl: "https://example.com/support" },
			},
		})
		await poll
		expect(service.getClineProviderStage()).toMatchObject({ stage: "removed", announcement: { title: "Retired" } })
	})

	it("does not treat a payload as an enabled flag", async () => {
		const { FeatureFlagsService } = await import("./FeatureFlagsService")
		const provider = new DeferredFeatureFlagsProvider()
		const service = new FeatureFlagsService(provider)
		const poll = service.poll(null)
		provider.pending[0].resolve({
			featureFlags: { [FeatureFlag.CLINE_PROVIDER_STAGE]: false },
			featureFlagPayloads: { [FeatureFlag.CLINE_PROVIDER_STAGE]: { title: "Retired" } },
		})
		await poll
		expect(service.getClineProviderStage()).toBeUndefined()
	})

	it("keeps the last good stage when a later fetch fails", async () => {
		const { FeatureFlagsService } = await import("./FeatureFlagsService")
		const provider = new DeferredFeatureFlagsProvider()
		const service = new FeatureFlagsService(provider)
		const first = service.poll(null)
		provider.pending[0].resolve({ featureFlags: { [FeatureFlag.CLINE_PROVIDER_STAGE]: "removed" } })
		await first

		const second = service.poll("account-123")
		provider.pending[1].reject(new Error("network down"))
		await expect(second).rejects.toThrow("network down")
		expect(service.getClineProviderStage()?.stage).toBe("removed")
	})

	it("keeps the authenticated result when an older anonymous poll resolves last", async () => {
		const { FeatureFlagsService } = await import("./FeatureFlagsService")
		const provider = new DeferredFeatureFlagsProvider()
		const service = new FeatureFlagsService(provider)

		const anonymousPoll = service.poll(null)
		const authenticatedPoll = service.poll("account-123")

		expect(provider.pending.map((request) => request.distinctId)).toEqual([undefined, "account-123"])

		provider.pending[1].resolve({ featureFlags: { [FeatureFlag.CLOUD_SESSIONS]: true } })
		await authenticatedPoll
		expect(service.getBooleanFlagEnabled(FeatureFlag.CLOUD_SESSIONS)).toBe(true)

		provider.pending[0].resolve({ featureFlags: { [FeatureFlag.CLOUD_SESSIONS]: false } })
		await anonymousPoll
		expect(service.getBooleanFlagEnabled(FeatureFlag.CLOUD_SESSIONS)).toBe(true)
	})
})
