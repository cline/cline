const STAGES = ["paused", "warning", "removed"] as const

export interface ClineProviderStage {
	stage: (typeof STAGES)[number]
	/** Popup copy from the PostHog variant payload. Missing fields use built-in defaults. */
	announcement?: {
		title?: string
		message?: string
		supportUrl?: string
	}
}

/** variant: the PostHog flag value. Any truthy unknown variant pauses sign-ups only. */
export function resolveClineProviderStage(variant: unknown, payload: unknown): ClineProviderStage | undefined {
	if (!variant) return undefined
	const stage = STAGES.find((value) => value === variant) ?? "paused"
	const state: ClineProviderStage = { stage }
	let data: unknown = payload
	try {
		data = typeof payload === "string" ? JSON.parse(payload) : payload
	} catch {
		return state
	}
	if (!data || typeof data !== "object") return state
	// Validate each field alone so one bad field does not hide the others.
	const { title, message, supportUrl } = data as Record<string, unknown>
	const announcement: NonNullable<ClineProviderStage["announcement"]> = {}
	if (typeof title === "string" && title.trim()) {
		announcement.title = title.trim()
	}
	if (typeof message === "string" && message.trim()) {
		announcement.message = message.trim()
	}
	if (typeof supportUrl === "string" && URL.canParse(supportUrl)) {
		const url = new URL(supportUrl)
		if (url.protocol === "https:" && !url.username && !url.password) announcement.supportUrl = url.href
	}
	if (Object.keys(announcement).length) state.announcement = announcement
	return state
}

export const CLINE_PROVIDER_REMOVED_MESSAGE =
	"Cline provider has been retired. Configure another provider in Settings → API Configuration before starting or resuming a task. Your saved settings and conversations have not been changed."
