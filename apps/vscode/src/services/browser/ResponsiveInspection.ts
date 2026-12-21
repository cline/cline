import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import type { Page } from "puppeteer-core"

export interface ResponsiveViewport {
	name: string
	width: number
	height: number
}

export interface ResponsiveViewportResult {
	name: string
	width: number
	height: number
	documentWidth: number
	documentHeight: number
	horizontalOverflow: boolean
}

export interface ResponsiveInspectionReport {
	inspectedAt: string
	viewports: ResponsiveViewportResult[]
	passedViewportCount: number
	overflowingViewportCount: number
}

const MAX_VIEWPORTS = 8

/**
 * Returns a diagnostic when navigation did not complete reliably.
 * A missing destination URL is treated as failure because there is no evidence
 * that the requested page was reached.
 */
export function getNavigationFailureDetails(navigation: { logs?: string; currentUrl?: string }): string | undefined {
	const logs = navigation.logs ?? ""
	const currentUrl = navigation.currentUrl ?? ""
	const failureLine = logs.split("\n").find((line) => line.startsWith("[Error]") || line.startsWith("[Timeout]"))

	if (failureLine) return logs.trim() || failureLine
	if (!currentUrl || currentUrl === "about:blank" || currentUrl.startsWith("chrome-error:")) {
		return "Browser did not reach the requested page. Current URL: " + (currentUrl || "unavailable")
	}
	return undefined
}

export function normalizeResponsiveViewports(viewports: ResponsiveViewport[]): ResponsiveViewport[] {
	if (!Array.isArray(viewports) || viewports.length === 0 || viewports.length > MAX_VIEWPORTS) {
		throw new Error(`Responsive inspection requires between 1 and ${MAX_VIEWPORTS} viewports`)
	}
	const names = new Set<string>()
	return viewports.map((viewport) => {
		if (!viewport || typeof viewport.name !== "string" || !viewport.name.trim() || viewport.name.length > 64) {
			throw new Error("Each responsive viewport requires a name of at most 64 characters")
		}
		const name = viewport.name.trim()
		if (names.has(name)) throw new Error("Responsive viewport names must be unique")
		names.add(name)
		if (!Number.isSafeInteger(viewport.width) || viewport.width < 240 || viewport.width > 7680 ||
			!Number.isSafeInteger(viewport.height) || viewport.height < 240 || viewport.height > 4320) {
			throw new Error(`Invalid dimensions for responsive viewport "${name}"`)
		}
		return { name, width: viewport.width, height: viewport.height }
	})
}

/**
 * Measures document overflow at explicit viewport sizes using the active Puppeteer page.
 * The original viewport is restored even when a measurement fails.
 */
export async function inspectResponsivePage(
	page: Page,
	requestedViewports: ResponsiveViewport[],
): Promise<ResponsiveInspectionReport> {
	const viewports = normalizeResponsiveViewports(requestedViewports)
	const originalViewport = page.viewport()
	const results: ResponsiveViewportResult[] = []

	try {
		for (const viewport of viewports) {
			await page.setViewport({ width: viewport.width, height: viewport.height })
			const dimensions = await page.evaluate(() => {
				const root = document.documentElement
				const body = document.body
				return {
					documentWidth: Math.max(root?.scrollWidth ?? 0, body?.scrollWidth ?? 0, window.innerWidth),
					documentHeight: Math.max(root?.scrollHeight ?? 0, body?.scrollHeight ?? 0, window.innerHeight),
				}
			})
			results.push({
				...viewport,
				documentWidth: dimensions.documentWidth,
				documentHeight: dimensions.documentHeight,
				horizontalOverflow: dimensions.documentWidth > viewport.width + 1,
			})
		}
	} finally {
		await page.setViewport(originalViewport)
	}

	const overflowingViewportCount = results.filter((result) => result.horizontalOverflow).length
	return {
		inspectedAt: new Date().toISOString(),
		viewports: results,
		passedViewportCount: results.length - overflowingViewportCount,
		overflowingViewportCount,
	}
}

/** Formats measured browser evidence without claiming visual defects beyond horizontal overflow. */
export function formatResponsiveInspectionReport(report: ResponsiveInspectionReport): string {
	const lines = [
		"# Responsive inspection",
		"",
		`- Inspected at: ${report.inspectedAt}`,
		`- Viewports checked: ${report.viewports.length}`,
		`- No horizontal overflow: ${report.passedViewportCount}`,
		`- Horizontal overflow detected: ${report.overflowingViewportCount}`,
	]
	for (const viewport of report.viewports) {
		lines.push(
			"",
			`## ${viewport.name} (${viewport.width} × ${viewport.height})`,
			`- Document dimensions: ${viewport.documentWidth} × ${viewport.documentHeight}`,
			`- Horizontal overflow: ${viewport.horizontalOverflow ? "YES" : "NO"}`,
		)
	}
	return lines.join("\n")
}


export interface VisualDesignReference { label: string; source: string }
export interface VisualCaptureResult {
	name: string; width: number; height: number; status: "captured" | "failed"; capturedAt: string
	screenshotPath?: string; error?: string
}
export interface VisualInspectionReport {
	inspectedAt: string; outputDirectory: string; manifestPath: string; captures: VisualCaptureResult[]
	successfulCaptureCount: number; failedCaptureCount: number; designReferences: VisualDesignReference[]
}
function normalizeDesignReferences(references: VisualDesignReference[]): VisualDesignReference[] {
	if (!Array.isArray(references) || references.length > 10) throw new Error("Visual inspection accepts at most 10 design references")
	return references.map((reference) => {
		if (!reference || typeof reference.label !== "string" || typeof reference.source !== "string") {
			throw new Error("Each design reference requires a string label and source")
		}
		const label = reference.label.trim(), source = reference.source.trim()
		if (!label || label.length > 120 || !source || source.length > 2048) throw new Error("Each design reference requires a label (max 120) and source (max 2048)")
		const isWindowsDrivePath = /^[a-z]:[\\/]/i.test(source)
		const scheme = isWindowsDrivePath ? undefined : source.match(/^([a-z][a-z0-9+.-]*):/i)?.[1]?.toLowerCase()
		if (scheme && !["https", "http", "file"].includes(scheme)) throw new Error("Unsupported design reference scheme: " + scheme)
		return { label, source }
	})
}
function safeViewportFilename(name: string): string {
	return name.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "viewport"
}
/** Captures viewport screenshots; design references are metadata and are never fetched. */
export async function captureVisualInspection(
	page: Page, requestedViewports: ResponsiveViewport[], outputDirectory: string, requestedReferences: VisualDesignReference[] = [],
): Promise<VisualInspectionReport> {
	const viewports = normalizeResponsiveViewports(requestedViewports)
	const designReferences = normalizeDesignReferences(requestedReferences)
	if (!path.isAbsolute(outputDirectory)) throw new Error("Visual inspection output directory must be an absolute path")
	const resolvedOutputDirectory = path.resolve(outputDirectory)
	await mkdir(resolvedOutputDirectory, { recursive: true })
	const originalViewport = page.viewport()
	const captures: VisualCaptureResult[] = []
	const inspectedAt = new Date().toISOString()
	try {
		for (const viewport of viewports) {
			const capturedAt = new Date().toISOString()
			const filename = safeViewportFilename(viewport.name) + "-" + Date.now() + "-" + (captures.length + 1) + ".png"
			const screenshotPath = path.join(resolvedOutputDirectory, filename)
			try {
				await page.setViewport({ width: viewport.width, height: viewport.height })
				await page.screenshot({ path: screenshotPath, type: "png", fullPage: true })
				captures.push({ ...viewport, status: "captured", capturedAt, screenshotPath })
			} catch (error) {
				captures.push({ ...viewport, status: "failed", capturedAt, error: error instanceof Error ? error.message : String(error) })
			}
		}
	} finally {
		await page.setViewport(originalViewport)
	}
	const successfulCaptureCount = captures.filter((capture) => capture.status === "captured").length
	const manifestPath = path.join(resolvedOutputDirectory, "visual-inspection-manifest.json")
	const report: VisualInspectionReport = {
		inspectedAt,
		outputDirectory: resolvedOutputDirectory,
		manifestPath,
		captures,
		successfulCaptureCount,
		failedCaptureCount: captures.length - successfulCaptureCount,
		designReferences,
	}
	await writeFile(manifestPath, JSON.stringify(report, null, 2) + "\n", "utf8")
	return report
}
/** Formats captured evidence without asserting visual equivalence. */
export function formatVisualInspectionReport(report: VisualInspectionReport): string {
	const lines = ["# Visual browser inspection", "", "- Inspected at: " + report.inspectedAt,
		"- Captures successful: " + report.successfulCaptureCount, "- Captures failed: " + report.failedCaptureCount,
		"- Artifact directory: " + report.outputDirectory, "- JSON manifest: " + report.manifestPath, "", "## Screenshot evidence"]
	for (const capture of report.captures) {
		lines.push("", "### " + capture.name + " (" + capture.width + " × " + capture.height + ")",
			"- Status: " + capture.status, "- Captured at: " + capture.capturedAt)
		if (capture.screenshotPath) lines.push("- Screenshot: " + capture.screenshotPath)
		if (capture.error) lines.push("- Error: " + capture.error)
	}
	lines.push("", "## Design references", "")
	if (!report.designReferences.length) lines.push("- No design reference supplied.")
	else for (const reference of report.designReferences) lines.push("- " + reference.label + ": " + reference.source)
	lines.push("", "References are provenance metadata only; no remote source was fetched and no visual equivalence was assessed.")
	return lines.join("\n")
}
