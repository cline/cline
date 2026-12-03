import type {
	ImageContent,
	TextContent,
	ToolResultContent,
} from "@cline/shared";

/**
 * Preserve the runtime tool-output serialization used by canonical session
 * persistence. This intentionally remains internal to Core because the
 * historical codec accepts a wider runtime value set than the public
 * `ToolResultContent` type describes.
 */
export function toPersistedToolResultContent(
	output: unknown,
): ToolResultContent["content"] {
	if (typeof output === "string") {
		return output;
	}
	if (Array.isArray(output)) {
		// Structured local and provider tool outputs are persisted as arrays even
		// when their entries are not media/text blocks (for example Cline
		// ToolOperationResult objects and Anthropic web_search_result objects).
		return output as ToolResultContent["content"];
	}
	const mcpBlocks = mcpImageResultToBlocks(output);
	if (mcpBlocks) {
		return mcpBlocks;
	}
	// Keep this identical to the canonical AgentMessage codec. Undefined and
	// circular values intentionally retain that codec's existing behavior.
	return JSON.stringify(output) as ToolResultContent["content"];
}

type McpImageBlock = { type: "image"; data: string; mimeType: string };

function isMcpImageBlock(block: unknown): block is McpImageBlock {
	if (!block || typeof block !== "object") {
		return false;
	}
	const b = block as Record<string, unknown>;
	return (
		b.type === "image" &&
		typeof b.data === "string" &&
		typeof b.mimeType === "string"
	);
}

/**
 * MCP `tools/call` results carry images as `{type:"image", data, mimeType}`
 * inside `content`. Stringifying the whole result would hand the model the
 * base64 bytes as text, so a successful result with images becomes text and
 * image blocks that the provider formatters send as native image input.
 * Nothing else is dropped: other content blocks (audio, resource,
 * resource_link, ...) and the remaining result fields (`structuredContent`,
 * `_meta`, ...) stay visible to the model as JSON text. Text-only and error
 * results keep the historical JSON-string form.
 */
function mcpImageResultToBlocks(
	output: unknown,
): Array<TextContent | ImageContent> | undefined {
	if (!output || typeof output !== "object") {
		return undefined;
	}
	const { content, ...rest } = output as Record<string, unknown>;
	if (
		rest.isError === true ||
		!Array.isArray(content) ||
		!content.some(isMcpImageBlock)
	) {
		return undefined;
	}
	const blocks: Array<TextContent | ImageContent> = content.map(
		(block): TextContent | ImageContent => {
			if (isMcpImageBlock(block)) {
				return { type: "image", data: block.data, mediaType: block.mimeType };
			}
			const b = block as { type?: unknown; text?: unknown } | null;
			if (b?.type === "text" && typeof b.text === "string") {
				return { type: "text", text: b.text };
			}
			return { type: "text", text: JSON.stringify(block) };
		},
	);
	const restText = JSON.stringify(rest);
	if (restText !== "{}") {
		blocks.push({ type: "text", text: restText });
	}
	return blocks;
}
