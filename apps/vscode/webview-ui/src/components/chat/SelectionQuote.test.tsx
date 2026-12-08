import { act, fireEvent, render, screen } from "@testing-library/react"
import { useRef, useState } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { SelectionQuote } from "./SelectionQuote"

function Harness({ onQuote }: { onQuote: (text: string) => void }) {
	const root = useRef<HTMLDivElement>(null)
	const [quote, setQuote] = useState("")
	return (
		<>
			<div ref={root}>
				<section data-quote-source>
					<p data-testid="answer">First answer, important detail.</p>
					<pre data-testid="output">{"error: line 12\n  expected true"}</pre>
					<button type="button" data-testid="control">Control label</button>
				</section>
				<SelectionQuote rootRef={root} onQuote={text => { onQuote(text); setQuote(previous => previous ? previous + "\n\n" + text : text) }} />
			</div>
			<p data-testid="outside">Unrelated settings</p>
			<pre data-testid="draft">{quote}</pre>
		</>
	)
}

function selectText(id: string, start: number, end: number) {
	const node = screen.getByTestId(id).firstChild!
	const range = document.createRange()
	range.setStart(node, start)
	range.setEnd(node, end)
	Object.defineProperty(range, "getBoundingClientRect", { value: () => ({ top: 100, bottom: 120, left: 10, right: 100 }) })
	act(() => {
		const selection = window.getSelection()!
		selection.removeAllRanges()
		selection.addRange(range)
		document.dispatchEvent(new Event("selectionchange"))
	})
}

afterEach(() => window.getSelection()?.removeAllRanges())

describe("Cline selection quoting", () => {
	it("quotes only the highlighted substring, not the entire response", () => {
		const onQuote = vi.fn()
		render(<Harness onQuote={onQuote} />)
		selectText("answer", 14, 30)
		const button = screen.getByRole("button", { name: "Quote selection" })
		fireEvent.mouseDown(button)
		fireEvent.click(button)
		expect(onQuote).toHaveBeenCalledWith("important detail")
		expect(screen.queryByRole("button", { name: "Quote selection" })).not.toBeInTheDocument()
	})
	it("preserves multiline tool output and supports additional excerpts", () => {
		const onQuote = vi.fn()
		render(<Harness onQuote={onQuote} />)
		selectText("answer", 0, 5)
		fireEvent.click(screen.getByRole("button", { name: "Quote selection" }))
		selectText("output", 0, screen.getByTestId("output").textContent!.length)
		fireEvent.click(screen.getByRole("button", { name: "Quote selection" }))
		expect(onQuote.mock.calls[1][0]).toBe("error: line 12\n  expected true")
		expect(screen.getByTestId("draft").textContent).toBe("First\n\nerror: line 12\n  expected true")
	})
	it("ignores controls, unrelated UI, and empty selections", () => {
		render(<Harness onQuote={vi.fn()} />)
		selectText("outside", 0, 9)
		expect(screen.queryByRole("button", { name: "Quote selection" })).not.toBeInTheDocument()
		selectText("control", 0, 7)
		expect(screen.queryByRole("button", { name: "Quote selection" })).not.toBeInTheDocument()
		selectText("answer", 0, 0)
		expect(screen.queryByRole("button", { name: "Quote selection" })).not.toBeInTheDocument()
	})
})
