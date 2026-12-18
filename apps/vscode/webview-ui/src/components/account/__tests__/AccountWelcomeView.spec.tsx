import { render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import { useExtensionState } from "@/context/ExtensionStateContext"
import { AccountWelcomeView } from "../AccountWelcomeView"

vi.mock("@/context/ExtensionStateContext", () => ({ useExtensionState: vi.fn() }))
vi.mock("@/context/ClineAuthContext", () => ({
	useClineSignIn: () => ({ isLoginLoading: false, authStatusMessage: null, handleSignIn: vi.fn() }),
}))
vi.mock("../ClinePassCard", () => ({ ClinePassWelcomeCallout: () => null }))

function renderWith(stage?: "paused") {
	vi.mocked(useExtensionState).mockReturnValue({
		clineProviderStage: stage && { stage },
		environment: "production",
	} as never)
	render(<AccountWelcomeView />)
}

describe("AccountWelcomeView", () => {
	it("offers sign-up when the flag is off", () => {
		renderWith()
		expect(screen.getByText("Sign up with Cline")).toBeInTheDocument()
	})

	it("offers only sign-in once sign-ups are paused", () => {
		renderWith("paused")
		expect(screen.getByText("Sign in to Cline")).toBeInTheDocument()
		expect(screen.queryByText(/sign up/i)).not.toBeInTheDocument()
	})
})
