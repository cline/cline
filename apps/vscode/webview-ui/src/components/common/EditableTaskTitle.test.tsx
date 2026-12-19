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
		fireEvent.submit(input.closest("form") as HTMLFormElement)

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
		const form = input.closest("form")
		expect(form).not.toBeNull()
		fireEvent.submit(form as HTMLFormElement)
		expect(mocks.updateTaskTitle).not.toHaveBeenCalled()
		expect(screen.getByRole("textbox", { name: "Task title" })).toBeInTheDocument()

		fireEvent.keyDown(input, { key: "Escape" })
		expect(screen.getByText("Old title")).toBeInTheDocument()
		expect(screen.queryByRole("textbox", { name: "Task title" })).not.toBeInTheDocument()
	})

	it("selects the whole title when editing starts", () => {
		render(<EditableTaskTitle customTitle="Old title" task="Original prompt" taskId="task-1" />)
		fireEvent.click(screen.getByRole("button", { name: "Rename task" }))
		const input = screen.getByRole("textbox", { name: "Task title" }) as HTMLInputElement
		expect(input).toHaveFocus()
		expect(input.value).toBe("Old title")
		expect([input.selectionStart, input.selectionEnd]).toEqual([0, "Old title".length])
	})

	it("saves when the field loses focus", async () => {
		render(<EditableTaskTitle task="Original prompt" taskId="task-1" />)
		fireEvent.click(screen.getByRole("button", { name: "Rename task" }))
		const input = screen.getByRole("textbox", { name: "Task title" })
		fireEvent.change(input, { target: { value: "Release checks" } })
		fireEvent.blur(input)

		await waitFor(() =>
			expect(mocks.updateTaskTitle).toHaveBeenCalledWith(
				expect.objectContaining({ taskId: "task-1", title: "Release checks" }),
			),
		)
		await waitFor(() => expect(screen.queryByRole("textbox", { name: "Task title" })).not.toBeInTheDocument())
	})

	it("closes without saving when the title is unchanged or left blank", () => {
		render(<EditableTaskTitle customTitle="Old title" task="Original prompt" taskId="task-1" />)
		fireEvent.click(screen.getByRole("button", { name: "Rename task" }))
		fireEvent.submit(screen.getByRole("textbox", { name: "Task title" }).closest("form") as HTMLFormElement)
		expect(screen.queryByRole("textbox", { name: "Task title" })).not.toBeInTheDocument()

		fireEvent.click(screen.getByRole("button", { name: "Rename task" }))
		const input = screen.getByRole("textbox", { name: "Task title" })
		fireEvent.change(input, { target: { value: "  " } })
		fireEvent.blur(input)
		expect(mocks.updateTaskTitle).not.toHaveBeenCalled()
		expect(screen.getByText("Old title")).toBeInTheDocument()
	})

	it("keeps Enter on the rename button away from a parent that toggles on it", () => {
		const onParentKeyDown = vi.fn()
		render(
			<div onKeyDown={onParentKeyDown}>
				<EditableTaskTitle task="Original prompt" taskId="task-1" />
			</div>,
		)
		fireEvent.keyDown(screen.getByRole("button", { name: "Rename task" }), { key: "Enter" })
		expect(onParentKeyDown).not.toHaveBeenCalled()
	})

	it("keeps the editor open and reports an error when saving fails", async () => {
		mocks.updateTaskTitle.mockRejectedValue(new Error("unavailable"))
		render(<EditableTaskTitle task="Original prompt" taskId="task-1" />)
		fireEvent.click(screen.getByRole("button", { name: "Rename task" }))
		const input = screen.getByRole("textbox", { name: "Task title" })
		fireEvent.change(input, { target: { value: "Release checks" } })
		fireEvent.submit(input.closest("form") as HTMLFormElement)

		expect(await screen.findByRole("alert")).toHaveTextContent("Could not save the title")
		expect(screen.getByRole("textbox", { name: "Task title" })).toBeInTheDocument()
	})
})
