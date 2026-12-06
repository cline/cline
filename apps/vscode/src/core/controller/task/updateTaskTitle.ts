import { Empty } from "@shared/proto/cline/common"
import { UpdateTaskTitleRequest } from "@shared/proto/cline/task"
import { Logger } from "@/shared/services/Logger"
import { Controller } from "../"

export async function updateTaskTitle(controller: Controller, request: UpdateTaskTitleRequest): Promise<Empty> {
	if (!request.taskId || !request.title.trim()) {
		Logger.error("[updateTaskTitle] Invalid request: taskId and non-empty title are required")
		return Empty.create({})
	}
	try {
		await controller.updateTaskTitle(request.taskId, request.title)
		return Empty.create({})
	} catch (error) {
		Logger.error("Error in updateTaskTitle:", error)
		throw error
	}
}
