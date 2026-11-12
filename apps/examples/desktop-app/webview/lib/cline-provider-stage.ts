export const CLINE_PROVIDER_STAGE_FLAG = "code-cline-provider-stage";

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

export function isClineManagedProvider(provider: string | undefined): boolean {
	return provider === "cline" || provider === "cline-pass";
}

/** variant: the PostHog flag value. Any truthy unknown variant falls back to "paused". */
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

export const CLINE_PROVIDER_REMOVED_MESSAGE =
	"Cline provider has been retired. Configure another provider in Settings → Providers before starting or resuming a task. Your saved settings and conversations have not been changed.";

export class ClineProviderRemovedError extends Error {
	constructor() {
		super(CLINE_PROVIDER_REMOVED_MESSAGE);
		this.name = "ClineProviderRemovedError";
	}
}

export function assertClineProviderAvailable(
	state: ClineProviderStage | undefined,
	providerId: string | undefined,
): void {
	if (state?.stage === "removed" && isClineManagedProvider(providerId)) {
		throw new ClineProviderRemovedError();
	}
}
