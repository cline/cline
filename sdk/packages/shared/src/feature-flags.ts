export const FeatureFlag = {
	/** Enables ClinePass provider/model list exposure in supported clients. */
	CLINE_PASS: "ext-cline-pass",
	/** Enables Cloud sessions in the Cline Code desktop app. */
	CODE_CLOUD_AGENTS: "code-cloud-agents",
	/** Shows the GitHub integration step in the desktop app */
	CODE_ONBOARDING_GITHUB: "code-onboarding-github",
	/** Enables Composio connectors for the signed-in Cline account. */
	CLINE_COMPOSIO_BETA: "CLINE_COMPOSIO_BETA",
	/** Tells new cloud session agents to verify visual changes with computer use. */
	CLOUD_COMPUTER_USE: "cloud-computer-use",
	/** Cline provider stage in the Cline Code desktop app; "removed" turns off connectors. */
	CODE_CLINE_PROVIDER_STAGE: "code-cline-provider-stage",
} as const;

export type KnownFeatureFlag = (typeof FeatureFlag)[keyof typeof FeatureFlag];
export type FeatureFlag = KnownFeatureFlag | (string & {});

export type FeatureFlagJsonValue =
	| string
	| number
	| boolean
	| null
	| { [key: string]: FeatureFlagJsonValue }
	| FeatureFlagJsonValue[];

export type FeatureFlagPayload = FeatureFlagJsonValue;

export type FeatureFlagsAndPayloads = {
	featureFlags?: Record<string, FeatureFlagPayload>;
	featureFlagPayloads?: Record<string, FeatureFlagPayload>;
};

export interface FeatureFlagsContext {
	/** Stable SDK/client/user identifier used by providers that evaluate per identity. */
	distinctId?: string;
	/** Authenticated Cline account/user ID, when available. */
	userId?: string | null;
	/**
	 * Authenticated account email, when available. Providers do not send it anywhere.
	 */
	email?: string | null;
	/** Optional SDK consumer name, e.g. `my-production-app`. */
	clientName?: string;
}

type AssertTrue<T extends true> = T;
type Primitive = string | number | boolean | bigint | symbol | null | undefined;
type HasNonPrimitiveFieldNames<T> = {
	[K in keyof T]-?: Exclude<T[K], Primitive> extends never ? never : K;
}[keyof T];
type HasOnlyPrimitiveFields<T> =
	HasNonPrimitiveFieldNames<T> extends never ? true : false;
export type FeatureFlagsContextPrimitiveValued = AssertTrue<
	HasOnlyPrimitiveFields<FeatureFlagsContext>
>;

export interface FeatureFlagsSettings {
	/** Whether the provider is enabled. */
	enabled: boolean;
	/** Optional timeout in ms for feature flag requests. */
	timeoutMs?: number;
}

export interface IFeatureFlagsProvider {
	getAllFlagsAndPayloads(options: {
		flagKeys?: readonly string[];
		context: FeatureFlagsContext;
	}): Promise<FeatureFlagsAndPayloads | undefined>;
	readonly enabled: boolean;
	getSettings(): FeatureFlagsSettings;
	dispose(): Promise<void>;
}

export const FeatureFlagDefaultValue: Partial<
	Record<FeatureFlag, FeatureFlagPayload | undefined>
> = {
	[FeatureFlag.CLINE_PASS]: false,
	[FeatureFlag.CODE_CLOUD_AGENTS]: false,
	[FeatureFlag.CODE_ONBOARDING_GITHUB]: false,
	[FeatureFlag.CLINE_COMPOSIO_BETA]: false,
	[FeatureFlag.CLOUD_COMPUTER_USE]: false,
};

export const FEATURE_FLAGS: readonly FeatureFlag[] = Object.values(FeatureFlag);
