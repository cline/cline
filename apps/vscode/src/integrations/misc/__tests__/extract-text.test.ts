import { describe, expect, it } from "bun:test"
import path from "node:path"
import { extractTextFromFile } from "../extract-text"

// sample-workbook.xlsx is a real workbook with two visible sheets and one hidden sheet. It covers plain
// strings and numbers, date cells, formulas with and without a cached result, rich text, a hyperlink, an
// error value and non-ASCII text.
const fixture = path.join(import.meta.dir, "fixtures", "sample-workbook.xlsx")

describe("extractTextFromFile (.xlsx)", () => {
	it("extracts every visible sheet as tab-separated rows", async () => {
		const expected = [
			"--- Sheet: Summary ---",
			"Item\tQuantity\tUnit Price\tTotal\tOrdered",
			"Widget\t4\t2.5\t10\t2026-03-15",
			"Gadget\t3\t7\t21\t2025-12-31",
			"Grand total\t\t\t31\t",
			"",
			"--- Sheet: Details ---",
			"Kind\tValue",
			"Rich text\tbold and plain",
			"Hyperlink\tCline (https://cline.bot)",
			"Uncached formula\t[Formula: A1&B1]",
			"Error\t[Error: #DIV/0!]",
			"Unicode\théllo wörld ✓",
		].join("\n")

		expect(await extractTextFromFile(fixture)).toBe(expected)
	})

	it("skips hidden sheets", async () => {
		const text = await extractTextFromFile(fixture)

		expect(text).not.toContain("Secret")
		expect(text).not.toContain("should not appear")
	})
})
