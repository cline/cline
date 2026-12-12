import { act, fireEvent, render, screen } from "@testing-library/react"
import type { ReactNode } from "react"
import { expect, it, vi } from "vitest"
import HistoryView from "./HistoryView"

const { getTaskHistory, toggleTaskFavorite } = vi.hoisted(() => ({
	getTaskHistory: vi.fn(),
	toggleTaskFavorite: vi.fn(),
}))

vi.mock("@/context/ExtensionStateContext", () => ({
	useExtensionState: () => ({ taskHistory: [], totalTasksSize: 0 }),
}))
vi.mock("@/services/grpc-client", () => ({ TaskServiceClient: { getTaskHistory, toggleTaskFavorite } }))
vi.mock("@/hooks/useUsageCostVisibility", () => ({ useUsageCostVisibility: () => () => false }))
vi.mock("@vscode/webview-ui-toolkit/react", () => ({ VSCodeTextField: () => null, VSCodeCheckbox: () => null }))
vi.mock("@/components/ui/select", () => ({
	Select: ({ onValueChange }: { onValueChange: (value: string) => void }) => (
		<button onClick={() => onValueChange("favoritesOnly")} type="button">
			Favorites Only
		</button>
	),
	SelectContent: () => null,
	SelectItem: () => null,
	SelectTrigger: () => null,
}))
vi.mock("react-virtuoso", () => ({
	GroupedVirtuoso: ({ groupCounts, itemContent }: { groupCounts: number[]; itemContent: (index: number) => ReactNode }) =>
		groupCounts.length ? itemContent(0) : null,
}))

it("keeps unfiltered history visible when a pending unfavorite finishes after leaving Favorites Only", async () => {
	let finish!: () => void
	toggleTaskFavorite.mockReturnValue(
		new Promise<void>((resolve) => {
			finish = resolve
		}),
	)
	let favorite = true
	const task = { id: "1", task: "Notes", ts: 1 }
	getTaskHistory.mockImplementation(async ({ favoritesOnly }) => ({
		tasks: favoritesOnly && !favorite ? [] : [{ ...task, isFavorited: favorite }],
		hasMore: false,
	}))

	render(<HistoryView onDone={vi.fn()} />)
	await screen.findByText("Notes")
	fireEvent.click(screen.getByText("Favorites Only"))
	fireEvent.click(await screen.findByLabelText("Remove from favorites"))
	fireEvent.click(screen.getByText("Favorites Only"))
	await screen.findByText("Notes")
	expect(toggleTaskFavorite).toHaveBeenCalledTimes(1)

	await act(async () => {
		favorite = false
		finish()
	})
	expect(screen.getByText("Notes")).toBeInTheDocument()
	expect(screen.getByLabelText("Add to favorites")).toBeInTheDocument()
})
