import type { SdkInitialMessages } from "./session-host"

type GenericContentBlock = Record<string, unknown>

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value)
}

function toBlocks(content: unknown): GenericContentBlock[] {
	if (Array.isArray(content)) {
		return content.filter(isRecord)
	}
	if (typeof content === "string") {
		return [{ type: "text", text: content }]
	}
	return []
}

interface ToolUseReference {
	id: string
	name?: string
}

function getToolUses(content: unknown): ToolUseReference[] {
	if (!Array.isArray(content)) {
		return []
	}

	const toolUses: ToolUseReference[] = []
	for (const block of content) {
		if (!isRecord(block)) {
			continue
		}
		if (block.type === "tool_use" && typeof block.id === "string") {
			toolUses.push({
				id: block.id,
				name: typeof block.name === "string" && block.name.length > 0 ? block.name : undefined,
			})
		}
	}
	return toolUses
}

function isToolResultForId(block: GenericContentBlock, toolUseId: string): boolean {
	return block.type === "tool_result" && block.tool_use_id === toolUseId
}

const MIGRATION_MISSING_TOOL_RESULT_TEXT = "[migration] Tool result missing in legacy conversation history."

function createMissingToolResult(toolUseId: string, toolName?: string): GenericContentBlock {
	return {
		type: "tool_result",
		tool_use_id: toolUseId,
		...(toolName ? { name: toolName } : {}),
		content: MIGRATION_MISSING_TOOL_RESULT_TEXT,
	}
}

function withToolResultName(block: GenericContentBlock, toolName?: string): GenericContentBlock {
	if (!toolName || typeof block.name === "string") {
		return block
	}
	return { ...block, name: toolName }
}

function isMigrationPlaceholderToolResult(block: GenericContentBlock): boolean {
	return block.type === "tool_result" && block.content === MIGRATION_MISSING_TOOL_RESULT_TEXT
}

/** Index of the assistant message that owns each tool_use id. */
function toolUseOwnerIndex(messages: unknown[]): Map<string, number> {
	const owners = new Map<string, number>()
	for (let i = 0; i < messages.length; i++) {
		const message = messages[i]
		if (!isRecord(message) || message.role !== "assistant") {
			continue
		}
		for (const toolUse of getToolUses(message.content)) {
			owners.set(toolUse.id, i)
		}
	}
	return owners
}

/** True when only user messages separate the owner from the result. */
function isInsideOwnerSpan(messages: unknown[], ownerIndex: number, messageIndex: number): boolean {
	if (messageIndex <= ownerIndex) {
		return false
	}
	for (let i = ownerIndex + 1; i < messageIndex; i++) {
		const message = messages[i]
		if (!isRecord(message) || message.role !== "user") {
			return false
		}
	}
	return true
}

/**
 * Whether history keeps a tool_result away from the assistant that owns the
 * tool_use, or repeats it. OpenAI-compatible providers reject such a stream with
 * "Messages with role 'tool' must be a response to a preceding message with
 * 'tool_calls'", and the pairing pass below cannot repair it: it only fills in
 * missing results, while a misplaced or duplicated one stays where it is.
 */
function needsToolResultRelocation(messages: unknown[]): boolean {
	const owners = toolUseOwnerIndex(messages)
	if (owners.size === 0) {
		return false
	}
	const seen = new Set<string>()
	for (let i = 0; i < messages.length; i++) {
		const message = messages[i]
		if (!isRecord(message) || message.role !== "user") {
			continue
		}
		for (const block of toBlocks(message.content)) {
			if (block.type !== "tool_result" || typeof block.tool_use_id !== "string") {
				continue
			}
			const ownerIndex = owners.get(block.tool_use_id)
			if (ownerIndex === undefined) {
				continue
			}
			if (seen.has(block.tool_use_id) || !isInsideOwnerSpan(messages, ownerIndex, i)) {
				return true
			}
			seen.add(block.tool_use_id)
		}
	}
	return false
}

/**
 * Moves every tool_result right after the assistant that owns its tool_use and
 * keeps a single payload per id. A real payload wins over the migration stub:
 * an interrupted turn that was resumed several times otherwise accumulates one
 * stub per resume and leaves the real result behind an assistant error message.
 */
function relocateToolResults(messages: unknown[]): unknown[] {
	const owners = toolUseOwnerIndex(messages)
	if (owners.size === 0) {
		return messages
	}

	const chosen = new Map<string, GenericContentBlock>()
	const stripped: unknown[] = []
	// A message that used to carry results keeps them first when they are put
	// back; every other user text stays a separate turn, because the provider
	// adapter emits text before tool results inside one message.
	const carriedResults = new WeakSet<object>()

	for (const message of messages) {
		if (!isRecord(message) || message.role !== "user" || !Array.isArray(message.content)) {
			stripped.push(message)
			continue
		}
		const kept: unknown[] = []
		let removed = false
		for (const block of message.content) {
			if (
				!isRecord(block) ||
				block.type !== "tool_result" ||
				typeof block.tool_use_id !== "string" ||
				!owners.has(block.tool_use_id)
			) {
				kept.push(block)
				continue
			}
			removed = true
			const previous = chosen.get(block.tool_use_id)
			if (!previous || (isMigrationPlaceholderToolResult(previous) && !isMigrationPlaceholderToolResult(block))) {
				chosen.set(block.tool_use_id, block)
			}
		}
		if (!removed) {
			stripped.push(message)
		} else if (kept.length > 0) {
			const next = { ...message, content: kept }
			carriedResults.add(next)
			stripped.push(next)
		}
	}

	const relocated: unknown[] = []
	for (let i = 0; i < stripped.length; i++) {
		const message = stripped[i]
		relocated.push(message)
		if (!isRecord(message) || message.role !== "assistant") {
			continue
		}
		const batch = getToolUses(message.content)
			.filter((toolUse) => chosen.has(toolUse.id))
			.map((toolUse) => withToolResultName(chosen.get(toolUse.id) as GenericContentBlock, toolUse.name))
		if (batch.length === 0) {
			continue
		}
		const next = stripped[i + 1]
		const nextBlocks = isRecord(next) && next.role === "user" ? toBlocks(next.content) : []
		if (
			isRecord(next) &&
			next.role === "user" &&
			carriedResults.has(next) &&
			!nextBlocks.some((block) => block.type === "tool_result")
		) {
			// Keep the established shape: results first, then the user text that
			// shared the message with them.
			relocated.push({ ...next, content: [...batch, ...nextBlocks] })
			i += 1
			continue
		}
		relocated.push({ role: "user", content: batch })
	}

	return relocated
}

/**
 * Ensures pre-SDK conversation messages satisfy strict tool-use pairing rules.
 *
 * SDK runtime validation expects every assistant tool_use block to have matching
 * tool_result blocks at the start of the following user message. Legacy
 * conversations (especially interrupted turns) can miss these blocks, causing
 * "Tool result is missing for tool call ..." errors on resume.
 */
export function sanitizeInitialMessagesForSessionStart(messages: SdkInitialMessages): SdkInitialMessages
export function sanitizeInitialMessagesForSessionStart(messages: unknown[]): unknown[]
export function sanitizeInitialMessagesForSessionStart(messages: unknown[]): unknown[] {
	if (messages.length === 0) {
		return messages
	}

	const source = needsToolResultRelocation(messages) ? relocateToolResults(messages) : messages
	const sanitized = [...source]
	let changed = source !== messages

	for (let i = 0; i < sanitized.length; i++) {
		const assistantMessage = sanitized[i]
		if (!isRecord(assistantMessage) || assistantMessage.role !== "assistant") {
			continue
		}

		const toolUses = getToolUses(assistantMessage.content)
		if (toolUses.length === 0) {
			continue
		}
		const toolUseIds = toolUses.map((toolUse) => toolUse.id)
		const toolUseNames = new Map(toolUses.map((toolUse) => [toolUse.id, toolUse.name]))

		const next = sanitized[i + 1]
		if (!isRecord(next) || next.role !== "user") {
			// Insert a synthetic user message with placeholder tool results so
			// the message stream remains valid for SDK parsing.
			sanitized.splice(i + 1, 0, {
				role: "user",
				content: toolUses.map((toolUse) => createMissingToolResult(toolUse.id, toolUse.name)),
			})
			changed = true
			i += 1
			continue
		}

		// Collect tool_result blocks from ALL consecutive user messages after
		// the assistant.  The SDK persists each parallel tool result as a
		// separate user message, so we must scan beyond just `i + 1`.
		const toolUseIdSet = new Set(toolUseIds)
		const matchingToolResults = new Map<string, GenericContentBlock>()
		const otherBlocks: GenericContentBlock[] = []
		let userSpan = 0 // how many consecutive user messages we consumed

		for (let j = i + 1; j < sanitized.length; j++) {
			const msg = sanitized[j]
			if (!isRecord(msg) || msg.role !== "user") {
				break
			}

			const blocks = toBlocks(msg.content)
			for (const block of blocks) {
				let matched = false
				for (const toolUseId of toolUseIds) {
					if (!matchingToolResults.has(toolUseId) && isToolResultForId(block, toolUseId)) {
						matchingToolResults.set(toolUseId, withToolResultName(block, toolUseNames.get(toolUseId)))
						matched = true
						break
					}
				}
				if (!matched) {
					// Keep non-matching tool_results (for other tool_use IDs)
					// and any non-tool content.
					if (
						block.type === "tool_result" &&
						typeof block.tool_use_id === "string" &&
						toolUseIdSet.has(block.tool_use_id)
					) {
						// Duplicate tool_result for an ID we already matched — skip it
					} else {
						otherBlocks.push(block)
					}
				}
			}
			userSpan++
		}

		const missingToolResultIds = toolUseIds.filter((toolUseId) => !matchingToolResults.has(toolUseId))
		const orderedToolResults = toolUseIds.map(
			(toolUseId) => matchingToolResults.get(toolUseId) ?? createMissingToolResult(toolUseId, toolUseNames.get(toolUseId)),
		)

		// If we had to synthesize missing tool_result blocks (or are carrying the
		// migration placeholder from a previous resume attempt), keep the immediate
		// response message strictly tool_result-only for maximum provider compatibility.
		// Move any existing non-tool-result content into a follow-up user message.
		const hasMigrationPlaceholder = orderedToolResults.some(isMigrationPlaceholderToolResult)
		if (missingToolResultIds.length > 0 || hasMigrationPlaceholder || userSpan > 1) {
			// Replace the span of user messages with a single consolidated message
			sanitized.splice(i + 1, userSpan, {
				...next,
				content: orderedToolResults,
			})
			if (otherBlocks.length > 0) {
				sanitized.splice(i + 2, 0, {
					role: "user",
					content: otherBlocks,
				})
				i += 1
			}
			changed = true
			continue
		}

		const newContent = [...orderedToolResults, ...otherBlocks]
		const originalBlocks = toBlocks(next.content)
		const differsInLength = newContent.length !== originalBlocks.length
		const differsInOrder = !differsInLength && newContent.some((block, index) => block !== originalBlocks[index])
		if (differsInLength || differsInOrder) {
			sanitized[i + 1] = {
				...next,
				content: newContent,
			}
			changed = true
		}
	}

	return changed ? sanitized : messages
}
