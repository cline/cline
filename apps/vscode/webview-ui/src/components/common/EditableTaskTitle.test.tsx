import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { EditableTaskTitle } from "./EditableTaskTitle"

const mocks = vi.hoisted(() => ({ updateTaskTitle: vi.fn() }))

vi.mock("@/services/grpc-client", () => ({
	TaskServiceClient: { updateTaskTitle: mocks.updateTaskTitle },
}))

describe("EditableTaskTitle", () => {
	beforeEach(() => {
		vi.clearAllMocks()
		mocks.updateTaskTitle.mockResolvedValue({})
	})

	it("shows a custom title and falls back to the original prompt", () => {
		const { rerender } = render(<EditableTaskTitle customTitle="Release checks" task="Original prompt" taskId="task-1" />)
		expect(screen.getByText("Release checks")).toBeInTheDocument()
		expect(screen.queryByText("Original prompt")).not.toBeInTheDocument()

		rerender(<EditableTaskTitle customTitle="   " task="Original prompt" taskId="task-1" />)
		expect(screen.getByText("Original prompt")).toBeInTheDocument()
	})

	it("saves a trimmed title without changing the original prompt", async () => {
		const onSaved = vi.fn()
		render(<EditableTaskTitle customTitle="Old title" onSaved={onSaved} task="Original prompt" taskId="task-1" />)
		fireEvent.click(screen.getByRole("button", { name: "Rename task" }))
		const input = screen.getByRole("textbox", { name: "Task title" })
		fireEvent.change(input, { target: { value: "  Release checks  " } })
		fireEvent.click(screen.getByRole("button", { name: "Save task title" }))

		await waitFor(() =>
			expect(mocks.updateTaskTitle).toHaveBeenCalledWith(
				expect.objectContaining({ taskId: "task-1", title: "Release checks" }),
			),
		)
		expect(onSaved).toHaveBeenCalledWith("Release checks")
		await waitFor(() => expect(screen.queryByRole("textbox", { name: "Task title" })).not.toBeInTheDocument())
	})

	it("rejects a blank title and lets Escape cancel editing", () => {
		render(<EditableTaskTitle customTitle="Old title" task="Original prompt" taskId="task-1" />)
		fireEvent.click(screen.getByRole("button", { name: "Rename task" }))
		const input = screen.getByRole("textbox", { name: "Task title" })
		fireEvent.change(input, { target: { value: "   " } })
		expect(screen.getByRole("button", { name: "Save task title" })).toBeDisabled()
		const form = input.closest("form")
		expect(form).not.toBeNull()
		fireEvent.submit(form as HTMLFormElement)
		expect(mocks.updateTaskTitle).not.toHaveBeenCalled()

		fireEvent.keyDown(input, { key: "Escape" })
		expect(screen.getByText("Old title")).toBeInTheDocument()
		expect(screen.queryByRole("textbox", { name: "Task title" })).not.toBeInTheDocument()
	})

	it("keeps the editor open and reports an error when saving fails", async () => {
		mocks.updateTaskTitle.mockRejectedValue(new Error("unavailable"))
		render(<EditableTaskTitle task="Original prompt" taskId="task-1" />)
		fireEvent.click(screen.getByRole("button", { name: "Rename task" }))
		fireEvent.click(screen.getByRole("button", { name: "Save task title" }))

		expect(await screen.findByRole("alert")).toHaveTextContent("Could not save the title")
		expect(screen.getByRole("textbox", { name: "Task title" })).toBeInTheDocument()
	})
})
