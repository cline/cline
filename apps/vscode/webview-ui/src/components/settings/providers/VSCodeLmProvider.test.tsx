import { fireEvent, render, screen } from "@testing-library/react"
import type { ReactNode } from "react"
import { expect, it, vi } from "vitest"
import { VSCodeLmProvider } from "./VSCodeLmProvider"

const commitSelection = vi.fn().mockResolvedValue(undefined)
const model = { vendor: "aitk-foundry", family: "aitk", version: "1", id: "org/a" }

vi.mock("@/context/ExtensionStateContext", () => ({ useExtensionState: () => ({ apiConfiguration: {} }) }))
vi.mock("@/hooks/useProviderConfig", () => ({ useProviderConfig: () => ({ commitSelection }) }))
vi.mock("@/services/grpc-client", () => ({
	ModelsServiceClient: {
		getVsCodeLmModels: async () => ({
			models: [
				model,
				{ ...model },
				{ ...model, id: "org/b" },
				{ ...model, version: "2" },
				{ vendor: "copilot", family: "gpt" },
			],
		}),
	},
}))
vi.mock("../utils/useApiConfigurationHandlers", () => ({
	useApiConfigurationHandlers: () => ({ handleModeFieldChange: async () => {} }),
}))
vi.mock("../utils/providerUtils", () => ({ getModeSpecificFields: () => ({}) }))
vi.mock("../ApiOptions", () => ({
	DropdownContainer: ({ children }: { children: ReactNode }) => <div>{children}</div>,
	DROPDOWN_Z_INDEX: 1,
}))
vi.mock("@vscode/webview-ui-toolkit/react", () => ({ VSCodeDropdown: "select", VSCodeOption: "option", VSCodeLink: "a" }))

it("lists each selector once and distinguishes models sharing a vendor and family", async () => {
	render(<VSCodeLmProvider currentMode="act" />)
	await screen.findByText("copilot - gpt")
	expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual([
		"Select a model...",
		"aitk-foundry - aitk (org/a, 1)",
		"aitk-foundry - aitk (org/b, 1)",
		"aitk-foundry - aitk (org/a, 2)",
		"copilot - gpt",
	])
	const modelId = "aitk-foundry/aitk/1/org%2Fb"
	fireEvent.change(screen.getByRole("combobox"), { target: { value: modelId } })
	expect(commitSelection).toHaveBeenCalledWith("act", expect.objectContaining({ modelId }))
})
