import { isClineProvider } from "@cline/shared";
import type { CliMigrationNotice } from "../kanban-migration/notice";
import {
	CLINE_PROVIDER_STAGE_FLAG,
	getCliFeatureFlagsService,
} from "./feature-flags";

const STAGES = ["paused", "warning", "removed"] as const;

export interface ClineProviderStage {
	stage: (typeof STAGES)[number];
	/** Notice copy from the PostHog variant payload. Missing fields use built-in defaults. */
	announcement?: {
		title?: string;
		message?: string;
		supportUrl?: string;
	};
}

/** variant: the PostHog flag value. Any truthy unknown variant pauses sign-ups only. */
export function resolveClineProviderStage(
	variant: unknown,
	payload?: unknown,
): ClineProviderStage | undefined {
	if (!variant) return undefined;
	const stage = STAGES.find((value) => value === variant) ?? "paused";
	const state: ClineProviderStage = { stage };
	let data: unknown = payload;
	try {
		data = typeof payload === "string" ? JSON.parse(payload) : payload;
	} catch {
		return state;
	}
	if (!data || typeof data !== "object") return state;
	// Validate each field alone so one bad field does not hide the others.
	const { title, message, supportUrl } = data as Record<string, unknown>;
	const announcement: NonNullable<ClineProviderStage["announcement"]> = {};
	if (typeof title === "string" && title.trim()) {
		announcement.title = title.trim();
	}
	if (typeof message === "string" && message.trim()) {
		announcement.message = message.trim();
	}
	if (typeof supportUrl === "string" && URL.canParse(supportUrl)) {
		const url = new URL(supportUrl);
		if (url.protocol === "https:" && !url.username && !url.password) {
			announcement.supportUrl = url.href;
		}
	}
	if (Object.keys(announcement).length) state.announcement = announcement;
	return state;
}

/**
 * What each Cline provider stage allows. Call sites read these named
 * capabilities instead of comparing stage strings, so changing a stage only
 * touches this function.
 */
export function clineProviderCapabilities(
	state: ClineProviderStage | undefined,
) {
	const stage = state?.stage;
	return {
		/** New Cline accounts, ClinePass promos and Cline-first onboarding. */
		canSignUp: !stage,
		/** Credit purchases and new organizations. */
		canPurchase: !stage,
		/** New Cloud tasks. */
		canStartCloud: !stage,
		/** The retirement notice for users on a Cline provider. */
		showNotice: stage === "warning" || stage === "removed",
		/** Cline providers in lists, onboarding sign-in and new or resumed tasks. */
		canUseClineProvider: stage !== "removed",
		/** Desktop connectors. */
		canUseConnectors: stage !== "removed",
	};
}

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
