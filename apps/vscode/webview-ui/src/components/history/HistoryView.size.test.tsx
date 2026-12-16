import { act, fireEvent, render, screen } from "@testing-library/react"
import type { InputHTMLAttributes } from "react"
import { afterEach, expect, it, vi } from "vitest"
import HistoryView from "./HistoryView"

const { getTaskHistory, getTotalTasksSize, setTotalTasksSize } = vi.hoisted(() => ({
	getTaskHistory: vi.fn().mockResolvedValue({ tasks: [], hasMore: false }),
	getTotalTasksSize: vi.fn().mockResolvedValue({ value: 1024 }),
	setTotalTasksSize: vi.fn(),
}))

vi.mock("@/context/ExtensionStateContext", () => ({
	useExtensionState: () => ({ taskHistory: [], totalTasksSize: null, setTotalTasksSize }),
}))
vi.mock("@/services/grpc-client", () => ({ TaskServiceClient: { getTaskHistory, getTotalTasksSize } }))
vi.mock("@vscode/webview-ui-toolkit/react", () => ({
	VSCodeTextField: ({ onInput, placeholder }: InputHTMLAttributes<HTMLInputElement>) => (
		<input onInput={onInput} placeholder={placeholder} />
	),
}))
vi.mock("react-virtuoso", () => ({ GroupedVirtuoso: () => null }))

afterEach(() => {
	vi.useRealTimers()
})

it("reschedules the deferred size scan when searching cancels the first timer", async () => {
	vi.useFakeTimers()
	await act(async () => {
		render(<HistoryView onDone={vi.fn()} />)
	})
	await act(() => vi.advanceTimersByTimeAsync(500))
	getTaskHistory.mockImplementationOnce(
		() => new Promise((resolve) => setTimeout(() => resolve({ tasks: [], hasMore: false }), 300)),
	)
	await act(async () => {
		fireEvent.input(screen.getByPlaceholderText("Fuzzy search history..."), { target: { value: "notes" } })
	})
	expect(getTaskHistory).toHaveBeenLastCalledWith(expect.objectContaining({ searchQuery: "notes" }))
	await act(() => vi.advanceTimersByTimeAsync(300))
	expect(getTotalTasksSize).not.toHaveBeenCalled()
	await act(() => vi.advanceTimersByTimeAsync(750))
	expect(getTotalTasksSize).toHaveBeenCalledTimes(1)
	expect(setTotalTasksSize).toHaveBeenCalledWith(1024)
})
