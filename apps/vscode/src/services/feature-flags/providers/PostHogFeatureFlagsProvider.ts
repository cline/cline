import { PostHog } from "posthog-node"
import { getDistinctId } from "@/services/logging/distinctId"
import { fetch } from "@/shared/net"
import { Logger } from "@/shared/services/Logger"
import { posthogConfig } from "../../../shared/services/config/posthog-config"
import type { FeatureFlagsAndPayloads, FeatureFlagsSettings, IFeatureFlagsProvider } from "./IFeatureFlagsProvider"

/**
 * PostHog implementation of the feature flags provider interface
 * Handles PostHog-specific feature flag retrieval
 */
export class PostHogFeatureFlagsProvider implements IFeatureFlagsProvider {
	private client: PostHog
	private settings: FeatureFlagsSettings
	private isSharedClient: boolean

	constructor(sharedClient?: PostHog) {
		this.isSharedClient = !!sharedClient

		// Use shared PostHog client if provided, otherwise create a new one
		if (sharedClient) {
			this.client = sharedClient
		} else {
			// Only create a new client if we have an API key
			if (!posthogConfig.apiKey) {
				throw new Error("PostHog API key is required to create a new client")
			}
			this.client = new PostHog(posthogConfig.apiKey, {
				host: posthogConfig.host,
				fetch: (url, options) => fetch(url, options),
			})
		}

		// Initialize feature flags settings
		this.settings = {
			enabled: true,
			timeout: 5000, // 5 second timeout for feature flag requests
		}
	}

	private get distinctId(): string {
		return getDistinctId()
	}

	async getAllFlagsAndPayloads(options: {
		distinctId?: string
		flagKeys?: string[]
	}): Promise<FeatureFlagsAndPayloads | undefined> {
		if (!this.isEnabled()) {
			return undefined
		}

		const { distinctId = this.distinctId, ...flagOptions } = options
		const result = await this.client.getAllFlagsAndPayloads(distinctId, flagOptions)
		// PostHog reports a failed fetch as empty flags, not an error. Throw so the
		// service keeps the last good flags instead of caching an empty result.
		if (!Object.keys(result?.featureFlags ?? {}).length) {
			throw new Error("Feature flag fetch returned no flags")
		}
		return result
	}

	public isEnabled(): boolean {
		return this.settings.enabled
	}

	public getSettings(): FeatureFlagsSettings {
		return { ...this.settings }
	}

	public async dispose(): Promise<void> {
		// Only shut down the client if it's not shared (we own it)
		if (!this.isSharedClient) {
			try {
				await this.client.shutdown()
			} catch (error) {
				Logger.error("Error shutting down PostHog client:", error)
			}
		}
	}
}
