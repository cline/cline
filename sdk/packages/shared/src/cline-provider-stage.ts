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
	const state: ClineProviderStage = {
		stage: STAGES.find((value) => value === variant) ?? "paused",
	};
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
 * touches this function. Shared by the CLI, the VS Code extension and the
 * desktop app; each keeps only its own flag name and copy.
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
