import { ProviderConfigResponse, WriteProviderConfigRequest } from "@/shared/proto/cline/models"
import {
	type ProviderCatalogController,
	parseModeRequest,
	parseProviderIdRequest,
	toProviderConfigPatch,
	toRedactedProviderConfigResponse,
} from "./providerCatalogShared"

export async function writeProviderConfig(
	controller: ProviderCatalogController,
	request: WriteProviderConfigRequest,
): Promise<ProviderConfigResponse> {
	const providerId = parseProviderIdRequest(request.providerId)
	const store = controller.getProviderConfigStore()
	const patch = toProviderConfigPatch(request.patch)
	const updated =
		request.mode === undefined
			? store.write(providerId, patch)
			: store.write(providerId, patch, parseModeRequest(request.mode))
	return toRedactedProviderConfigResponse(updated, store)
}
