import { ClineMessage } from "@shared/ExtensionMessage"
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react"
import React, { useCallback, useLayoutEffect, useMemo, useState } from "react"
import { CloudTaskBadge } from "@/components/cloud/CloudTaskBadge"
import { EditableTaskTitle } from "@/components/common/EditableTaskTitle"
import Thumbnails from "@/components/common/Thumbnails"
import { getModeSpecificFields } from "@/components/settings/utils/providerUtils"
import { useExtensionState } from "@/context/ExtensionStateContext"
import { useNormalizedApiConfiguration } from "@/hooks/useNormalizedApiConfiguration"
import { useProviderUsageCostDisplay } from "@/hooks/useProviderUsageCostDisplay"
import { cn } from "@/lib/utils"
import { getEnvironmentColor } from "@/utils/environmentColors"
import CopyTaskButton from "./buttons/CopyTaskButton"
import DeleteTaskButton from "./buttons/DeleteTaskButton"
import NewTaskButton from "./buttons/NewTaskButton"
import OpenDiskConversationHistoryButton from "./buttons/OpenDiskConversationHistoryButton"
import ContextWindow from "./ContextWindow"
import { highlightText } from "./Highlights"
import TaskWorkingDirectoryBadge from "./TaskWorkingDirectoryBadge"

const IS_DEV = process.env.IS_DEV === "true"
interface TaskHeaderProps {
	task: ClineMessage
	tokensIn: number
	tokensOut: number
	doesModelSupportPromptCache: boolean
	cacheWrites?: number
	cacheReads?: number
	totalCost: number
	lastApiReqTotalTokens?: number
	compactDisabled: boolean
	compactTask: () => Promise<boolean>
	onClose: () => void
	onSendMessage?: (command: string, files: string[], images: string[]) => void
}

const BUTTON_CLASS = "max-h-3 border-0 font-bold bg-transparent hover:opacity-100 text-foreground"

/**
 * Whether the header may show the task's cost. A cloud task is billed by the
 * cloud service, so its cost is shown only when the sandbox reported usage;
 * the local provider's cost display setting does not apply to it, and an
 * unknown cloud charge must not render as a confirmed $0.0000.
 */
export function isTaskCostAvailable(input: {
	isCloudTask: boolean
	cloudUsageAvailable: boolean | undefined
	localCostAvailable: boolean
}): boolean {
	if (input.isCloudTask) {
		return input.cloudUsageAvailable === true
	}
	return input.localCostAvailable
}

const TaskHeader: React.FC<TaskHeaderProps> = ({
	task,
	tokensIn,
	tokensOut,
	cacheWrites,
	cacheReads,
	totalCost,
	lastApiReqTotalTokens,
	compactDisabled,
	compactTask,
	onClose,
	onSendMessage,
}) => {
	const {
		apiConfiguration,
		currentTaskItem,
		mode,
		expandTaskHeader: isTaskExpanded,
		setExpandTaskHeader: setIsTaskExpanded,
		environment,
		workspaceRoots,
		platform,
		currentCloudTask,
	} = useExtensionState()

	const [isHighlightedTextExpanded, setIsHighlightedTextExpanded] = useState(false)
	const [isTextOverflowing, setIsTextOverflowing] = useState(false)
	const highlightedTextRef = React.useRef<HTMLDivElement>(null)

	const highlightedText = useMemo(() => highlightText(task.text, false), [task.text])

	// Check if text overflows the container (i.e., needs clamping)
	useLayoutEffect(() => {
		const el = highlightedTextRef.current
		if (el && isTaskExpanded && !isHighlightedTextExpanded) {
			// Check if content height exceeds the max-height
			setIsTextOverflowing(el.scrollHeight > el.clientHeight)
		}
	}, [task.text, isTaskExpanded, isHighlightedTextExpanded])

	// Handle click outside to collapse
	React.useEffect(() => {
		if (!isHighlightedTextExpanded) {
			return
		}

		const handleClickOutside = (event: MouseEvent) => {
			if (highlightedTextRef.current && !highlightedTextRef.current.contains(event.target as Node)) {
				setIsHighlightedTextExpanded(false)
			}
		}

		document.addEventListener("mousedown", handleClickOutside)
		return () => document.removeEventListener("mousedown", handleClickOutside)
	}, [isHighlightedTextExpanded])

	// Simplified computed values
	const { selectedModelInfo } = useNormalizedApiConfiguration(mode)
	const modeFields = getModeSpecificFields(apiConfiguration, mode)

	// Local providers report no cost; the openai-compatible provider can
	// report cost only when the user has supplied both prices. For every
	// other provider, the SDK is the source of truth for whether to render
	// per-task cost: any `metadata.usageCostDisplay` other than "show" —
	// "hide", or "subscription" for flat-rate providers like ClinePass and
	// ChatGPT Plus/Pro where the computed figure would be an API-rate
	// estimate rather than a real charge — suppresses the cost here. This
	// mirrors the CLI's `shouldShowCliUsageCost` consumer and removes the
	// previous extension-side hard-coded "openai-codex" check.
	const usageCostDisplay = useProviderUsageCostDisplay(modeFields.apiProvider)
	const isCostAvailable = isTaskCostAvailable({
		isCloudTask: !!currentCloudTask,
		cloudUsageAvailable: currentTaskItem?.cloudUsageAvailable,
		localCostAvailable:
			!!(
				totalCost &&
				modeFields.apiProvider === "openai" &&
				modeFields.openAiModelInfo?.inputPrice &&
				modeFields.openAiModelInfo?.outputPrice
			) ||
			(modeFields.apiProvider !== "vscode-lm" &&
				modeFields.apiProvider !== "ollama" &&
				modeFields.apiProvider !== "lmstudio" &&
				usageCostDisplay === "show"),
	})

	// Event handlers
	const toggleTaskExpanded = useCallback(() => setIsTaskExpanded(!isTaskExpanded), [setIsTaskExpanded, isTaskExpanded])

	const environmentBorderColor = getEnvironmentColor(environment, "border")

	return (
		<div className="py-2 px-4 flex flex-col gap-2">
			{/* Task Header */}
			<div
				className={cn(
					"relative overflow-hidden cursor-pointer rounded-sm flex flex-col gap-1.5 z-10 pt-2 pb-2 px-2 hover:opacity-100 bg-(--vscode-toolbar-hoverBackground)/65",
					{
						"opacity-100 border-1": isTaskExpanded, // No hover effects when expanded, add border
						"hover:bg-toolbar-hover border-1": !isTaskExpanded, // Hover effects only when collapsed
					},
				)}
				style={{
					borderColor: environmentBorderColor,
				}}>
				{/* Task Title */}
				<div
					aria-label={isTaskExpanded ? "Collapse task header" : "Expand task header"}
					className="flex justify-between items-start cursor-pointer"
					onClick={toggleTaskExpanded}
					onKeyDown={(e) => {
						if (e.key === "Enter" || e.key === " ") {
							e.preventDefault()
							e.stopPropagation()
							toggleTaskExpanded()
						}
					}}
					tabIndex={0}>
					<div className="flex flex-wrap gap-y-1 items-center grow min-w-0">
						<div className="flex justify-between items-center">
							{isTaskExpanded ? <ChevronDownIcon size="16" /> : <ChevronRightIcon size="16" />}
							{isTaskExpanded && (
								<div className="mt-1 flex justify-end cursor-pointer opacity-80 gap-2 mx-2">
									<CopyTaskButton className={BUTTON_CLASS} taskText={task.text} />
									<DeleteTaskButton
										className={BUTTON_CLASS}
										taskId={currentTaskItem?.id}
										taskSize={currentTaskItem?.size}
									/>
									{/* Only visible in development mode */}
									{IS_DEV && (
										<OpenDiskConversationHistoryButton
											className={BUTTON_CLASS}
											taskId={currentTaskItem?.id}
										/>
									)}
								</div>
							)}
						</div>
						{!isTaskExpanded && (
							<div className="select-none whitespace-nowrap overflow-hidden text-ellipsis grow basis-0 min-w-16">
								<EditableTaskTitle
									buttonClassName={BUTTON_CLASS}
									canRename={!currentCloudTask}
									className="w-full"
									customTitle={currentTaskItem?.customTitle}
									key={`collapsed-title-${currentTaskItem?.id ?? task.ts}`}
									task={task.text ?? ""}
									taskId={currentTaskItem?.id}
									textClassName="whitespace-nowrap overflow-hidden text-ellipsis">
									<span className="ph-no-capture text-base">{highlightedText}</span>
								</EditableTaskTitle>
							</div>
						)}
						<div className="inline-flex flex-wrap gap-y-1 items-center justify-end select-none ml-auto min-w-0">
							{currentCloudTask ? (
								<CloudTaskBadge cloudTask={currentCloudTask} />
							) : (
								<TaskWorkingDirectoryBadge
									platform={platform}
									taskCwd={currentTaskItem?.cwdOnTaskInitialization}
									workspaceRoots={workspaceRoots}
								/>
							)}
							{isCostAvailable && (
								<div
									className="mx-1 px-1 py-0.25 rounded-full inline-flex shrink-0 text-badge-background bg-badge-foreground/80 items-center"
									id="price-tag">
									<span className="text-xs sm:text-sm">${totalCost?.toFixed(4)}</span>
								</div>
							)}
						</div>
					</div>
					<NewTaskButton className={cn(BUTTON_CLASS, "shrink-0 mt-1")} onClick={onClose} />
				</div>

				{/* Expand/Collapse Task Details */}
				{isTaskExpanded && (
					<div className="flex flex-col break-words" key={`task-details-${currentTaskItem?.id}`}>
						{currentTaskItem?.customTitle?.trim() && (
							<EditableTaskTitle
								canRename={!currentCloudTask}
								className="ph-no-capture px-0.5 text-base font-medium mt-1"
								customTitle={currentTaskItem.customTitle}
								task={task.text ?? ""}
								taskId={currentTaskItem.id}
							/>
						)}
						<div
							className={cn(
								"ph-no-capture whitespace-pre-wrap break-words px-0.5 text-sm mt-1 relative",
								"max-h-[4.5rem] overflow-hidden",
								{
									"max-h-[25vh] overflow-y-auto scroll-smooth": isHighlightedTextExpanded,
									"cursor-pointer": isTextOverflowing,
								},
							)}
							onClick={() => isTextOverflowing && setIsHighlightedTextExpanded(true)}
							ref={highlightedTextRef}
							style={
								!isHighlightedTextExpanded && isTextOverflowing
									? {
											WebkitMaskImage: "linear-gradient(to bottom, black 60%, transparent 100%)",
											maskImage: "linear-gradient(to bottom, black 60%, transparent 100%)",
										}
									: undefined
							}>
							{highlightedText}
						</div>

						{((task.images && task.images.length > 0) || (task.files && task.files.length > 0)) && (
							<Thumbnails files={task.files ?? []} images={task.images ?? []} />
						)}

						<ContextWindow
							cacheReads={cacheReads}
							cacheWrites={cacheWrites}
							compactDisabled={compactDisabled}
							compactTask={compactTask}
							contextWindow={selectedModelInfo?.contextWindow}
							lastApiReqTotalTokens={lastApiReqTotalTokens}
							onSendMessage={onSendMessage}
							tokensIn={tokensIn}
							tokensOut={tokensOut}
							useAutoCondense={false} // Disable auto-condense configuration in UI for now
						/>
					</div>
				)}
			</div>
		</div>
	)
}

export default TaskHeader
