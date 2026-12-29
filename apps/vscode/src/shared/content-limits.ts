/**
 * Content size limits to prevent massive files/responses from bricking conversations.
 * 400KB ≈ ~100,000 tokens, which is a reasonable limit for context.
 */

/** Maximum content size in bytes (400KB) */
const MAX_CONTENT_SIZE_BYTES = 400 * 1024

/**
 * Format bytes into a human-readable string (e.g., "1.5 MB", "400 KB").
 */
function formatBytes(bytes: number): string {
	if (bytes < 1024) {
		return `${bytes} B`
	}
	if (bytes < 1024 * 1024) {
		return `${(bytes / 1024).toFixed(1)} KB`
	}
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/**
 * Truncate content if it exceeds the maximum size limit.
 * Shows the beginning of the content with a clear truncation notice at the very end.
 *
 * @param content The content to potentially truncate
 * @param maxSize Maximum size in bytes (defaults to MAX_CONTENT_SIZE_BYTES)
 * @returns The original content if under limit, or truncated content with message at end
 */
export function truncateContent(content: string, maxSize: number = MAX_CONTENT_SIZE_BYTES): string {
	if (content.length <= maxSize) {
		return content
	}

	const truncatedContent = content.slice(0, maxSize)
	const truncatedAmount = content.length - maxSize

	return `${truncatedContent}\n\n---\n\n[FILE TRUNCATED: This content is ${formatBytes(content.length)} but only the first ${formatBytes(maxSize)} is shown (${formatBytes(truncatedAmount)} truncated). Use search_files to find specific patterns, or execute_command with grep/head/tail for targeted reading.]`
}

/**
 * Maximum characters of an MCP response kept in a chat row. Chat rows are part of the
 * extension state that is serialized and posted to the webview on every update, so an
 * uncapped multi-MB response is re-sent for the rest of the task and freezes the window.
 */
export const MAX_MCP_RESPONSE_DISPLAY_CHARS = 100_000

/** Matches the characters that end a URL in the webview's rich MCP display. */
const URI_DELIMITER = /[\s<>"']/

/** Whether cutting `text` at `index` would split an inline `data:image` URI. */
function splitsImageDataUri(text: string, index: number): boolean {
	const start = text.lastIndexOf("data:image", index - 1)
	return start !== -1 && !URI_DELIMITER.test(text.slice(start, index + 1))
}

/** Whether cutting `text` at `index` would split a surrogate pair. */
function splitsSurrogatePair(text: string, index: number): boolean {
	return /^[\uD800-\uDBFF][\uDC00-\uDFFF]$/.test(text.slice(index - 1, index + 1))
}

/**
 * Cap an MCP response for display, keeping its start and end. The model and the persisted
 * transcript use the tool result itself, so they are not affected.
 *
 * An inline image that falls on a cut is dropped whole, because a partial data URI would
 * render as a broken image.
 */
export function truncateMcpResponseForDisplay(text: string, maxChars: number = MAX_MCP_RESPONSE_DISPLAY_CHARS): string {
	if (text.length <= maxChars) {
		return text
	}

	let headEnd = Math.ceil(maxChars / 2)
	let tailStart = text.length - Math.floor(maxChars / 2)

	if (splitsImageDataUri(text, headEnd)) {
		headEnd = text.lastIndexOf("data:image", headEnd - 1)
	} else if (splitsSurrogatePair(text, headEnd)) {
		headEnd--
	}

	if (splitsImageDataUri(text, tailStart)) {
		const remaining = text.slice(tailStart).search(URI_DELIMITER)
		tailStart = remaining === -1 ? text.length : tailStart + remaining
	} else if (splitsSurrogatePair(text, tailStart)) {
		tailStart++
	}

	const omitted = tailStart - headEnd
	return `${text.slice(0, headEnd)}\n\n[... ${omitted} of ${text.length} characters not shown in chat ...]\n\n${text.slice(tailStart)}`
}
