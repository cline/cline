import { QuoteIcon } from "lucide-react"
import { useEffect, useState, type RefObject } from "react"
import { createPortal } from "react-dom"

interface SelectionQuoteProps {
	rootRef: RefObject<HTMLDivElement | null>
	onQuote: (text: string) => void
}

interface SelectedExcerpt {
	text: string
	top: number
	left: number
}

function sourceOf(node: Node, root: HTMLElement): Element | null {
	const element = node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement
	if (!element || !root.contains(element) || element.closest("button, input, textarea, select, [contenteditable=true], [role=button], [data-quote-action]")) return null
	const source = element.closest("[data-quote-source]")
	return source && root.contains(source) ? source : null
}

// Scope selection to rendered conversation content, not the composer or settings.
// A single viewport-level control avoids per-row clipping and duplicate buttons.
export function getSelectedExcerpt(root: HTMLElement, selection: Selection | null): SelectedExcerpt | null {
	if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return null
	const range = selection.getRangeAt(0)
	const start = sourceOf(range.startContainer, root)
	const end = sourceOf(range.endContainer, root)
	if (!start || start !== end) return null
	const text = selection.toString()
	if (!text.trim()) return null
	const rect = range.getBoundingClientRect()
	if (rect.bottom < 0 || rect.top > window.innerHeight || rect.right < 0 || rect.left > window.innerWidth) return null
	const top = rect.top >= 38 ? rect.top - 36 : rect.bottom + 5
	return {
		text,
		top: Math.max(4, Math.min(top, window.innerHeight - 36)),
		left: Math.max(4, Math.min(rect.left, window.innerWidth - 132)),
	}
}

export function SelectionQuote({ rootRef, onQuote }: SelectionQuoteProps) {
	const [excerpt, setExcerpt] = useState<SelectedExcerpt | null>(null)
	useEffect(() => {
		let selecting = false
		const sync = () => {
			if (!selecting) setExcerpt(rootRef.current ? getSelectedExcerpt(rootRef.current, window.getSelection()) : null)
		}
		const down = (event: PointerEvent) => {
			if ((event.target as Element | null)?.closest?.("[data-quote-action]")) return
			selecting = true
			setExcerpt(null)
		}
		const up = () => {
			selecting = false
			sync()
		}
		const key = (event: KeyboardEvent) => {
			if (event.key === "Escape") setExcerpt(null)
			else sync()
		}
		const clear = () => setExcerpt(null)
		document.addEventListener("selectionchange", sync)
		document.addEventListener("pointerdown", down)
		document.addEventListener("pointerup", up)
		document.addEventListener("pointercancel", up)
		document.addEventListener("keyup", key)
		document.addEventListener("scroll", clear, true)
		window.addEventListener("resize", clear)
		return () => {
			document.removeEventListener("selectionchange", sync)
			document.removeEventListener("pointerdown", down)
			document.removeEventListener("pointerup", up)
			document.removeEventListener("pointercancel", up)
			document.removeEventListener("keyup", key)
			document.removeEventListener("scroll", clear, true)
			window.removeEventListener("resize", clear)
		}
	}, [rootRef])

	if (!excerpt) return null
	return createPortal(
		<button
			type="button"
			data-quote-action
			aria-label="Quote selection"
			title="Add selected text to your reply"
			className="fixed z-[1000] flex items-center gap-1.5 rounded px-2.5 py-1.5 text-xs shadow-md bg-[var(--vscode-button-background)] text-[var(--vscode-button-foreground)] hover:bg-[var(--vscode-button-hoverBackground)]"
			style={{ top: excerpt.top, left: excerpt.left }}
			onMouseDown={event => event.preventDefault()}
			onClick={() => {
				const text = excerpt.text
				setExcerpt(null)
				window.getSelection()?.removeAllRanges()
				onQuote(text)
			}}>
			<QuoteIcon size={13} aria-hidden />
			Quote selection
		</button>,
		document.body,
	)
}
