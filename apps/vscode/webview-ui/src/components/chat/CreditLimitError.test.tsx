import { act, fireEvent, render, screen } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import CreditLimitError from "./CreditLimitError"

vi.mock("@/context/ClineAuthContext", () => ({
	useClineAuth: () => ({ activeOrganization: undefined }),
}))

const navigateToSettings = vi.hoisted(() => vi.fn())
const extensionState = vi.hoisted(() => ({
	clineProviderStage: undefined as { stage: string } | undefined,
	navigateToSettings,
}))
vi.mock("@/context/ExtensionStateContext", () => ({ useExtensionState: () => extensionState }))

vi.mock("@/services/grpc-client", () => ({
	AccountServiceClient: {
		getRedirectUrl: vi.fn().mockResolvedValue({ value: "https://example.com/callback" }),
	},
}))

describe("CreditLimitError", () => {
	beforeEach(() => {
		extensionState.clineProviderStage = undefined
	})

	it("offers Buy Credits only before a Cline provider stage", () => {
		const { rerender } = render(<CreditLimitError currentBalance={0} message="Out of credits" />)
		expect(screen.getByText("Buy Credits")).toBeInTheDocument()
		expect(screen.queryByText("Open settings")).not.toBeInTheDocument()

		extensionState.clineProviderStage = { stage: "paused" }
		rerender(<CreditLimitError currentBalance={0} message="Out of credits" />)
		expect(screen.queryByText("Buy Credits")).not.toBeInTheDocument()
		expect(screen.getByText("Credit purchases have ended. Choose another provider to continue.")).toBeInTheDocument()
		fireEvent.click(screen.getByText("Open settings"))
		expect(navigateToSettings).toHaveBeenCalledWith("api-config")
		expect(screen.getByText("Retry Request")).toBeInTheDocument()
	})

	it("uses the shared recovery handler when Retry Request is clicked", async () => {
		const retryFailedRequest = vi.fn().mockResolvedValue(true)
		render(<CreditLimitError currentBalance={0} message="Out of credits" retryFailedRequest={retryFailedRequest} />)

		await act(async () => {
			fireEvent.click(screen.getByText("Retry Request"))
			await Promise.resolve()
		})

		expect(retryFailedRequest).toHaveBeenCalledTimes(1)
	})
})
