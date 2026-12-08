import type { Controller } from "@core/controller"
import { UpdateTaskTitleRequest } from "@shared/proto/cline/task"
import { describe, expect, it, vi } from "vitest"
import { updateTaskTitle } from "./updateTaskTitle"

describe("updateTaskTitle", () => {
	it("delegates a valid title update to the controller", async () => {
		const controller = { updateTaskTitle: vi.fn().mockResolvedValue(undefined) } as unknown as Controller
		await updateTaskTitle(controller, UpdateTaskTitleRequest.create({ taskId: "task-1", title: "Release checks" }))
		expect(controller.updateTaskTitle).toHaveBeenCalledWith("task-1", "Release checks")
	})

	it.each([
		{ taskId: "", title: "Release checks" },
		{ taskId: "task-1", title: "   " },
	])("rejects an invalid request without touching history", async (request) => {
		const controller = { updateTaskTitle: vi.fn() } as unknown as Controller
		await updateTaskTitle(controller, UpdateTaskTitleRequest.create(request))
		expect(controller.updateTaskTitle).not.toHaveBeenCalled()
	})
})
