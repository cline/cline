import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import NewRuleRow from "./NewRuleRow"

const mockCreateHook = vi.hoisted(() => vi.fn(async () => ({})))

vi.mock("@/services/grpc-client", () => ({
	FileServiceClient: {
		createHook: mockCreateHook,
	},
}))

beforeAll(() => {
	Element.prototype.hasPointerCapture ??= () => false
	Element.prototype.releasePointerCapture ??= () => {}
	Element.prototype.scrollIntoView ??= () => {}
})

beforeEach(() => {
	mockCreateHook.mockClear()
})

async function openSelect(user: ReturnType<typeof userEvent.setup>) {
	await user.click(screen.getByRole("combobox"))
	return screen.findByRole("listbox")
}

describe("NewRuleRow hook dropdown", () => {
	it("does not inherit opacity from any ancestor", async () => {
		const user = userEvent.setup()
		render(<NewRuleRow isGlobal={true} ruleType="hook" />)

		const listbox = await openSelect(user)
		for (let node = listbox.parentElement; node && node !== document.body; node = node.parentElement) {
			const classes = Array.from(node.classList)
			expect(classes.filter((c) => c.startsWith("opacity-") || c.startsWith("hover:opacity-"))).toEqual([])
		}
	})

	it("keeps the open list inside the component wrapper while the row stays dimmed", async () => {
		const user = userEvent.setup()
		const { container } = render(<NewRuleRow isGlobal={true} ruleType="hook" />)

		const listbox = await openSelect(user)
		const wrapper = container.firstElementChild as HTMLElement
		const row = wrapper.firstElementChild as HTMLElement
		expect(wrapper.contains(listbox)).toBe(true)
		expect(row).toHaveClass("opacity-70", "hover:opacity-100")
	})

	it("creates the picked hook with the requested scope", async () => {
		const user = userEvent.setup()
		render(<NewRuleRow isGlobal={true} ruleType="hook" />)

		await openSelect(user)
		await user.click(await screen.findByRole("option", { name: "TaskStart" }))

		expect(mockCreateHook).toHaveBeenCalledWith(expect.objectContaining({ hookName: "TaskStart", isGlobal: true }))
	})
})
