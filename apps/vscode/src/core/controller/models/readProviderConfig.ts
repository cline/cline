import { ProviderConfigResponse, ReadProviderConfigRequest } from "@/shared/proto/cline/models"
import {
	type ProviderCatalogController,
	parseModeRequest,
	parseProviderIdRequest,
	toRedactedProviderConfigResponse,
} from "./providerCatalogShared"

export async function readProviderConfig(
	controller: ProviderCatalogController,
	request: ReadProviderConfigRequest,
): Promise<ProviderConfigResponse> {
	const providerId = parseProviderIdRequest(request.value, "value")
	const store = controller.getProviderConfigStore()
	const config = request.mode === undefined ? store.read(providerId) : store.read(providerId, parseModeRequest(request.mode))
	return toRedactedProviderConfigResponse(config, store)
}
