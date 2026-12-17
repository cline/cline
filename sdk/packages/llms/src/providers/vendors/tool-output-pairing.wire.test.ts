// Wire-contract tests for tool-call/result pairing, exercised through the real
// `@ai-sdk/openai-compatible` (Vercel AI Gateway, Cline) and `@ai-sdk/openai`
// Responses adapters. Strict providers reject a request that carries more than
// one output for a call_id, or an output with no matching call, so these pin
// that the request body reaching the endpoint carries exactly one output per
// call_id — while keeping every distinct parallel call intact.
import type { AgentMessage, GatewayStreamRequest } from "@cline/shared";
import { describe, expect, it } from "vitest";
import { createGateway } from "../gateway";

const TOOLS: GatewayStreamRequest["tools"] = [
	{
		name: "read_file",
		description: "Read a file",
		inputSchema: { type: "object", properties: {} },
	},
	{
		name: "list_files",
		description: "List files",
		inputSchema: { type: "object", properties: {} },
	},
];

function toolCallMessage(...ids: string[]): AgentMessage {
	return {
		id: "assistant-1",
		role: "assistant",
		content: ids.map((toolCallId) => ({
			type: "tool-call" as const,
			toolCallId,
			toolName: toolCallId === "call_b" ? "list_files" : "read_file",
			input: {},
		})),
		createdAt: 0,
	};
}

function toolResultMessage(
	entries: Array<{ toolCallId: string; output: string }>,
	id: string,
): AgentMessage {
	return {
		id,
		role: "user",
		content: entries.map((entry) => ({
			type: "tool-result" as const,
			toolCallId: entry.toolCallId,
			toolName: entry.toolCallId === "call_b" ? "list_files" : "read_file",
			output: entry.output,
		})),
		createdAt: 0,
	};
}

/**
 * Stream one turn and return the request body that reached the stubbed fetch.
 * The stub answers 400: only the request is under test.
 */
async function wireBody(
	providerId: string,
	modelId: string,
	messages: AgentMessage[],
): Promise<Record<string, unknown>> {
	let body: Record<string, unknown> | undefined;
	const fetchStub = (async (_input, init) => {
		body = JSON.parse((init?.body as string) ?? "{}");
		return new Response(JSON.stringify({ error: { message: "stub" } }), {
			status: 400,
			headers: { "content-type": "application/json" },
		});
	}) as typeof fetch;
	const gateway = createGateway({
		providerConfigs: [
			{
				providerId,
				apiKey: "test-key",
				fetch: fetchStub,
				models: [{ id: modelId, name: modelId, capabilities: ["text"] }],
			},
		],
	});
	for await (const _event of await gateway.stream({
		providerId,
		modelId,
		maxTokens: 16,
		tools: TOOLS,
		messages,
	})) {
		// drain
	}
	if (!body) {
		throw new Error("the stubbed fetch was never called");
	}
	return body;
}

function chatToolCallIds(body: Record<string, unknown>): string[] {
	const messages = body.messages as Array<Record<string, unknown>>;
	return messages
		.filter((message) => message.role === "tool")
		.map((message) => message.tool_call_id as string);
}

function responsesOutputCallIds(body: Record<string, unknown>): string[] {
	const input = body.input as Array<Record<string, unknown>>;
	return input
		.filter((item) => item.type === "function_call_output")
		.map((item) => item.call_id as string);
}

function responsesCallIds(body: Record<string, unknown>): string[] {
	const input = body.input as Array<Record<string, unknown>>;
	return input
		.filter((item) => item.type === "function_call")
		.map((item) => item.call_id as string);
}

describe("Vercel AI Gateway tool-output pairing wire contract", () => {
	it("sends one tool message per call_id when history repeats a result", async () => {
		const body = await wireBody("vercel-ai-gateway", "meta/muse-ember", [
			toolCallMessage("call_a", "call_b"),
			toolResultMessage(
				[
					{ toolCallId: "call_a", output: "a" },
					{ toolCallId: "call_b", output: "b" },
					{ toolCallId: "call_a", output: "a-duplicate" },
				],
				"user-1",
			),
		]);

		expect(chatToolCallIds(body)).toEqual(["call_a", "call_b"]);
	});

	it("sends one tool message per call_id when consecutive turns repeat a result", async () => {
		const body = await wireBody("vercel-ai-gateway", "meta/muse-ember", [
			toolCallMessage("call_a"),
			toolResultMessage([{ toolCallId: "call_a", output: "a" }], "user-1"),
			toolResultMessage(
				[{ toolCallId: "call_a", output: "a-duplicate" }],
				"user-2",
			),
		]);

		expect(chatToolCallIds(body)).toEqual(["call_a"]);
	});

	it("drops an output whose call_id has no matching call", async () => {
		const body = await wireBody("vercel-ai-gateway", "meta/muse-ember", [
			toolCallMessage("call_a"),
			toolResultMessage(
				[
					{ toolCallId: "call_a", output: "a" },
					{ toolCallId: "call_orphan", output: "orphan" },
				],
				"user-1",
			),
		]);

		expect(chatToolCallIds(body)).toEqual(["call_a"]);
		expect(JSON.stringify(body)).not.toContain("orphan");
	});
});

describe("OpenAI Responses tool-output pairing wire contract", () => {
	it("sends one function_call_output per call_id", async () => {
		const body = await wireBody("openai-native", "gpt-5.4", [
			toolCallMessage("call_a", "call_b"),
			toolResultMessage(
				[
					{ toolCallId: "call_a", output: "a" },
					{ toolCallId: "call_b", output: "b" },
					{ toolCallId: "call_a", output: "a-duplicate" },
				],
				"user-1",
			),
		]);

		expect(responsesCallIds(body)).toEqual(["call_a", "call_b"]);
		expect(responsesOutputCallIds(body)).toEqual(["call_a", "call_b"]);
	});

	it("drops a function_call_output whose call_id has no matching call", async () => {
		const body = await wireBody("openai-native", "gpt-5.4", [
			toolCallMessage("call_a"),
			toolResultMessage(
				[
					{ toolCallId: "call_a", output: "a" },
					{ toolCallId: "call_orphan", output: "orphan" },
				],
				"user-1",
			),
		]);

		expect(responsesOutputCallIds(body)).toEqual(["call_a"]);
		expect(JSON.stringify(body)).not.toContain("orphan");
	});
});
