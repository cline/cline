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

/** The day Cline credits and ClinePass end, as users read it. */
export const CLINE_PROVIDER_END_DATE = "January 15, 2027";
export const CLINE_PROVIDER_ANNOUNCEMENT_URL = "https://cline.bot/announcement";

export const CLINE_PROVIDER_REFUNDS_URL =
	"https://app.cline.bot/refund-request";

/** Shown where the Add / Buy Credits buttons were. */
export const CLINE_CREDIT_PURCHASES_ENDED = "Credit purchases have ended.";
export const CLINE_PASS_CLOSED =
	"ClinePass is no longer accepting new subscribers.";

type NoticeStage = "warning" | "removed";

/**
 * "Cline credits and ClinePass end on …" (warning) or "… ended on …" (removed).
 * With `state`, the PostHog payload title wins when it is for this stage, so
 * every message names the same date as the notice.
 */
export function clineProviderStageTitle(
	stage: NoticeStage,
	state?: ClineProviderStage,
): string {
	const title = state?.stage === stage ? state.announcement?.title : undefined;
	// Drop end punctuation with a loop: a regex such as /[.!?]+$/ is slow on
	// long runs of "!" (CodeQL js/polynomial-redos).
	let end = title?.length ?? 0;
	while (end > 0 && ".!?".includes(title?.[end - 1] ?? "")) end--;
	return (
		title?.slice(0, end) ||
		`Cline credits and ClinePass ${stage === "removed" ? "ended" : "end"} on ${CLINE_PROVIDER_END_DATE}`
	);
}

export interface ClineProviderStageNotice {
	stage: NoticeStage;
	title: string;
	message: string;
	announcementUrl: string;
	refundsUrl: string;
}

/**
 * The retirement notice for the warning and removed stages, or undefined when
 * no notice applies. The PostHog payload overrides the title, the message and
 * the announcement link (`supportUrl`). `work` is the app's word for a user's
 * history.
 */
export function clineProviderStageNotice(
	state: ClineProviderStage | undefined,
	work: "tasks" | "conversations",
): ClineProviderStageNotice | undefined {
	if (!state || !clineProviderCapabilities(state).showNotice) return undefined;
	const stage: NoticeStage = state.stage === "removed" ? "removed" : "warning";
	const announcementUrl =
		state.announcement?.supportUrl ?? CLINE_PROVIDER_ANNOUNCEMENT_URL;
	const local = work === "conversations" ? "conversations and projects" : work;
	return {
		stage,
		title: state.announcement?.title ?? clineProviderStageTitle(stage),
		// The warning names the announcement URL inline; apps render it as a link.
		message:
			state.announcement?.message ??
			(stage === "removed"
				? `Choose another provider or a local model to continue. Your ${work} and settings are not affected. Thank you for building with us.`
				: `Thank you for supporting Cline over the years. The Cline team is onto a new journey; read full announcement and timeline here: ${announcementUrl}\n\nYou can keep using your Cline account until ${CLINE_PROVIDER_END_DATE}. To continue afterward, choose another provider. Your local ${local} will stay available.`),
		announcementUrl,
		refundsUrl: CLINE_PROVIDER_REFUNDS_URL,
	};
}
