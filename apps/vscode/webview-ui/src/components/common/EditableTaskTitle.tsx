import { UpdateTaskTitleRequest } from "@shared/proto/cline/task"
import { CheckIcon, PencilIcon, XIcon } from "lucide-react"
import { type FormEvent, type ReactNode, type SyntheticEvent, useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { cn } from "@/lib/utils"
import { TaskServiceClient } from "@/services/grpc-client"

export function getTaskDisplayTitle(task: string, customTitle?: string): string {
	return customTitle?.trim() || task
}

type EditableTaskTitleProps = {
	taskId?: string
	task: string
	customTitle?: string
	canRename?: boolean
	className?: string
	textClassName?: string
	buttonClassName?: string
	onSaved?: (title: string) => void
	children?: ReactNode
}

/** Inline editor for the display title; it never edits the original task prompt. */
export const EditableTaskTitle = ({
	taskId,
	task,
	customTitle,
	canRename = true,
	className,
	textClassName,
	buttonClassName,
	onSaved,
	children,
}: EditableTaskTitleProps) => {
	const [isEditing, setIsEditing] = useState(false)
	const [draft, setDraft] = useState("")
	const [isSaving, setIsSaving] = useState(false)
	const [error, setError] = useState<string>()
	const custom = customTitle?.trim() || undefined

	const startEditing = (event: SyntheticEvent) => {
		event.preventDefault()
		event.stopPropagation()
		setDraft(customTitle ?? task)
		setError(undefined)
		setIsEditing(true)
	}

	const cancelEditing = (event?: SyntheticEvent) => {
		event?.preventDefault()
		event?.stopPropagation()
		setDraft("")
		setError(undefined)
		setIsEditing(false)
	}

	const saveTitle = async () => {
		const title = draft.trim()
		if (!taskId || !title || isSaving) {
			return
		}
		setIsSaving(true)
		setError(undefined)
		try {
			await TaskServiceClient.updateTaskTitle(UpdateTaskTitleRequest.create({ taskId, title }))
			onSaved?.(title)
			setIsEditing(false)
			setDraft("")
		} catch (cause) {
			console.error("Failed to rename task:", cause)
			setError("Could not save the title. Please try again.")
		} finally {
			setIsSaving(false)
		}
	}

	if (isEditing) {
		return (
			<form
				className={cn("flex w-full min-w-0 items-center gap-1", className)}
				onSubmit={(event: FormEvent<HTMLFormElement>) => {
					event.preventDefault()
					event.stopPropagation()
					void saveTitle()
				}}>
				<Input
					aria-label="Task title"
					autoFocus
					className="h-7 min-w-0 px-2 py-1 text-sm"
					disabled={isSaving}
					maxLength={200}
					onChange={(event) => setDraft(event.target.value)}
					onClick={(event) => event.stopPropagation()}
					onKeyDown={(event) => {
						event.stopPropagation()
						if (event.key === "Escape") {
							cancelEditing(event)
						}
					}}
					value={draft}
				/>
				<Button
					aria-label="Save task title"
					disabled={isSaving || !draft.trim()}
					onClick={(event) => event.stopPropagation()}
					onKeyDown={(event) => event.stopPropagation()}
					size="icon"
					type="submit"
					variant="icon">
					<CheckIcon />
				</Button>
				<Button
					aria-label="Cancel editing task title"
					disabled={isSaving}
					onClick={cancelEditing}
					onKeyDown={(event) => event.stopPropagation()}
					size="icon"
					type="button"
					variant="icon">
					<XIcon />
				</Button>
				{error && (
					<span className="text-xs text-error" role="alert">
						{error}
					</span>
				)}
			</form>
		)
	}

	return (
		<div className={cn("group/title flex min-w-0 items-start gap-1", className)}>
			<div className={cn("min-w-0 flex-1", textClassName)}>{custom ?? children ?? task}</div>
			{canRename && (
				<Button
					aria-label="Rename task"
					className={cn("shrink-0 opacity-60 hover:opacity-100", buttonClassName)}
					disabled={!taskId}
					onClick={startEditing}
					size="icon"
					title="Rename task"
					type="button"
					variant="icon">
					<PencilIcon />
				</Button>
			)}
		</div>
	)
}
