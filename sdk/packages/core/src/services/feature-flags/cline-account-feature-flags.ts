import {
	clineProviderCapabilities,
	type FeatureFlag,
	type FeatureFlagsContext,
	resolveClineProviderStage,
	FeatureFlag as SharedFeatureFlag,
} from "@cline/shared";
import { ProviderSettingsManager } from "../storage/provider-settings-manager";
import { FeatureFlagsService } from "./FeatureFlagsService";

// Shared by connector management and tool execution, including detached hub
// processes where a client's in-memory feature flag service is unavailable.
// Never persist these grants: startup and account changes must fail closed.
let current:
	| {
			accountId: string;
			apiKey: string;
			service: FeatureFlagsService;
			pending?: Promise<void>;
	  }
	| undefined;

function getAccountId(): string | undefined {
	return (
		new ProviderSettingsManager()
			.getProviderSettings("cline")
			?.auth?.accountId?.trim() || undefined
	);
}

/** Evaluate a boolean rollout flag for the persisted Cline account in any host.
 * Grants are cached for one minute; only an explicit boolean flag enables access.
 */
export async function isClineAccountFeatureEnabled(
	flag: FeatureFlag,
): Promise<boolean> {
	return (await readClineAccountFlags())?.[flag] === true;
}

/** Connectors need the beta grant and end in the desktop "removed" provider stage. */
export async function isClineConnectorsEnabled(): Promise<boolean> {
	const flags = await readClineAccountFlags();
	return (
		flags?.[SharedFeatureFlag.CLINE_COMPOSIO_BETA] === true &&
		stageAllowsConnectors(flags)
	);
}

function stageAllowsConnectors(flags: Record<string, unknown>): boolean {
	return clineProviderCapabilities(
		resolveClineProviderStage(
			flags[SharedFeatureFlag.CODE_CLINE_PROVIDER_STAGE],
		),
	).canUseConnectors;
}

/** True only when the flags were read and the stage is exactly "removed".
 * Unavailable flags are false, so destructive cleanup never runs on a failed fetch.
 */
export async function isClineConnectorsRemoved(): Promise<boolean> {
	const flags = await readClineAccountFlags();
	return !!flags && !stageAllowsConnectors(flags);
}

/** The persisted Cline account's flags, or undefined when unavailable. */
async function readClineAccountFlags(): Promise<
	Record<string, unknown> | undefined
> {
	const accountId = getAccountId();
	const apiKey = process.env.TELEMETRY_SERVICE_API_KEY;
	if (!accountId || !apiKey) {
		current = undefined;
		return undefined;
	}
	if (current?.accountId !== accountId || current.apiKey !== apiKey) {
		current = {
			accountId,
			apiKey,
			service: new FeatureFlagsService({
				context: { distinctId: accountId, userId: accountId },
				cacheTtlMs: 60_000,
				provider: {
					enabled: true,
					getSettings: () => ({ enabled: true }),
					dispose: async () => {},
					async getAllFlagsAndPayloads(options: {
						flagKeys?: readonly string[];
						context: FeatureFlagsContext;
					}) {
						// Scope the network client to the poll so account changes and
						// idle runtimes do not leave background client handles behind.
						// Keep the optional PostHog peer out of the SDK import path.
						const { buildClinePostHogClient, PostHogFeatureFlagsProvider } =
							await import("@cline/core/services/feature-flags/posthog");
						const provider = new PostHogFeatureFlagsProvider({
							client: buildClinePostHogClient(apiKey),
							config: {},
						});
						try {
							return await provider.getAllFlagsAndPayloads(options);
						} finally {
							await provider.dispose();
						}
					},
				},
			}),
		};
	}
	const evaluation = current;
	try {
		evaluation.pending ??= evaluation.service.poll().finally(() => {
			evaluation.pending = undefined;
		});
		await evaluation.pending;
		if (current !== evaluation || getAccountId() !== accountId) {
			return undefined;
		}
		return evaluation.service.getCacheSnapshot().flagsPayload?.featureFlags;
	} catch {
		return undefined;
	}
}
