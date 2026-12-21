import { describe, expect, it, vi } from "vitest"
import type { Page } from "puppeteer-core"
import { captureVisualInspection, formatResponsiveInspectionReport, formatVisualInspectionReport, getNavigationFailureDetails, inspectResponsivePage } from "./ResponsiveInspection"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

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


describe("captureVisualInspection", () => {
	it("captures each viewport in order and restores the original viewport", async () => {
		const { page, setViewport } = mockPage()
		const directory = await mkdtemp(path.join(os.tmpdir(), "bf2b-visual-"))
		try {
			const screenshot = vi.fn(async () => Buffer.from("png"))
			;(page as unknown as { screenshot: typeof screenshot }).screenshot = screenshot
			const report = await captureVisualInspection(page, [
				{ name: "mobile", width: 375, height: 812 }, { name: "desktop", width: 1440, height: 900 },
			], directory, [{ label: "Figma home", source: "https://www.figma.com/file/example" }])
			expect(report.successfulCaptureCount).toBe(2)
			expect(report.failedCaptureCount).toBe(0)
			const manifest = JSON.parse(await readFile(report.manifestPath, "utf8"))
			expect(manifest.captures).toHaveLength(2)
			expect(manifest.designReferences[0].label).toBe("Figma home")
			expect(formatVisualInspectionReport(report)).toContain(report.manifestPath)
			expect(report.captures.map((capture) => capture.name)).toEqual(["mobile", "desktop"])
			expect(screenshot).toHaveBeenCalledTimes(2)
			expect(setViewport).toHaveBeenLastCalledWith({ width: 1280, height: 800 })
			expect(formatVisualInspectionReport(report)).toContain("no visual equivalence was assessed")
		} finally { await rm(directory, { recursive: true, force: true }) }
	})
	it("records failed captures and restores the original viewport", async () => {
		const { page, setViewport } = mockPage()
		const directory = await mkdtemp(path.join(os.tmpdir(), "bf2b-visual-"))
		try {
			const screenshot = vi.fn().mockRejectedValue(new Error("capture denied"))
			;(page as unknown as { screenshot: typeof screenshot }).screenshot = screenshot
			const report = await captureVisualInspection(page, [{ name: "mobile", width: 375, height: 812 }], directory)
			expect(report.failedCaptureCount).toBe(1)
			expect(report.captures[0]).toMatchObject({ status: "failed", error: "capture denied" })
			expect(report.captures[0].screenshotPath).toBeUndefined()
			expect(setViewport).toHaveBeenLastCalledWith({ width: 1280, height: 800 })
		} finally { await rm(directory, { recursive: true, force: true }) }
	})
	it("accepts Windows drive paths as local design references", async () => {
		const { page } = mockPage()
		const directory = await mkdtemp(path.join(os.tmpdir(), "bf2b-visual-"))
		try {
			const screenshot = vi.fn(async () => Buffer.from("png"))
			;(page as unknown as { screenshot: typeof screenshot }).screenshot = screenshot
			const report = await captureVisualInspection(page, [{ name: "mobile", width: 375, height: 812 }], directory, [
				{ label: "Windows Figma export", source: "C:\\Designs\\homepage.png" },
			])
			expect(report.designReferences[0]?.source).toBe("C:\\Designs\\homepage.png")
		} finally { await rm(directory, { recursive: true, force: true }) }
	})

	it("rejects malformed design reference values without throwing a type error", async () => {
		const { page } = mockPage()
		const directory = await mkdtemp(path.join(os.tmpdir(), "bf2b-visual-"))
		try {
			await expect(captureVisualInspection(page, [{ name: "mobile", width: 375, height: 812 }], directory, [
				{ label: 42, source: "https://example.com" } as unknown as { label: string; source: string },
			])).rejects.toThrow("string label and source")
		} finally { await rm(directory, { recursive: true, force: true }) }
	})

	it("rejects relative output paths and unsafe reference schemes", async () => {
		const { page } = mockPage()
		await expect(captureVisualInspection(page, [{ name: "mobile", width: 375, height: 812 }], "relative/path")).rejects.toThrow("absolute")
		const directory = await mkdtemp(path.join(os.tmpdir(), "bf2b-visual-"))
		try {
			await expect(captureVisualInspection(page, [{ name: "mobile", width: 375, height: 812 }], directory, [{ label: "unsafe", source: "javascript:alert(1)" }])).rejects.toThrow("Unsupported")
		} finally { await rm(directory, { recursive: true, force: true }) }
	})
})
