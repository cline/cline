import type { ApiConfiguration } from "@shared/api"
import type { ClineProviderStage } from "@shared/cline-provider-stage"
import { fireEvent, render, screen } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { useExtensionState } from "@/context/ExtensionStateContext"
import ClineProviderStageNotice, { clearClineProviderStageDismissalsForTesting } from "../ClineProviderStageNotice"

vi.mock("@/context/ExtensionStateContext", () => ({ useExtensionState: vi.fn() }))

const announcement = {
	title: "Cline provider is retiring on January 1, 2099",
	message: "Custom copy from PostHog.",
	supportUrl: "https://example.com/support",
}
const navigateToSettings = vi.fn()

function configure(
	apiConfiguration?: Partial<ApiConfiguration>,
	clineProviderStage: ClineProviderStage | null = { stage: "warning", announcement },
) {
	vi.mocked(useExtensionState).mockReturnValue({
		apiConfiguration,
		clineProviderStage: clineProviderStage ?? undefined,
		navigateToSettings,
	} as unknown as ReturnType<typeof useExtensionState>)
}

beforeEach(() => {
	vi.clearAllMocks()
	clearClineProviderStageDismissalsForTesting()
})

describe("ClineProviderStageNotice", () => {
	it.each([
		["the flag is off", null],
		["sign-ups are paused", { stage: "paused" } as const],
	])("shows no popup when %s", (_, stage) => {
		configure({ actModeApiProvider: "cline" }, stage)
		render(<ClineProviderStageNotice />)
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
	})

	it.each([
		["plan", "cline"],
		["act", "cline-pass"],
	] as const)("shows PostHog copy when %s mode uses %s", (mode, provider) => {
		configure({ planModeApiProvider: "anthropic", actModeApiProvider: "anthropic", [`${mode}ModeApiProvider`]: provider })
		render(<ClineProviderStageNotice />)
		expect(screen.getByRole("dialog")).toHaveAccessibleName(announcement.title)
		expect(screen.getByText(announcement.message)).toBeInTheDocument()
		expect(screen.getByRole("link", { name: "Billing and migration support" })).toHaveAttribute(
			"href",
			announcement.supportUrl,
		)
	})

	it.each([
		["warning", "Cline provider is retiring", /keep using your Cline account/],
		["removed", "Cline provider has been retired", /To start new tasks, choose another provider/],
	] as const)("uses default %s copy without a payload", (stage, title, message) => {
		configure({ actModeApiProvider: "cline" }, { stage })
		render(<ClineProviderStageNotice />)
		expect(screen.getByRole("dialog")).toHaveAccessibleName(title)
		expect(screen.getByText(message)).toBeInTheDocument()
		expect(screen.queryByRole("link")).not.toBeInTheDocument()
	})

	it("does not notify users who are not on a Cline provider", () => {
		configure({ planModeApiProvider: "anthropic", actModeApiProvider: "openai" })
		render(<ClineProviderStageNotice />)
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
	})

	it("opens provider settings and closes", () => {
		configure({ planModeApiProvider: "cline", actModeApiProvider: "cline-pass" })
		render(<ClineProviderStageNotice />)
		fireEvent.click(screen.getByRole("button", { name: "Configure another provider" }))
		expect(navigateToSettings).toHaveBeenCalledWith("api-config")
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
	})

	it.each(["warning", "removed"] as const)("shows at most once per launch in the %s stage", (stage) => {
		configure({ actModeApiProvider: "cline" }, { stage })
		const { rerender } = render(<ClineProviderStageNotice />)
		fireEvent.click(screen.getByRole("button", { name: "Close" }))
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument()

		configure({ actModeApiProvider: "anthropic" }, { stage })
		rerender(<ClineProviderStageNotice />)
		configure({ actModeApiProvider: "cline" }, { stage })
		rerender(<ClineProviderStageNotice />)
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
	})
})
