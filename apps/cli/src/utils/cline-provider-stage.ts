import {
	type ClineProviderStage,
	clineProviderCapabilities,
	isClineProvider,
	resolveClineProviderStage,
} from "@cline/shared";
import type { CliMigrationNotice } from "../kanban-migration/notice";
import {
	CLINE_PROVIDER_STAGE_FLAG,
	getCliFeatureFlagsService,
} from "./feature-flags";

export {
	type ClineProviderStage,
	clineProviderCapabilities,
	resolveClineProviderStage,
} from "@cline/shared";

export function getClineProviderStage(
	service = getCliFeatureFlagsService(),
): ClineProviderStage | undefined {
	// Read the variant separately: a JSON payload must never enable a false flag.
	const flags = service.getCacheSnapshot().flagsPayload;
	return resolveClineProviderStage(
		flags?.featureFlags?.[CLINE_PROVIDER_STAGE_FLAG],
		flags?.featureFlagPayloads?.[CLINE_PROVIDER_STAGE_FLAG],
	);
}

/** Capabilities for the cached CLI stage; see clineProviderCapabilities. */
export function getClineProviderCapabilities(stage = getClineProviderStage()) {
	return clineProviderCapabilities(stage);
}

export const CLINE_PROVIDER_REMOVED_MESSAGE =
	"Cline provider has been retired. Configure another provider with `cline auth` (or /settings in the interactive CLI) before starting or resuming a task. Your saved settings and conversations have not been changed.";

export class ClineProviderRemovedError extends Error {
	constructor() {
		super(CLINE_PROVIDER_REMOVED_MESSAGE);
		this.name = "ClineProviderRemovedError";
	}
}

/** True once the provider stage reaches "removed" and the provider is Cline-managed. */
export function isClineProviderRemoved(
	providerId: string | undefined,
	stage = getClineProviderStage(),
): boolean {
	return (
		!clineProviderCapabilities(stage).canUseClineProvider &&
		isClineProvider(providerId ?? "")
	);
}

export function assertClineProviderAvailable(
	providerId: string | undefined,
): void {
	if (isClineProviderRemoved(providerId)) {
		throw new ClineProviderRemovedError();
	}
}

const DEFAULT_COPY = {
	warning: {
		title: "Cline provider is retiring",
		message:
			"Thank you for supporting Cline over the years. You can keep using your Cline account for now. To continue afterward, choose another provider with /settings or `cline auth`. Your conversations stay available.",
	},
	removed: {
		title: "Cline provider has been retired",
		message:
			"Thank you for supporting Cline over the years. To start new tasks, choose another provider with /settings or `cline auth`. Your saved settings and conversations stay available.",
	},
};

/** The notice for a Cline-managed provider in the warning or removed stage. */
export function getClineProviderStageNotice(
	providerId: string,
	stage = getClineProviderStage(),
): CliMigrationNotice | undefined {
	if (!isClineProvider(providerId)) return undefined;
	if (!stage || !clineProviderCapabilities(stage).showNotice) {
		return undefined;
	}
	const copy = DEFAULT_COPY[stage.stage === "removed" ? "removed" : "warning"];
	return {
		id: `cline-cli-cline-provider-${stage.stage}`,
		title: stage.announcement?.title ?? copy.title,
		body: stage.announcement?.message ?? copy.message,
		url: stage.announcement?.supportUrl,
		openLabel: "Billing and migration support",
		anyView: true,
		configureProvider: true,
	};
}
