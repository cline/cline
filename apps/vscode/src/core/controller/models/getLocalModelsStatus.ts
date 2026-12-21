import { getLocalModelsStatus as readLocalModelsStatus } from "@cline/core"
import { isLocalRuntime } from "@cline/shared"
import { String as ProtoString, type StringRequest } from "@shared/proto/cline/common"
import type { Controller } from ".."

/**
 * Reports this machine's hardware, whether Ollama and LM Studio are installed
 * and running, and the requested runtime's downloaded and loaded models.
 * @returns A JSON `LocalModelsStatus`
 */
export async function getLocalModelsStatus(_controller: Controller, request: StringRequest): Promise<ProtoString> {
	const status = await readLocalModelsStatus(isLocalRuntime(request.value) ? request.value : undefined)
	return ProtoString.create({ value: JSON.stringify(status) })
}
