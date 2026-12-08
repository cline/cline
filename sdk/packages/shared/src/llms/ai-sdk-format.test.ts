import { describe, expect, it } from "vitest";
import {
	EMPTY_CONTENT_TEXT,
	formatMessagesForAiSdk,
	sanitizeSurrogates,
	toAiSdkToolResultOutput,
} from "./ai-sdk-format";
import { IMAGE_UNSUPPORTED_PLACEHOLDER } from "./media";

describe("formatMessagesForAiSdk", () => {
	const imageData = (byteLength: number, fill = 1) =>
		Buffer.alloc(byteLength, fill).toString("base64");

	it("omits empty system messages", () => {
		const messages = formatMessagesForAiSdk("", [
			{
				role: "user",
				content: [{ type: "text", text: "hey" }],
			},
		]);

		expect(messages).toEqual([
			{
				role: "user",
				content: [{ type: "text", text: "hey" }],
			},
		]);
	});

	it("omits whitespace-only system messages", () => {
		const messages = formatMessagesForAiSdk("   \n\t  ", [
			{
				role: "user",
				content: [{ type: "text", text: "hey" }],
			},
		]);

		expect(messages).toEqual([
			{
				role: "user",
				content: [{ type: "text", text: "hey" }],
			},
		]);
	});

	it("replaces empty string user and assistant messages with explicit error text", () => {
		const messages = formatMessagesForAiSdk(undefined, [
			{ role: "user", content: "" },
			{ role: "assistant", content: "   \n\t  " },
			{ role: "user", content: [{ type: "text", text: "continue" }] },
		]);

		expect(messages).toEqual([
			{
				role: "user",
				content: [{ type: "text", text: EMPTY_CONTENT_TEXT }],
			},
			{
				role: "assistant",
				content: [{ type: "text", text: EMPTY_CONTENT_TEXT }],
			},
			{
				role: "user",
				content: [{ type: "text", text: "continue" }],
			},
		]);
	});

	it("replaces empty content arrays with explicit error text", () => {
		const messages = formatMessagesForAiSdk(undefined, [
			{ role: "assistant", content: [] },
		]);

		expect(messages).toEqual([
			{
				role: "assistant",
				content: [{ type: "text", text: EMPTY_CONTENT_TEXT }],
			},
		]);
	});

	it("replaces messages whose parts are all empty text with explicit error text", () => {
		const messages = formatMessagesForAiSdk(undefined, [
			{ role: "user", content: [{ type: "text", text: "" }] },
			{
				role: "user",
				content: [
					{ type: "text", text: "   \n\t  " },
					{ type: "text", text: "" },
				],
			},
		]);

		expect(messages).toEqual([
			{
				role: "user",
				content: [{ type: "text", text: EMPTY_CONTENT_TEXT }],
			},
			{
				role: "user",
				content: [{ type: "text", text: EMPTY_CONTENT_TEXT }],
			},
		]);
	});

	it("keeps messages that pair empty text with other content", () => {
		const image = imageData(16);
		const messages = formatMessagesForAiSdk(undefined, [
			{
				role: "user",
				content: [
					{ type: "text", text: "" },
					{ type: "image", image, mediaType: "image/png" },
				],
			},
		]);

		expect(messages).toEqual([
			{
				role: "user",
				content: [
					{ type: "text", text: "" },
					{ type: "file", data: image, mediaType: "image/png" },
				],
			},
		]);
	});

	it("preserves providerOptions on text parts", () => {
		const messages = formatMessagesForAiSdk(undefined, [
			{
				role: "user",
				content: [
					{
						type: "text",
						text: "cache this",
						providerOptions: {
							openrouter: { cache_control: { type: "ephemeral" } },
						},
					},
				],
			},
		]);

		expect(messages).toEqual([
			{
				role: "user",
				content: [
					{
						type: "text",
						text: "cache this",
						providerOptions: {
							openrouter: { cache_control: { type: "ephemeral" } },
						},
					},
				],
			},
		]);
	});

	it("emits tool results as tool-role messages", () => {
		const messages = formatMessagesForAiSdk(undefined, [
			{
				role: "user",
				content: [{ type: "text", text: "hey" }],
			},
			{
				role: "assistant",
				content: [
					{ type: "text", text: "I'll inspect that." },
					{
						type: "tool-call",
						toolCallId: "call_1",
						toolName: "run_commands",
						input: { commands: ["pwd"] },
					},
				],
			},
			{
				role: "user",
				content: [
					{
						type: "tool-result",
						toolCallId: "call_1",
						toolName: "run_commands",
						output: { ok: true },
					},
				],
			},
		]);

		expect(messages).toEqual([
			{
				role: "user",
				content: [{ type: "text", text: "hey" }],
			},
			{
				role: "assistant",
				content: [
					{ type: "text", text: "I'll inspect that." },
					{
						type: "tool-call",
						toolCallId: "call_1",
						toolName: "run_commands",
						input: { commands: ["pwd"] },
					},
				],
			},
			{
				role: "tool",
				content: [
					{
						type: "tool-result",
						toolCallId: "call_1",
						toolName: "run_commands",
						output: { type: "json", value: { ok: true } },
					},
				],
			},
		]);
	});

	it("splits mixed user text and tool results into valid messages", () => {
		const messages = formatMessagesForAiSdk(undefined, [
			{
				role: "assistant",
				content: [
					{
						type: "tool-call",
						toolCallId: "call_2",
						toolName: "read_file",
						input: {},
					},
				],
			},
			{
				role: "user",
				content: [
					{ type: "text", text: "Here is the tool output." },
					{
						type: "tool-result",
						toolCallId: "call_2",
						toolName: "read_file",
						output: "contents",
					},
				],
			},
		]);

		expect(messages).toEqual([
			{
				role: "assistant",
				content: [
					{
						type: "tool-call",
						toolCallId: "call_2",
						toolName: "read_file",
						input: {},
					},
				],
			},
			{
				role: "user",
				content: [{ type: "text", text: "Here is the tool output." }],
			},
			{
				role: "tool",
				content: [
					{
						type: "tool-result",
						toolCallId: "call_2",
						toolName: "read_file",
						output: { type: "text", value: "contents" },
					},
				],
			},
		]);
	});

	it("forwards image content blocks as AI SDK content file parts", () => {
		const messages = formatMessagesForAiSdk(undefined, [
			{
				role: "assistant",
				content: [
					{
						type: "tool-call",
						toolCallId: "call_img",
						toolName: "read_file",
						input: {},
					},
				],
			},
			{
				role: "user",
				content: [
					{
						type: "tool-result",
						toolCallId: "call_img",
						toolName: "read_file",
						output: [
							{ type: "text", text: "Successfully read image" },
							{
								type: "image",
								data: "QkFTRTY0REFUQQ==",
								mediaType: "image/jpeg",
							},
						],
					},
				],
			},
		]);

		expect(messages).toEqual([
			{
				role: "assistant",
				content: [
					{
						type: "tool-call",
						toolCallId: "call_img",
						toolName: "read_file",
						input: {},
					},
				],
			},
			{
				role: "tool",
				content: [
					{
						type: "tool-result",
						toolCallId: "call_img",
						toolName: "read_file",
						output: {
							type: "content",
							value: [
								{ type: "text", text: "Successfully read image" },
								{
									type: "file",
									data: { type: "data", data: "QkFTRTY0REFUQQ==" },
									mediaType: "image/jpeg",
								},
							],
						},
					},
				],
			},
		]);
	});

	it("extracts nested image content blocks from a read_files tool result", () => {
		// `read_files` returns its output as a `ToolOperationResult[]` whose
		// `result` is a content-block array `[{type:'text'}, {type:'image'}]`.
		// `formatMessagesForAiSdk` (via `toAiSdkToolResultOutput`) must walk
		// the tree, hoist any nested image blocks out as native `file`
		// content parts, and forward the remaining metadata as a JSON-encoded
		// text block so the model receives multimodal input rather than a
		// JSON-stringified base64 blob.
		const messages = formatMessagesForAiSdk(undefined, [
			{
				role: "assistant",
				content: [
					{
						type: "tool-call",
						toolCallId: "call_img",
						toolName: "read_files",
						input: { files: [{ path: "/tmp/image.jpg" }] },
					},
				],
			},
			{
				role: "user",
				content: [
					{
						type: "tool-result",
						toolCallId: "call_img",
						toolName: "read_files",
						output: [
							{
								query: "/tmp/image.jpg",
								result: [
									{ type: "text", text: "Successfully read image" },
									{
										type: "image",
										data: "QkFTRTY0REFUQQ==",
										mediaType: "image/jpeg",
									},
								],
								success: true,
							},
						],
					},
				],
			},
		]);

		expect(messages).toEqual([
			{
				role: "assistant",
				content: [
					{
						type: "tool-call",
						toolCallId: "call_img",
						toolName: "read_files",
						input: { files: [{ path: "/tmp/image.jpg" }] },
					},
				],
			},
			{
				role: "tool",
				content: [
					{
						type: "tool-result",
						toolCallId: "call_img",
						toolName: "read_files",
						output: {
							type: "content",
							value: [
								{
									type: "text",
									text: JSON.stringify([
										{
											query: "/tmp/image.jpg",
											result: ["Successfully read image"],
											success: true,
										},
									]),
								},
								{
									type: "file",
									data: { type: "data", data: "QkFTRTY0REFUQQ==" },
									mediaType: "image/jpeg",
								},
							],
						},
					},
				],
			},
		]);
	});

	it("sanitizes nested strings before stringifying extracted image metadata", () => {
		const output = toAiSdkToolResultOutput({
			query: "bad\uD800name.jpg",
			result: [
				{ type: "text", text: "Successfully read image" },
				{
					type: "image",
					data: "QkFTRTY0REFUQQ==",
					mediaType: "image/jpeg",
				},
			],
			success: true,
		});

		expect(output).toEqual({
			type: "content",
			value: [
				{
					type: "text",
					text: JSON.stringify({
						query: "bad\uFFFDname.jpg",
						result: ["Successfully read image"],
						success: true,
					}),
				},
				{
					type: "file",
					data: { type: "data", data: "QkFTRTY0REFUQQ==" },
					mediaType: "image/jpeg",
				},
			],
		});
	});

	it("extracts every nested image block from a multi-file read_files tool result", () => {
		// Regression: a `read_files` call with multiple image paths returns
		// a single `ToolOperationResult[]` whose entries each carry one
		// `{type:'image', data, mediaType}` block. All of them must end up
		// as native `file` content parts attached to the tool-result.
		// Previously only the first was preserved (or all were lost on the
		// SDK-direct path), causing the model to "see" the wrong image set.
		const messages = formatMessagesForAiSdk(undefined, [
			{
				role: "assistant",
				content: [
					{
						type: "tool-call",
						toolCallId: "call_imgs",
						toolName: "read_files",
						input: {
							files: [{ path: "/tmp/image.jpg" }, { path: "/tmp/image2.png" }],
						},
					},
				],
			},
			{
				role: "user",
				content: [
					{
						type: "tool-result",
						toolCallId: "call_imgs",
						toolName: "read_files",
						output: [
							{
								query: "/tmp/image.jpg",
								result: [
									{ type: "text", text: "Successfully read image" },
									{
										type: "image",
										data: "SlBFR0RBVEE=",
										mediaType: "image/jpeg",
									},
								],
								success: true,
							},
							{
								query: "/tmp/image2.png",
								result: [
									{ type: "text", text: "Successfully read image" },
									{
										type: "image",
										data: "UE5HREFUQQ==",
										mediaType: "image/png",
									},
								],
								success: true,
							},
						],
					},
				],
			},
		]);

		// Both images must end up as file content parts on the
		// tool-result output, and no orphaned image messages may remain.
		expect(messages).toEqual([
			{
				role: "assistant",
				content: [
					{
						type: "tool-call",
						toolCallId: "call_imgs",
						toolName: "read_files",
						input: {
							files: [{ path: "/tmp/image.jpg" }, { path: "/tmp/image2.png" }],
						},
					},
				],
			},
			{
				role: "tool",
				content: [
					{
						type: "tool-result",
						toolCallId: "call_imgs",
						toolName: "read_files",
						output: {
							type: "content",
							value: [
								{
									type: "text",
									text: JSON.stringify([
										{
											query: "/tmp/image.jpg",
											result: ["Successfully read image"],
											success: true,
										},
										{
											query: "/tmp/image2.png",
											result: ["Successfully read image"],
											success: true,
										},
									]),
								},
								{
									type: "file",
									data: { type: "data", data: "SlBFR0RBVEE=" },
									mediaType: "image/jpeg",
								},
								{
									type: "file",
									data: { type: "data", data: "UE5HREFUQQ==" },
									mediaType: "image/png",
								},
							],
						},
					},
				],
			},
		]);
	});

	it("merges adjacent tool-result messages into one tool message", () => {
		const messages = formatMessagesForAiSdk(undefined, [
			{
				role: "assistant",
				content: [
					{
						type: "tool-call",
						toolCallId: "call_text",
						toolName: "read_file",
						input: { path: "/tmp/a.txt" },
					},
					{
						type: "tool-call",
						toolCallId: "call_image",
						toolName: "read_file",
						input: { path: "/tmp/image.jpg" },
					},
				],
			},
			{
				role: "tool",
				content: [
					{
						type: "tool-result",
						toolCallId: "call_text",
						toolName: "read_file",
						output: "text contents",
					},
				],
			},
			{
				role: "tool",
				content: [
					{
						type: "tool-result",
						toolCallId: "call_image",
						toolName: "read_file",
						output: [
							{ type: "text", text: "Successfully read image" },
							{
								type: "image",
								data: "QkFTRTY0REFUQQ==",
								mediaType: "image/jpeg",
							},
						],
					},
				],
			},
		]);

		expect(messages).toEqual([
			{
				role: "assistant",
				content: [
					{
						type: "tool-call",
						toolCallId: "call_text",
						toolName: "read_file",
						input: { path: "/tmp/a.txt" },
					},
					{
						type: "tool-call",
						toolCallId: "call_image",
						toolName: "read_file",
						input: { path: "/tmp/image.jpg" },
					},
				],
			},
			{
				role: "tool",
				content: [
					{
						type: "tool-result",
						toolCallId: "call_text",
						toolName: "read_file",
						output: { type: "text", value: "text contents" },
					},
					{
						type: "tool-result",
						toolCallId: "call_image",
						toolName: "read_file",
						output: {
							type: "content",
							value: [
								{ type: "text", text: "Successfully read image" },
								{
									type: "file",
									data: { type: "data", data: "QkFTRTY0REFUQQ==" },
									mediaType: "image/jpeg",
								},
							],
						},
					},
				],
			},
		]);
	});

	it("falls back to json for non-content arrays", () => {
		const messages = formatMessagesForAiSdk(undefined, [
			{
				role: "assistant",
				content: [
					{
						type: "tool-call",
						toolCallId: "call_json",
						toolName: "list_things",
						input: {},
					},
				],
			},
			{
				role: "user",
				content: [
					{
						type: "tool-result",
						toolCallId: "call_json",
						toolName: "list_things",
						output: [{ type: "unknown" }, { foo: "bar" }],
					},
				],
			},
		]);

		expect(messages).toEqual([
			{
				role: "assistant",
				content: [
					{
						type: "tool-call",
						toolCallId: "call_json",
						toolName: "list_things",
						input: {},
					},
				],
			},
			{
				role: "tool",
				content: [
					{
						type: "tool-result",
						toolCallId: "call_json",
						toolName: "list_things",
						output: {
							type: "json",
							value: [{ type: "unknown" }, { foo: "bar" }],
						},
					},
				],
			},
		]);
	});

	it("never emits content output for errors", () => {
		const image = "QkFTRTY0REFUQQ==";
		const messages = formatMessagesForAiSdk(undefined, [
			{
				role: "assistant",
				content: [
					{
						type: "tool-call",
						toolCallId: "call_err",
						toolName: "read_file",
						input: {},
					},
				],
			},
			{
				role: "user",
				content: [
					{
						type: "tool-result",
						toolCallId: "call_err",
						toolName: "read_file",
						isError: true,
						output: [
							{ type: "text", text: "boom" },
							{
								type: "image",
								data: image,
								mediaType: "image/jpeg",
							},
						],
					},
				],
			},
		]);

		expect(messages).toEqual([
			{
				role: "assistant",
				content: [
					{
						type: "tool-call",
						toolCallId: "call_err",
						toolName: "read_file",
						input: {},
					},
				],
			},
			{
				role: "tool",
				content: [
					{
						type: "tool-result",
						toolCallId: "call_err",
						toolName: "read_file",
						output: {
							type: "error-json",
							value: ["boom", "[media omitted: invalid or exceeds size limit]"],
						},
					},
				],
			},
		]);
		expect(JSON.stringify(messages)).not.toContain(image);
	});

	it("preserves providerOptions on reasoning parts", () => {
		const messages = formatMessagesForAiSdk(undefined, [
			{
				role: "assistant",
				content: [
					{
						type: "reasoning",
						text: "thinking",
						providerOptions: {
							anthropic: {
								signature: "sig_123",
							},
						},
					},
				],
			},
		]);

		expect(messages).toEqual([
			{
				role: "assistant",
				content: [
					{
						type: "reasoning",
						text: "thinking",
						providerOptions: {
							anthropic: {
								signature: "sig_123",
							},
						},
					},
				],
			},
		]);
	});

	it("passes through tool result output for compatibility helper", () => {
		expect(toAiSdkToolResultOutput({ ok: true })).toEqual({
			type: "json",
			value: { ok: true },
		});
		expect(toAiSdkToolResultOutput("contents")).toEqual({
			type: "text",
			value: "contents",
		});
	});

	it("does not reshape text-only structured tool result output", () => {
		expect(
			toAiSdkToolResultOutput({
				result: [{ type: "text", text: "hello" }],
			}),
		).toEqual({
			type: "json",
			value: {
				result: [{ type: "text", text: "hello" }],
			},
		});
	});

	it("replaces invalid direct user images with text placeholders before provider formatting", () => {
		const messages = formatMessagesForAiSdk(undefined, [
			{
				role: "user",
				content: [
					{ type: "text", text: "inspect" },
					{
						type: "image",
						image: "data:image/jpeg;base64,/9j/",
						mediaType: "image/png",
					},
				],
			},
		]);

		const serialized = JSON.stringify(messages);
		expect(serialized).toContain(
			"[media omitted: invalid or exceeds size limit]",
		);
		expect(serialized).not.toContain("data:image/jpeg;base64,/9j/");
	});

	it("moves generated assistant images onto the following user turn", () => {
		const image = imageData(8);
		const messages = formatMessagesForAiSdk(undefined, [
			{
				role: "user",
				content: [{ type: "text", text: "Generate an image" }],
			},
			{
				role: "assistant",
				content: [
					{ type: "text", text: "Here it is" },
					{ type: "image", image, mediaType: "image/jpeg" },
				],
			},
			{
				role: "user",
				content: [{ type: "text", text: "Tell me about the image" }],
			},
		]);

		expect(messages).toEqual([
			{
				role: "user",
				content: [{ type: "text", text: "Generate an image" }],
			},
			{
				role: "assistant",
				content: [
					{ type: "text", text: "Here it is" },
					{ type: "text", text: "[generated image]" },
				],
			},
			{
				role: "user",
				content: [
					{ type: "text", text: "Tell me about the image" },
					{ type: "file", data: image, mediaType: "image/jpeg" },
				],
			},
		]);
	});

	it("moves generated assistant images onto string user messages", () => {
		const image = imageData(8);
		const messages = formatMessagesForAiSdk(undefined, [
			{
				role: "assistant",
				content: [{ type: "image", image, mediaType: "image/png" }],
			},
			{
				role: "user",
				content: "Describe it",
			},
		]);

		expect(messages).toEqual([
			{
				role: "assistant",
				content: [{ type: "text", text: "[generated image]" }],
			},
			{
				role: "user",
				content: [
					{ type: "text", text: "Describe it" },
					{ type: "file", data: image, mediaType: "image/png" },
				],
			},
		]);
	});

	it("preserves generated assistant images across a tool-result turn", () => {
		const image = imageData(8);
		const messages = formatMessagesForAiSdk(undefined, [
			{
				role: "assistant",
				content: [
					{ type: "image", image, mediaType: "image/png" },
					{
						type: "tool-call",
						toolCallId: "call_1",
						toolName: "lookup",
						input: { query: "bee" },
					},
					{
						type: "tool-call",
						toolCallId: "call_2",
						toolName: "lookup",
						input: { query: "hive" },
					},
				],
			},
			{
				role: "tool",
				content: [
					{
						type: "tool-result",
						toolCallId: "call_1",
						toolName: "lookup",
						output: "found",
					},
				],
			},
			{
				role: "tool",
				content: [
					{
						type: "tool-result",
						toolCallId: "call_2",
						toolName: "lookup",
						output: "also found",
					},
				],
			},
		]);

		expect(messages).toEqual([
			{
				role: "assistant",
				content: [
					{ type: "text", text: "[generated image]" },
					{
						type: "tool-call",
						toolCallId: "call_1",
						toolName: "lookup",
						input: { query: "bee" },
					},
					{
						type: "tool-call",
						toolCallId: "call_2",
						toolName: "lookup",
						input: { query: "hive" },
					},
				],
			},
			{
				role: "tool",
				content: [
					{
						type: "tool-result",
						toolCallId: "call_1",
						toolName: "lookup",
						output: { type: "text", value: "found" },
					},
					{
						type: "tool-result",
						toolCallId: "call_2",
						toolName: "lookup",
						output: { type: "text", value: "also found" },
					},
				],
			},
			{
				role: "user",
				content: [{ type: "file", data: image, mediaType: "image/png" }],
			},
		]);
	});

	it("keeps raw base64 string images without mediaType by defaulting to png", () => {
		const image = imageData(8);
		const messages = formatMessagesForAiSdk(undefined, [
			{
				role: "user",
				content: [{ type: "image", image }],
			},
		]);

		expect(messages).toEqual([
			{
				role: "user",
				content: [{ type: "file", data: image, mediaType: "image/png" }],
			},
		]);
	});

	it("keeps binary image parts without mediaType by defaulting to png", () => {
		const image = new Uint8Array([1, 2, 3, 4]);
		const messages = formatMessagesForAiSdk(undefined, [
			{
				role: "user",
				content: [{ type: "image", image }],
			},
		]);

		expect(messages).toEqual([
			{
				role: "user",
				content: [{ type: "file", data: image, mediaType: "image/png" }],
			},
		]);
	});

	it("replaces binary image parts with unsupported media types", () => {
		const image = new Uint8Array([1, 2, 3, 4]);
		const messages = formatMessagesForAiSdk(undefined, [
			{
				role: "user",
				content: [
					{ type: "image", image, mediaType: "application/octet-stream" },
				],
			},
		]);

		const serialized = JSON.stringify(messages);
		expect(serialized).toContain(
			"[media omitted: invalid or exceeds size limit]",
		);
		expect(serialized).not.toContain("application/octet-stream");
	});

	it("replaces over-budget binary image parts", () => {
		const oversizedImage = new Uint8Array(6 * 1024 * 1024 + 1);
		const messages = formatMessagesForAiSdk(undefined, [
			{
				role: "user",
				content: [
					{ type: "image", image: oversizedImage, mediaType: "image/png" },
				],
			},
		]);

		expect(messages).toEqual([
			{
				role: "user",
				content: [
					{
						type: "text",
						text: "[media omitted: invalid or exceeds size limit]",
					},
				],
			},
		]);
	});

	it("validates and budgets data URL objects before provider formatting", () => {
		const image = imageData(8);
		const messages = formatMessagesForAiSdk(undefined, [
			{
				role: "user",
				content: [
					{
						type: "image",
						image: new URL(`data:image/jpeg;base64,${image}`),
					},
				],
			},
		]);

		expect(messages).toEqual([
			{
				role: "user",
				content: [
					{
						type: "file",
						data: `data:image/jpeg;base64,${image}`,
						mediaType: "image/jpeg",
					},
				],
			},
		]);
	});

	it("validates uppercase data URL strings without an explicit mediaType", () => {
		const image = imageData(8);
		const messages = formatMessagesForAiSdk(undefined, [
			{
				role: "user",
				content: [{ type: "image", image: `DATA:image/jpeg;base64,${image}` }],
			},
		]);

		expect(messages).toEqual([
			{
				role: "user",
				content: [
					{
						type: "file",
						data: `data:image/jpeg;base64,${image}`,
						mediaType: "image/jpeg",
					},
				],
			},
		]);
	});

	it("charges remote URL image parts against the aggregate media budget", () => {
		const messages = formatMessagesForAiSdk(undefined, [
			{
				role: "user",
				content: [
					{ type: "image", image: new URL("https://example.com/a.png") },
					{ type: "image", image: new URL("https://example.com/b.png") },
				],
			},
		]);

		const serialized = JSON.stringify(messages);
		expect(serialized).toContain("https://example.com/a.png");
		expect(serialized).toContain(
			"[media omitted: invalid or exceeds size limit]",
		);
		expect(serialized).not.toContain("https://example.com/b.png");
	});

	it("charges remote string image URLs against the aggregate media budget", () => {
		const messages = formatMessagesForAiSdk(undefined, [
			{
				role: "user",
				content: [
					{ type: "image", image: "https://example.com/a.png" },
					{ type: "image", image: "https://example.com/b.png" },
				],
			},
		]);

		const serialized = JSON.stringify(messages);
		expect(serialized).toContain("https://example.com/a.png");
		expect(serialized).toContain(
			"[media omitted: invalid or exceeds size limit]",
		);
		expect(serialized).not.toContain("https://example.com/b.png");
	});

	it("replaces oversized direct user images with text placeholders", () => {
		const oversizedImage = imageData(4 * 1024 * 1024);
		const messages = formatMessagesForAiSdk(undefined, [
			{
				role: "user",
				content: [
					{
						type: "image",
						image: oversizedImage,
						mediaType: "image/png",
					},
				],
			},
		]);

		const serialized = JSON.stringify(messages);

		expect(serialized).toContain(
			"[media omitted: invalid or exceeds size limit]",
		);
		expect(serialized).not.toContain(oversizedImage);
	});

	it("replaces invalid and oversized tool-result images with text placeholders before provider formatting", () => {
		const oversizedImage = imageData(4 * 1024 * 1024);
		const messages = formatMessagesForAiSdk(undefined, [
			{
				role: "assistant",
				content: [
					{
						type: "tool-call",
						toolCallId: "call_img",
						toolName: "read_files",
						input: {},
					},
				],
			},
			{
				role: "user",
				content: [
					{
						type: "tool-result",
						toolCallId: "call_img",
						toolName: "read_files",
						output: [
							{
								query: "/tmp/image.svg",
								result: [
									{ type: "text", text: "Successfully read image" },
									{
										type: "image",
										data: "PHN2Zz4=",
										mediaType: "image/svg+xml",
									},
									{
										type: "image",
										data: oversizedImage,
										mediaType: "image/png",
									},
								],
								success: true,
							},
						],
					},
				],
			},
		]);

		const serialized = JSON.stringify(messages);
		expect(serialized).toContain(
			"[media omitted: invalid or exceeds size limit]",
		);
		expect(serialized).not.toContain('"type":"file"');
		expect(serialized).not.toContain("PHN2Zz4=");
		expect(serialized).not.toContain(oversizedImage);
	});

	it("replaces malformed image-shaped tool-result objects with placeholders", () => {
		const hiddenPayload = imageData(1024);
		const messages = formatMessagesForAiSdk(undefined, [
			{
				role: "assistant",
				content: [
					{
						type: "tool-call",
						toolCallId: "call_img",
						toolName: "custom_tool",
						input: {},
					},
				],
			},
			{
				role: "user",
				content: [
					{
						type: "tool-result",
						toolCallId: "call_img",
						toolName: "custom_tool",
						output: {
							result: {
								type: "image",
								data: hiddenPayload,
							},
						},
					},
				],
			},
		]);

		const serialized = JSON.stringify(messages);
		expect(serialized).toContain(
			"[media omitted: invalid or exceeds size limit]",
		);
		expect(serialized).not.toContain(hiddenPayload);
	});

	it("replaces image-shaped error tool-result objects with placeholders", () => {
		const hiddenPayload = imageData(1024);
		const messages = formatMessagesForAiSdk(undefined, [
			{
				role: "assistant",
				content: [
					{
						type: "tool-call",
						toolCallId: "call_img",
						toolName: "custom_tool",
						input: {},
					},
				],
			},
			{
				role: "user",
				content: [
					{
						type: "tool-result",
						toolCallId: "call_img",
						toolName: "custom_tool",
						isError: true,
						output: {
							result: {
								type: "image",
								data: hiddenPayload,
								mediaType: "image/png",
							},
						},
					},
				],
			},
		]);

		expect(messages).toEqual([
			{
				role: "assistant",
				content: [
					{
						type: "tool-call",
						toolCallId: "call_img",
						toolName: "custom_tool",
						input: {},
					},
				],
			},
			{
				role: "tool",
				content: [
					{
						type: "tool-result",
						toolCallId: "call_img",
						toolName: "custom_tool",
						output: {
							type: "error-json",
							value: {
								result: "[media omitted: invalid or exceeds size limit]",
							},
						},
					},
				],
			},
		]);
		expect(JSON.stringify(messages)).not.toContain(hiddenPayload);
	});

	it("replays canonical assistant media exactly once on the next user turn", () => {
		const data = "aGVsbG8=";
		const messages = formatMessagesForAiSdk(undefined, [
			{
				role: "assistant",
				content: [
					{ type: "text", text: "I made an image." },
					{
						type: "media",
						media: {
							id: "generated-image",
							modality: "image",
							mediaType: "image/png",
							source: { type: "base64", data },
						},
					},
				],
			},
			{ role: "user", content: [{ type: "text", text: "Refine it." }] },
		]);

		expect(messages).toEqual([
			{
				role: "assistant",
				content: [
					{ type: "text", text: "I made an image." },
					{ type: "text", text: "[generated image]" },
				],
			},
			{
				role: "user",
				content: [
					{ type: "text", text: "Refine it." },
					{ type: "file", data, mediaType: "image/png" },
				],
			},
		]);
		expect(JSON.stringify(messages).split(data)).toHaveLength(2);
	});

	it("replays supported generated audio and hides it from text-only models", () => {
		const source = {
			id: "generated-audio",
			modality: "audio" as const,
			mediaType: "audio/mpeg",
			source: { type: "base64" as const, data: "SUQz" },
		};
		const history = [
			{
				role: "assistant" as const,
				content: [{ type: "media" as const, media: source }],
			},
			{
				role: "user" as const,
				content: [{ type: "text" as const, text: "Continue." }],
			},
		];

		const supported = formatMessagesForAiSdk(undefined, history, {
			supportedInputModalities: ["text", "audio"],
		});
		const unsupported = formatMessagesForAiSdk(undefined, history, {
			supportedInputModalities: ["text"],
		});

		expect(supported.at(-1)?.content).toContainEqual({
			type: "file",
			data: "SUQz",
			mediaType: "audio/mpeg",
		});
		expect(JSON.stringify(unsupported)).not.toContain("SUQz");
		expect(JSON.stringify(unsupported)).toContain(
			"[generated audio unavailable to this model]",
		);
	});
});

describe("sanitizeSurrogates", () => {
	it("replaces lone high surrogates with replacement character", () => {
		const lone = "\uD83D";
		const sanitized = sanitizeSurrogates(lone);
		expect(sanitized.charCodeAt(0)).not.toBe(lone.charCodeAt(0));
		expect(sanitized).toBe("\uFFFD");
	});

	it("preserves valid surrogate pairs (emoji)", () => {
		const valid = "🚀";
		expect(sanitizeSurrogates(valid)).toBe(valid);
	});

	it("replaces lone surrogates but preserves valid ones in mixed text", () => {
		const lone = "\uD83D";
		const valid = "🚀";
		const text = `text ${lone} and ${valid}`;
		const expected = `text \uFFFD and ${valid}`;
		expect(sanitizeSurrogates(text)).toBe(expected);
	});
});

describe("formatMessagesForAiSdk - surrogate sanitization", () => {
	it("sanitizes system content with lone surrogates", () => {
		const lone = "\uD83D";
		const valid = "🚀";
		const system = `system ${lone}`;
		const expectedSystem = `system \uFFFD`;

		const messages = formatMessagesForAiSdk(system, [
			{ role: "user", content: [{ type: "text", text: `hey ${valid}` }] },
		]);

		expect(messages[0]?.role).toBe("system");
		expect(messages[0]?.content).toBe(expectedSystem);
	});

	it("sanitizes string message content", () => {
		const lone = "\uD83D";
		const messages = formatMessagesForAiSdk(undefined, [
			{ role: "user", content: `text ${lone}` },
		]);

		expect(messages[0]?.content).toBe("text \uFFFD");
	});

	it("sanitizes text parts in user messages", () => {
		const lone = "\uD83D";
		const messages = formatMessagesForAiSdk(undefined, [
			{ role: "user", content: [{ type: "text", text: `text ${lone}` }] },
		]);

		const userContent = messages[0]?.content as Array<{
			type: string;
			text: string;
		}>;
		expect(userContent[0]?.text).toBe("text \uFFFD");
	});

	it("sanitizes text parts in assistant messages", () => {
		const lone = "\uD83D";
		const messages = formatMessagesForAiSdk(undefined, [
			{ role: "assistant", content: [{ type: "text", text: `text ${lone}` }] },
		]);

		const content = messages[0]?.content as Array<{
			type: string;
			text: string;
		}>;
		expect(content[0]?.text).toBe("text \uFFFD");
	});

	it("sanitizes reasoning parts in assistant messages", () => {
		const lone = "\uD83D";
		const messages = formatMessagesForAiSdk(undefined, [
			{
				role: "assistant",
				content: [{ type: "reasoning", text: `think ${lone}` }],
			},
		]);

		const content = messages[0]?.content as Array<{
			type: string;
			text: string;
		}>;
		expect(content[0]?.text).toBe("think \uFFFD");
	});

	it("sanitizes tool result string output", () => {
		const lone = "\uD83D";
		const messages = formatMessagesForAiSdk(undefined, [
			{
				role: "assistant",
				content: [
					{
						type: "tool-call",
						toolCallId: "call_1",
						toolName: "test",
						input: {},
					},
				],
			},
			{
				role: "user",
				content: [
					{
						type: "tool-result",
						toolCallId: "call_1",
						toolName: "test",
						output: `result ${lone}`,
					},
				],
			},
		]);

		const content = messages[1]?.content as Array<{
			type: string;
			output: { type: string; value: string };
		}>;
		expect(content[0]?.output.value).toBe("result \uFFFD");
	});

	it("sanitizes tool result text content blocks", () => {
		const lone = "\uD83D";
		const messages = formatMessagesForAiSdk(undefined, [
			{
				role: "assistant",
				content: [
					{
						type: "tool-call",
						toolCallId: "call_1",
						toolName: "test",
						input: {},
					},
				],
			},
			{
				role: "user",
				content: [
					{
						type: "tool-result",
						toolCallId: "call_1",
						toolName: "test",
						output: [{ type: "text", text: `content ${lone}` }],
					},
				],
			},
		]);

		const content = messages[1]?.content as Array<{
			type: string;
			output: { type: string; value: Array<{ type: string; text: string }> };
		}>;
		expect(content[0]?.output.value[0]?.text).toBe("content \uFFFD");
	});

	it("sanitizes deeply nested strings in json tool output", () => {
		const lone = "\uD83D";
		const messages = formatMessagesForAiSdk(undefined, [
			{
				role: "assistant",
				content: [
					{
						type: "tool-call",
						toolCallId: "call_1",
						toolName: "test",
						input: {},
					},
				],
			},
			{
				role: "user",
				content: [
					{
						type: "tool-result",
						toolCallId: "call_1",
						toolName: "test",
						output: { nested: `value ${lone}` },
					},
				],
			},
		]);

		const content = messages[1]?.content as Array<{
			type: string;
			output: { type: string; value: { nested: string } };
		}>;
		expect(content[0]?.output.value.nested).toBe("value \uFFFD");
	});

	it("sanitizes file content", () => {
		const lone = "\uD83D";
		const messages = formatMessagesForAiSdk(undefined, [
			{
				role: "user",
				content: [
					{ type: "file", path: "/tmp/test.txt", content: `file ${lone}` },
				],
			},
		]);

		const content = messages[0]?.content as Array<{
			type: string;
			text: string;
		}>;
		expect(content[0]?.text).toContain("file \uFFFD");
	});
});

describe("formatMessagesForAiSdk - models without image support", () => {
	const imageData = (byteLength: number, fill = 1) =>
		Buffer.alloc(byteLength, fill).toString("base64");

	it("substitutes user image parts with placeholder text", () => {
		const image = imageData(16);
		const messages = formatMessagesForAiSdk(
			undefined,
			[
				{
					role: "user",
					content: [
						{ type: "text", text: "look at this" },
						{ type: "image", image, mediaType: "image/png" },
					],
				},
			],
			{ supportedInputModalities: ["text"] },
		);

		expect(messages).toEqual([
			{
				role: "user",
				content: [
					{ type: "text", text: "look at this" },
					{ type: "text", text: IMAGE_UNSUPPORTED_PLACEHOLDER },
				],
			},
		]);
		expect(JSON.stringify(messages)).not.toContain(image);
	});

	it("substitutes generated assistant images moved to the next user turn", () => {
		const image = imageData(16);
		const messages = formatMessagesForAiSdk(
			undefined,
			[
				{
					role: "assistant",
					content: [{ type: "image", image, mediaType: "image/png" }],
				},
				{
					role: "user",
					content: [{ type: "text", text: "Describe it" }],
				},
			],
			{ supportedInputModalities: ["text"] },
		);

		expect(messages).toEqual([
			{
				role: "assistant",
				content: [{ type: "text", text: "[generated image]" }],
			},
			{
				role: "user",
				content: [
					{ type: "text", text: "Describe it" },
					{ type: "text", text: IMAGE_UNSUPPORTED_PLACEHOLDER },
				],
			},
		]);
		expect(JSON.stringify(messages)).not.toContain(image);
	});

	it("keeps user image parts when image input is explicitly supported", () => {
		const image = imageData(16);
		const messages = formatMessagesForAiSdk(
			undefined,
			[
				{
					role: "user",
					content: [{ type: "image", image, mediaType: "image/png" }],
				},
			],
			{ supportedInputModalities: ["text", "image"] },
		);

		expect(messages).toEqual([
			{
				role: "user",
				content: [{ type: "file", data: image, mediaType: "image/png" }],
			},
		]);
	});

	it("substitutes image blocks inside tool-result content arrays", () => {
		const image = imageData(16);
		const messages = formatMessagesForAiSdk(
			undefined,
			[
				{
					role: "assistant",
					content: [
						{
							type: "tool-call",
							toolCallId: "call_img",
							toolName: "read_file",
							input: {},
						},
					],
				},
				{
					role: "user",
					content: [
						{
							type: "tool-result",
							toolCallId: "call_img",
							toolName: "read_file",
							output: [
								{ type: "text", text: "Successfully read image" },
								{ type: "image", data: image, mediaType: "image/jpeg" },
							],
						},
					],
				},
			],
			{ supportedInputModalities: ["text"] },
		);

		expect(messages).toEqual([
			{
				role: "assistant",
				content: [
					{
						type: "tool-call",
						toolCallId: "call_img",
						toolName: "read_file",
						input: {},
					},
				],
			},
			{
				role: "tool",
				content: [
					{
						type: "tool-result",
						toolCallId: "call_img",
						toolName: "read_file",
						output: {
							type: "content",
							value: [
								{ type: "text", text: "Successfully read image" },
								{ type: "text", text: IMAGE_UNSUPPORTED_PLACEHOLDER },
							],
						},
					},
				],
			},
		]);
		expect(JSON.stringify(messages)).not.toContain(image);
	});

	it("substitutes nested images in structured tool results without hoisting", () => {
		const image = imageData(16);
		const messages = formatMessagesForAiSdk(
			undefined,
			[
				{
					role: "assistant",
					content: [
						{
							type: "tool-call",
							toolCallId: "call_img",
							toolName: "read_files",
							input: {},
						},
					],
				},
				{
					role: "user",
					content: [
						{
							type: "tool-result",
							toolCallId: "call_img",
							toolName: "read_files",
							output: [
								{
									query: "/tmp/image.jpg",
									result: [
										{ type: "text", text: "Successfully read image" },
										{ type: "image", data: image, mediaType: "image/jpeg" },
									],
									success: true,
								},
							],
						},
					],
				},
			],
			{ supportedInputModalities: ["text"] },
		);

		expect(messages).toEqual([
			{
				role: "assistant",
				content: [
					{
						type: "tool-call",
						toolCallId: "call_img",
						toolName: "read_files",
						input: {},
					},
				],
			},
			{
				role: "tool",
				content: [
					{
						type: "tool-result",
						toolCallId: "call_img",
						toolName: "read_files",
						output: {
							type: "json",
							value: [
								{
									query: "/tmp/image.jpg",
									result: [
										"Successfully read image",
										IMAGE_UNSUPPORTED_PLACEHOLDER,
									],
									success: true,
								},
							],
						},
					},
				],
			},
		]);
		const serialized = JSON.stringify(messages);
		expect(serialized).not.toContain(image);
		expect(serialized).not.toContain('"type":"image-data"');
	});

	it("uses the unsupported placeholder for error tool-result media too", () => {
		const image = imageData(16);
		const output = toAiSdkToolResultOutput(
			[
				{ type: "text", text: "boom" },
				{ type: "image", data: image, mediaType: "image/jpeg" },
			],
			true,
			undefined,
			{ supportsImages: false },
		);

		expect(output).toEqual({
			type: "error-json",
			value: ["boom", IMAGE_UNSUPPORTED_PLACEHOLDER],
		});
	});
});

describe("formatMessagesForAiSdk - tool-call/result pairing", () => {
	const toolCall = (toolCallId: string, toolName = "read_file") => ({
		role: "assistant" as const,
		content: [{ type: "tool-call" as const, toolCallId, toolName, input: {} }],
	});

	const toolResult = (
		toolCallId: string,
		output: unknown,
		toolName = "read_file",
	) => ({
		role: "user" as const,
		content: [{ type: "tool-result" as const, toolCallId, toolName, output }],
	});

	const toolResultIds = (messages: ReturnType<typeof formatMessagesForAiSdk>) =>
		messages.flatMap((message) =>
			message.role === "tool" && Array.isArray(message.content)
				? message.content.map((part) => part.toolCallId as string)
				: [],
		);

	it("emits one result when a message repeats the same call_id", () => {
		const messages = formatMessagesForAiSdk(undefined, [
			toolCall("call_1"),
			{
				role: "user",
				content: [
					{
						type: "tool-result",
						toolCallId: "call_1",
						toolName: "read_file",
						output: "first",
					},
					{
						type: "tool-result",
						toolCallId: "call_1",
						toolName: "read_file",
						output: "second",
					},
				],
			},
		]);

		expect(toolResultIds(messages)).toEqual(["call_1"]);
		expect(messages.at(-1)?.content).toEqual([
			{
				type: "tool-result",
				toolCallId: "call_1",
				toolName: "read_file",
				output: { type: "text", value: "first" },
			},
		]);
	});

	it("emits one result when consecutive messages repeat the same call_id", () => {
		const messages = formatMessagesForAiSdk(undefined, [
			toolCall("call_1"),
			toolResult("call_1", "first"),
			toolResult("call_1", "second"),
		]);

		expect(toolResultIds(messages)).toEqual(["call_1"]);
		expect(messages.at(-1)?.content).toEqual([
			{
				type: "tool-result",
				toolCallId: "call_1",
				toolName: "read_file",
				output: { type: "text", value: "first" },
			},
		]);
	});

	it("keeps every distinct parallel call_id in the same turn", () => {
		const messages = formatMessagesForAiSdk(undefined, [
			{
				role: "assistant",
				content: [
					{
						type: "tool-call",
						toolCallId: "call_a",
						toolName: "read_file",
						input: {},
					},
					{
						type: "tool-call",
						toolCallId: "call_b",
						toolName: "list_files",
						input: {},
					},
					{
						type: "tool-call",
						toolCallId: "call_c",
						toolName: "grep",
						input: {},
					},
				],
			},
			{
				role: "user",
				content: [
					{
						type: "tool-result",
						toolCallId: "call_a",
						toolName: "read_file",
						output: "a",
					},
					{
						type: "tool-result",
						toolCallId: "call_b",
						toolName: "list_files",
						output: "b",
					},
					{
						type: "tool-result",
						toolCallId: "call_c",
						toolName: "grep",
						output: "c",
					},
					{
						type: "tool-result",
						toolCallId: "call_a",
						toolName: "read_file",
						output: "a-again",
					},
				],
			},
		]);

		expect(toolResultIds(messages)).toEqual(["call_a", "call_b", "call_c"]);
	});

	it("drops a result whose call_id has no matching call", () => {
		const messages = formatMessagesForAiSdk(undefined, [
			toolCall("call_1"),
			toolResult("call_1", "kept"),
			toolResult("call_missing", "orphan"),
		]);

		expect(toolResultIds(messages)).toEqual(["call_1"]);
		expect(JSON.stringify(messages)).not.toContain("orphan");
	});

	it("omits the tool message when every result in it is dropped", () => {
		const messages = formatMessagesForAiSdk(undefined, [
			toolCall("call_1"),
			toolResult("call_1", "kept"),
			toolResult("call_missing", "orphan"),
		]);

		expect(messages.filter((message) => message.role === "tool")).toHaveLength(
			1,
		);
	});

	it("still splits images out of a deduplicated result", () => {
		const messages = formatMessagesForAiSdk(undefined, [
			toolCall("call_img"),
			{
				role: "user",
				content: [
					{
						type: "tool-result",
						toolCallId: "call_img",
						toolName: "read_file",
						output: [
							{ type: "text", text: "Successfully read image" },
							{
								type: "image",
								data: "QkFTRTY0REFUQQ==",
								mediaType: "image/jpeg",
							},
						],
					},
					{
						type: "tool-result",
						toolCallId: "call_img",
						toolName: "read_file",
						output: "stale duplicate",
					},
				],
			},
		]);

		expect(toolResultIds(messages)).toEqual(["call_img"]);
		expect(messages.at(-1)?.content).toEqual([
			{
				type: "tool-result",
				toolCallId: "call_img",
				toolName: "read_file",
				output: {
					type: "content",
					value: [
						{ type: "text", text: "Successfully read image" },
						{
							type: "file",
							data: { type: "data", data: "QkFTRTY0REFUQQ==" },
							mediaType: "image/jpeg",
						},
					],
				},
			},
		]);
	});
});
