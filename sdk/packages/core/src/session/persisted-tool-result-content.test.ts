import { type AgentMessage, toAiSdkToolResultOutput } from "@cline/shared";
import { describe, expect, it } from "vitest";
import {
	agentMessagesToMessages,
	messagesToAgentMessages,
} from "../runtime/config/agent-message-codec";
import { toPersistedToolResultContent } from "./persisted-tool-result-content";
import { MessageBuilder } from "./services/message-builder";
import { prepareToolResultPreview } from "./services/tool-result-cache";

const png = Buffer.from("first-png-bytes").toString("base64");
const jpeg = Buffer.from("second-jpeg-bytes").toString("base64");

describe("toPersistedToolResultContent with MCP results", () => {
	it("turns a single MCP image into a native image block", () => {
		expect(
			toPersistedToolResultContent({
				content: [{ type: "image", data: png, mimeType: "image/png" }],
			}),
		).toEqual([{ type: "image", data: png, mediaType: "image/png" }]);
	});

	it("keeps every image of a result with several images", () => {
		expect(
			toPersistedToolResultContent({
				content: [
					{ type: "image", data: png, mimeType: "image/png" },
					{ type: "image", data: jpeg, mimeType: "image/jpeg" },
				],
			}),
		).toEqual([
			{ type: "image", data: png, mediaType: "image/png" },
			{ type: "image", data: jpeg, mediaType: "image/jpeg" },
		]);
	});

	it("keeps text order, other block types, structuredContent and _meta in mixed results", () => {
		const resource = {
			type: "resource",
			resource: {
				uri: "file:///scene.blend",
				mimeType: "text/plain",
				text: "s",
			},
		};
		const resourceLink = {
			type: "resource_link",
			uri: "file:///render.png",
			name: "render",
		};
		const audio = { type: "audio", data: "QUJD", mimeType: "audio/wav" };
		expect(
			toPersistedToolResultContent({
				content: [
					{ type: "text", text: "Viewport:" },
					{ type: "image", data: png, mimeType: "image/png" },
					{ type: "text", text: "Camera:" },
					{ type: "image", data: jpeg, mimeType: "image/jpeg" },
					resource,
					resourceLink,
					audio,
				],
				structuredContent: { objects: 3 },
				_meta: { trace: "t-1" },
				isError: false,
			}),
		).toEqual([
			{ type: "text", text: "Viewport:" },
			{ type: "image", data: png, mediaType: "image/png" },
			{ type: "text", text: "Camera:" },
			{ type: "image", data: jpeg, mediaType: "image/jpeg" },
			{ type: "text", text: JSON.stringify(resource) },
			{ type: "text", text: JSON.stringify(resourceLink) },
			{ type: "text", text: JSON.stringify(audio) },
			{
				type: "text",
				text: JSON.stringify({
					structuredContent: { objects: 3 },
					_meta: { trace: "t-1" },
					isError: false,
				}),
			},
		]);
	});

	it("keeps text-only results in their historical JSON form", () => {
		const output = {
			content: [{ type: "text", text: "done" }],
			structuredContent: { ok: true },
		};
		expect(toPersistedToolResultContent(output)).toBe(JSON.stringify(output));
	});

	it("keeps error results in their historical JSON form, even with images", () => {
		const output = {
			content: [
				{ type: "text", text: "render failed" },
				{ type: "image", data: png, mimeType: "image/png" },
			],
			isError: true,
		};
		expect(toPersistedToolResultContent(output)).toBe(JSON.stringify(output));
	});

	it("does not treat malformed image blocks as images", () => {
		const output = { content: [{ type: "image", data: png }] };
		expect(toPersistedToolResultContent(output)).toBe(JSON.stringify(output));
	});
});

describe("MCP image results on the way to the model", () => {
	const mcpOutput = {
		content: [
			{ type: "text", text: "Viewport screenshot" },
			{ type: "image", data: png, mimeType: "image/png" },
		],
		structuredContent: { width: 1 },
	};

	function modelOutputAfterRequestPreparation(): unknown {
		// Mirrors SessionRuntimeOrchestrator.prepareMessagesForModelRequest.
		const messages: AgentMessage[] = [
			{
				id: "call",
				role: "assistant",
				createdAt: 1,
				content: [
					{
						type: "tool-call",
						toolCallId: "shot-1",
						toolName: "blender__get_viewport_screenshot",
						input: {},
					},
				],
			},
			{
				id: "result",
				role: "tool",
				createdAt: 2,
				content: [
					{
						type: "tool-result",
						toolCallId: "shot-1",
						toolName: "blender__get_viewport_screenshot",
						output: mcpOutput,
					},
				],
			},
		];
		const builder = new MessageBuilder({
			getToolResultRecovery: () => ({ uri: "cache://shot-1" }),
		});
		const prepared = messagesToAgentMessages(
			builder.buildForApi(agentMessagesToMessages(messages)),
		);
		const part = prepared
			.flatMap((message) => message.content)
			.find((p) => p.type === "tool-result");
		if (part?.type !== "tool-result") throw new Error("tool result missing");
		return part.output;
	}

	it("reaches the AI SDK formatter as native image content, not base64 text", () => {
		const formatted = toAiSdkToolResultOutput(
			modelOutputAfterRequestPreparation(),
		) as { type: string; value: Array<Record<string, unknown>> };

		expect(formatted.type).toBe("content");
		expect(formatted.value).toEqual([
			{ type: "text", text: "Viewport screenshot" },
			{
				type: "file",
				data: { type: "data", data: png },
				mediaType: "image/png",
			},
			{
				type: "text",
				text: JSON.stringify({ structuredContent: { width: 1 } }),
			},
		]);
	});

	it("keeps the size preview small so the oversized-result cache does not truncate it", () => {
		const { text, images } = prepareToolResultPreview(
			toPersistedToolResultContent(mcpOutput),
		);
		expect(images).toEqual([
			{ type: "image", data: png, mediaType: "image/png" },
		]);
		expect(text).not.toContain(png);
	});
});
