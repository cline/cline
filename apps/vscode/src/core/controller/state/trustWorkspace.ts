import { Empty, type StringRequest } from "@shared/proto/cline/common"
import type { Controller } from "../index"

/**
 * Records that the user trusts the folder the trust prompt showed, so the chat can replace it.
 */
export async function trustWorkspace(controller: Controller, request: StringRequest): Promise<Empty> {
	await controller.trustCurrentWorkspace(request.value)
	return Empty.create({})
}
