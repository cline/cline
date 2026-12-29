import { describe, expect, it } from "bun:test"
import { MAX_MCP_RESPONSE_DISPLAY_CHARS, truncateMcpResponseForDisplay } from "./content-limits"

describe("truncateMcpResponseForDisplay", () => {
	it("returns a response at the limit unchanged", () => {
		const text = "x".repeat(MAX_MCP_RESPONSE_DISPLAY_CHARS)
		expect(truncateMcpResponseForDisplay(text)).toBe(text)
	})

	it("keeps the start and end and reports how much was omitted", () => {
		expect(truncateMcpResponseForDisplay("aaaaabbbbbbbbbbccccc", 10)).toBe(
			"aaaaa\n\n[... 10 of 20 characters not shown in chat ...]\n\nccccc",
		)
	})

	it("drops an inline image that the start cut would split", () => {
		const text = `before data:image/png;base64,${"A".repeat(200)} ${"z".repeat(200)}`
		const result = truncateMcpResponseForDisplay(text, 100)
		expect(result).toStartWith("before \n\n[... ")
		expect(result).not.toContain("data:image")
		expect(result).toEndWith(`\n\n${"z".repeat(50)}`)
	})

	it("drops an inline image that the end cut would split", () => {
		const text = `${"z".repeat(200)} data:image/png;base64,${"A".repeat(200)} after`
		const result = truncateMcpResponseForDisplay(text, 100)
		expect(result).toStartWith(`${"z".repeat(50)}\n\n[... `)
		expect(result).not.toContain("AAAA")
		expect(result).toEndWith("...]\n\n after")
	})

	it("drops an image that covers both cuts", () => {
		const image = `data:image/png;base64,${"A".repeat(400)}`
		expect(truncateMcpResponseForDisplay(image, 100)).toBe(
			`\n\n[... ${image.length} of ${image.length} characters not shown in chat ...]\n\n`,
		)
	})

	it("keeps a complete inline image that ends before the cut", () => {
		const image = "data:image/png;base64,AAAA"
		expect(truncateMcpResponseForDisplay(`${image} ${"z".repeat(500)}`, 100)).toStartWith(`${image} z`)
	})

	it("does not split surrogate pairs", () => {
		const result = truncateMcpResponseForDisplay("😀".repeat(100), 50)
		expect(result).not.toMatch(/\p{Surrogate}/u)
	})
})
