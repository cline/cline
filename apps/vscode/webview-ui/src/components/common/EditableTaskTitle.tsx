import { UpdateTaskTitleRequest } from "@shared/proto/cline/task"
import { PencilIcon } from "lucide-react"
import { type ReactNode, type SyntheticEvent, useEffect, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { cn } from "@/lib/utils"
import { TaskServiceClient } from "@/services/grpc-client"

const MAX_TITLE_LENGTH = 200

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

/**
 * Inline editor for the display title; it never edits the original task prompt.
 * The pencil shows on hover or keyboard focus. While editing, Enter or clicking
 * elsewhere saves and Escape cancels.
 */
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
	// Refs, not state: a blur can arrive right after Enter or Escape, before React re-renders.
	const editingRef = useRef(false)
	const savingRef = useRef(false)
	const initialDraftRef = useRef("")
	const refocusRef = useRef(false)
	const renameButtonRef = useRef<HTMLButtonElement>(null)
	const custom = customTitle?.trim() || undefined

	useEffect(() => {
		if (!isEditing && refocusRef.current) {
			refocusRef.current = false
			renameButtonRef.current?.focus()
		}
	}, [isEditing])

	const startEditing = (event: SyntheticEvent) => {
		event.preventDefault()
		event.stopPropagation()
		// The input holds one line, so start from the title as one line.
		const initialDraft = (custom ?? task).replace(/\s+/g, " ").trim().slice(0, MAX_TITLE_LENGTH)
		initialDraftRef.current = initialDraft
		editingRef.current = true
		setDraft(initialDraft)
		setError(undefined)
		setIsEditing(true)
	}

	const stopEditing = (refocus: boolean) => {
		editingRef.current = false
		refocusRef.current = refocus
		setIsEditing(false)
		setDraft("")
		setError(undefined)
	}

	/** Enter keeps the editor open on a blank title; leaving the field restores the old title. */
	const saveTitle = async (fromBlur: boolean) => {
		const title = draft.trim()
		if (!editingRef.current || savingRef.current || (!title && !fromBlur)) {
			return
		}
		if (!title || !taskId || title === initialDraftRef.current) {
			stopEditing(!fromBlur)
			return
		}
		savingRef.current = true
		setIsSaving(true)
		setError(undefined)
		try {
			await TaskServiceClient.updateTaskTitle(UpdateTaskTitleRequest.create({ taskId, title }))
			onSaved?.(title)
			stopEditing(!fromBlur)
		} catch (cause) {
			console.error("Failed to rename task:", cause)
			setError("Could not save the title. Please try again.")
		} finally {
			savingRef.current = false
			setIsSaving(false)
		}
	}

	if (isEditing) {
		return (
			<form
				className={cn("flex w-full min-w-0 flex-col gap-1", className)}
				onSubmit={(event) => {
					event.preventDefault()
					event.stopPropagation()
					void saveTitle(false)
				}}>
				<Input
					aria-label="Task title"
					autoFocus
					className="h-7 min-w-0 px-2 py-1 text-sm"
					maxLength={MAX_TITLE_LENGTH}
					onBlur={() => void saveTitle(true)}
					onChange={(event) => setDraft(event.target.value)}
					onClick={(event) => event.stopPropagation()}
					onFocus={(event) => {
						// Select the whole title and keep its beginning in view.
						const input = event.currentTarget
						input.setSelectionRange(0, input.value.length, "backward")
						input.scrollLeft = 0
					}}
					onKeyDown={(event) => {
						event.stopPropagation()
						if (event.key === "Escape") {
							event.preventDefault()
							stopEditing(true)
						}
					}}
					placeholder="Enter a title"
					readOnly={isSaving}
					value={draft}
				/>
				{error && (
					<span className="text-xs text-error" role="alert">
						{error}
					</span>
				)}
			</form>
		)
	}

	return (
		<div className={cn("group/title flex min-w-0 items-center gap-1", className)}>
			<div className={cn("min-w-0", textClassName)}>{custom ?? children ?? task}</div>
			{canRename && (
				<Button
					aria-label="Rename task"
					className={cn(
						"shrink-0 rounded-xs p-0.5 text-description opacity-0 transition-opacity hover:text-foreground hover:opacity-100 focus-visible:opacity-100 group-hover/title:opacity-100",
						buttonClassName,
					)}
					disabled={!taskId}
					onClick={startEditing}
					// Keep Enter and Space here, so a parent that toggles on them does not swallow the click.
					onKeyDown={(event) => event.stopPropagation()}
					ref={renameButtonRef}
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
