import { cancelLocalModelPull, clearPublicModelsCatalogCache, LOCAL_RUNTIME_BACKENDS, startLocalModelPull } from "@cline/core"
import { isLocalRuntime, LOCAL_RUNTIMES } from "@cline/shared"
import { Empty } from "@shared/proto/cline/common"
import { LocalModelAction, type UpdateLocalModelRequest } from "@shared/proto/cline/models"
import type { Controller } from ".."
import { sendLocalModelPullProgress } from "./subscribeToLocalModelPulls"

/**
 * Starts a local runtime, or downloads, loads, unloads or deletes one of its
 * models. A download only starts here; its progress arrives through
 * `subscribeToLocalModelPulls`.
 */
export async function updateLocalModel(_controller: Controller, request: UpdateLocalModelRequest): Promise<Empty> {
	const { runtime, model } = request
	if (!isLocalRuntime(runtime)) {
		throw new Error("runtime must be ollama or lmstudio")
	}
	const backend = LOCAL_RUNTIME_BACKENDS[runtime]
	if (request.action === LocalModelAction.START_LOCAL_RUNTIME) {
		if (!backend.isLocal()) {
			throw new Error(`Cline can only start ${LOCAL_RUNTIMES[runtime].name} on this computer.`)
		}
		if (!(await backend.start())) {
			throw new Error(`${LOCAL_RUNTIMES[runtime].name} didn't respond in time. Try opening it yourself.`)
		}
		return Empty.create()
	}
	if (!model) {
		throw new Error("model is required")
	}
	switch (request.action) {
		case LocalModelAction.PULL_LOCAL_MODEL:
			startLocalModelPull(runtime, model, sendLocalModelPullProgress)
			break
		case LocalModelAction.CANCEL_LOCAL_MODEL_PULL:
			cancelLocalModelPull(runtime, model)
			break
		case LocalModelAction.LOAD_LOCAL_MODEL:
			await backend.load(model, request.contextWindow)
			break
		case LocalModelAction.UNLOAD_LOCAL_MODEL:
			await backend.unload(model)
			break
		case LocalModelAction.DELETE_LOCAL_MODEL:
			await backend.delete(model)
			// Model pickers list a cached copy of the runtime's models.
			clearPublicModelsCatalogCache()
			break
		default:
			throw new Error(`Unsupported local model action: ${request.action}`)
	}
	return Empty.create()
}
