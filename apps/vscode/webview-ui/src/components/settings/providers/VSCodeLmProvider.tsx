import { EmptyRequest } from "@shared/proto/cline/common"
import type { Mode } from "@shared/storage/types"
import { parseVsCodeLmModelSelector, stringifyVsCodeLmModelSelector } from "@shared/vsCodeSelectorUtils"
import { VSCodeDropdown, VSCodeLink, VSCodeOption } from "@vscode/webview-ui-toolkit/react"
import { useCallback, useEffect, useState } from "react"
import type * as vscodemodels from "vscode"
import { useExtensionState } from "@/context/ExtensionStateContext"
import { useProviderConfig } from "@/hooks/useProviderConfig"
import { ModelsServiceClient } from "@/services/grpc-client"
import { DROPDOWN_Z_INDEX, DropdownContainer } from "../ApiOptions"
import { getModeSpecificFields } from "../utils/providerUtils"
import { useApiConfigurationHandlers } from "../utils/useApiConfigurationHandlers"

interface VSCodeLmProviderProps {
	currentMode: Mode
}

function modelOptions(models: vscodemodels.LanguageModelChatSelector[]) {
	const options = new Map<string, { label: string; detail: string }>()
	const counts = new Map<string, number>()
	for (const model of models) {
		const value = stringifyVsCodeLmModelSelector(model)
		if (!value || options.has(value)) continue
		const label = [model.vendor, model.family].filter(Boolean).join(" - ") || value
		counts.set(label, (counts.get(label) ?? 0) + 1)
		options.set(value, { label, detail: [model.id, model.version].filter(Boolean).join(", ") })
	}
	return Array.from(options, ([value, { label, detail }]) => ({
		value,
		label: (counts.get(label) ?? 0) > 1 && detail ? `${label} (${detail})` : label,
	}))
}

export const VSCodeLmProvider = ({ currentMode }: VSCodeLmProviderProps) => {
	const [vsCodeLmModels, setVsCodeLmModels] = useState<ReturnType<typeof modelOptions>>([])
	const { apiConfiguration } = useExtensionState()
	const { handleModeFieldChange } = useApiConfigurationHandlers()
	const { config, commitSelection } = useProviderConfig("vscode-lm")

	const { vsCodeLmModelSelector } = getModeSpecificFields(apiConfiguration, currentMode)
	const committedSelection = currentMode === "plan" ? config?.planSelection : config?.actSelection
	const selectedModelId = vsCodeLmModelSelector
		? stringifyVsCodeLmModelSelector(vsCodeLmModelSelector)
		: (committedSelection?.modelId ?? "")

	// Fetch VS Code LM models on mount, when the dropdown is focused, and via
	// the explicit refresh link (no interval polling — ENG-2344), so models
	// registered after mount (e.g. Copilot enabled later) are still discovered.
	const requestVsCodeLmModels = useCallback(async () => {
		try {
			const response = await ModelsServiceClient.getVsCodeLmModels(EmptyRequest.create({}))
			if (response?.models) {
				setVsCodeLmModels(modelOptions(response.models))
			}
		} catch (error) {
			console.error("Failed to fetch VS Code LM models:", error)
			setVsCodeLmModels([])
		}
	}, [])

	useEffect(() => {
		requestVsCodeLmModels()
	}, [requestVsCodeLmModels])

	const handleModelSelect = (modelId: string) => {
		if (!modelId) {
			return
		}

		const selector = parseVsCodeLmModelSelector(modelId)
		void handleModeFieldChange(
			{
				plan: "planModeVsCodeLmModelSelector",
				act: "actModeVsCodeLmModelSelector",
			},
			selector,
			currentMode,
		).catch((err) => console.error("Failed to update VS Code LM selector:", err))

		void commitSelection(currentMode, {
			providerId: "vscode-lm",
			modelId,
			overrides: {
				name: [selector.vendor, selector.family].filter(Boolean).join(" - ") || modelId,
			},
		}).catch((err) => console.error("Failed to commit VS Code LM model selection:", err))
	}

	return (
		<div>
			<DropdownContainer
				className="dropdown-container"
				onFocusCapture={() => void requestVsCodeLmModels()}
				zIndex={DROPDOWN_Z_INDEX - 2}>
				<label htmlFor="vscode-lm-model">
					<span style={{ fontWeight: 500 }}>Language Model</span>
				</label>
				{vsCodeLmModels.length > 0 ? (
					<VSCodeDropdown
						id="vscode-lm-model"
						onChange={(e) => handleModelSelect((e.target as HTMLInputElement).value)}
						style={{ width: "100%" }}
						value={selectedModelId}>
						<VSCodeOption value="">Select a model...</VSCodeOption>
						{vsCodeLmModels.map(({ value, label }) => (
							<VSCodeOption key={value} value={value}>
								{label}
							</VSCodeOption>
						))}
					</VSCodeDropdown>
				) : (
					<p
						style={{
							fontSize: "12px",
							marginTop: "5px",
							color: "var(--vscode-descriptionForeground)",
						}}>
						Uses models contributed by other extensions through the VS Code Language Model API. The most common source
						is GitHub Copilot — install the{" "}
						<a href="https://marketplace.visualstudio.com/items?itemName=GitHub.copilot">Copilot extension</a> and
						enable models in Copilot settings — but any extension that registers a language model provider will appear
						here.{" "}
						<VSCodeLink
							onClick={() => void requestVsCodeLmModels()}
							style={{ display: "inline", fontSize: "inherit" }}>
							Refresh the model list
						</VSCodeLink>{" "}
						after enabling models.
					</p>
				)}
			</DropdownContainer>
		</div>
	)
}
