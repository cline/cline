import { describe, expect, it, vi } from "vitest"
import type { Page } from "puppeteer-core"
import { formatResponsiveInspectionReport, getNavigationFailureDetails, inspectResponsivePage } from "./ResponsiveInspection"

function mockPage(initialViewport = { width: 1280, height: 800 }) {
	let currentViewport: { width: number; height: number } | null = initialViewport
	const setViewport = vi.fn(async (viewport: { width: number; height: number } | null) => {
		currentViewport = viewport
	})
	const evaluate = vi.fn(async () => ({
		documentWidth: currentViewport?.width === 375 ? 420 : currentViewport?.width ?? 0,
		documentHeight: 1800,
	}))
	return {
		page: {
			viewport: () => currentViewport,
			setViewport,
			evaluate,
		} as unknown as Page,
		setViewport,
	}
}

describe("inspectResponsivePage", () => {
	it("measures each requested viewport and restores the original viewport", async () => {
		const { page, setViewport } = mockPage()
		const report = await inspectResponsivePage(page, [
			{ name: "mobile", width: 375, height: 812 },
			{ name: "desktop", width: 1440, height: 900 },
		])
		expect(report.viewports).toHaveLength(2)
		expect(report.viewports[0]).toMatchObject({ name: "mobile", horizontalOverflow: true, documentWidth: 420 })
		expect(report.viewports[1]).toMatchObject({ name: "desktop", horizontalOverflow: false })
		expect(report.overflowingViewportCount).toBe(1)
		expect(report.passedViewportCount).toBe(1)
		expect(setViewport).toHaveBeenLastCalledWith({ width: 1280, height: 800 })
	})

	it("restores the original viewport when page measurement throws", async () => {
		const { page, setViewport } = mockPage()
		vi.mocked(page.evaluate).mockRejectedValueOnce(new Error("page unavailable"))
		await expect(inspectResponsivePage(page, [{ name: "mobile", width: 375, height: 812 }])).rejects.toThrow("page unavailable")
		expect(setViewport).toHaveBeenLastCalledWith({ width: 1280, height: 800 })
	})

	it("rejects empty, excessive, duplicate, or invalid viewport definitions", async () => {
		const { page } = mockPage()
		await expect(inspectResponsivePage(page, [])).rejects.toThrow("between 1 and 8")
		await expect(inspectResponsivePage(page, Array.from({ length: 9 }, (_, i) => ({ name: String(i), width: 375, height: 812 })))).rejects.toThrow("between 1 and 8")
		await expect(inspectResponsivePage(page, [
			{ name: "mobile", width: 375, height: 812 },
			{ name: "mobile", width: 390, height: 844 },
		])).rejects.toThrow("unique")
		await expect(inspectResponsivePage(page, [{ name: "mobile", width: 100, height: 812 }])).rejects.toThrow("Invalid dimensions")
	})

	it("formats only the measurements actually captured", () => {
		const report = {
			inspectedAt: "2026-12-20T00:00:00.000Z",
			viewports: [{ name: "mobile", width: 375, height: 812, documentWidth: 420, documentHeight: 1800, horizontalOverflow: true }],
			passedViewportCount: 0,
			overflowingViewportCount: 1,
		}
		const output = formatResponsiveInspectionReport(report)
		expect(output).toContain("Horizontal overflow detected: 1")
		expect(output).toContain("Document dimensions: 420 × 1800")
		expect(output).toContain("Horizontal overflow: YES")
		expect(output).not.toContain("accessibility")
	})
})

describe("getNavigationFailureDetails", () => {
	it("accepts a completed navigation with a real destination URL", () => {
		expect(getNavigationFailureDetails({ logs: "Loaded", currentUrl: "https://example.com/" })).toBeUndefined()
	})

	it("rejects navigation timeouts even when the browser reports the requested URL", () => {
		expect(getNavigationFailureDetails({ logs: "[Timeout] Navigation timeout", currentUrl: "https://example.com/" })).toContain("[Timeout]")
	})

	it("rejects explicit navigation errors", () => {
		expect(getNavigationFailureDetails({ logs: "[Error] net::ERR_NAME_NOT_RESOLVED", currentUrl: "https://example.com/" })).toContain("[Error]")
	})

	it.each(["", "about:blank", "chrome-error://chromewebdata/"])("rejects an invalid or missing destination URL: %s", (currentUrl) => {
		expect(getNavigationFailureDetails({ currentUrl })).toContain("did not reach")
	})
})
