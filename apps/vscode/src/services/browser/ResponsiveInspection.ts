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

function normalizeViewports(viewports: ResponsiveViewport[]): ResponsiveViewport[] {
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
	const viewports = normalizeViewports(requestedViewports)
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
