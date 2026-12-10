import type { LocalModelPullProgress } from "@cline/shared"
import type { EmptyRequest, String as ProtoString } from "@shared/proto/cline/common"
import { Logger } from "@/shared/services/Logger"
import { getRequestRegistry, type StreamingResponseHandler } from "../grpc-handler"
import type { Controller } from "../index"

const activeSubscriptions = new Set<StreamingResponseHandler<ProtoString>>()

/**
 * Subscribe to the progress of local model downloads. Downloads outlive the
 * settings view that started them, so progress goes to every open view.
 */
export async function subscribeToLocalModelPulls(
	_controller: Controller,
	_request: EmptyRequest,
	responseStream: StreamingResponseHandler<ProtoString>,
	requestId?: string,
): Promise<void> {
	activeSubscriptions.add(responseStream)
	if (requestId) {
		getRequestRegistry().registerRequest(
			requestId,
			() => activeSubscriptions.delete(responseStream),
			{ type: "local_model_pulls_subscription" },
			responseStream,
		)
	}
}

export function sendLocalModelPullProgress(progress: LocalModelPullProgress): void {
	const event: ProtoString = { value: JSON.stringify(progress) }
	for (const responseStream of activeSubscriptions) {
		responseStream(event, false).catch((error) => {
			Logger.error("Error sending local model download progress:", error)
			activeSubscriptions.delete(responseStream)
		})
	}
}
