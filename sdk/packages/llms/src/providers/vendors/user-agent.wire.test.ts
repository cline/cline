import type { GatewayProviderConfig } from "@cline/shared";
import { describe, expect, it } from "vitest";
import { createGateway } from "../gateway";
import { resolveProviderRequestHeadersWithUserAgent } from "../request-headers";

async function wireHeaders(
	config: Omit<GatewayProviderConfig, "fetch" | "headers">,
	modelId: string,
): Promise<Headers> {
	let sent = new Headers();
	const fetchStub = (async (_input, init) => {
		sent = new Headers(init?.headers);
		return new Response(JSON.stringify({ message: "stub" }), {
			status: 400,
			headers: { "content-type": "application/json" },
		});
	}) as typeof fetch;
	const headers = resolveProviderRequestHeadersWithUserAgent({
		providerId: config.providerId,
		defaultSource: "cli",
		coreVersion: "0.2.0",
		client: { version: "3.0.76" },
	});
	const gateway = createGateway({
		providerConfigs: [
			{
				...config,
				headers,
				fetch: fetchStub,
				models: [{ id: modelId, name: modelId, capabilities: ["text"] }],
			},
		],
	});
	for await (const _event of await gateway.stream({
		providerId: config.providerId,
		modelId,
		maxTokens: 16,
		messages: [
			{
				id: "m1",
				role: "user",
				content: [{ type: "text", text: "hi" }],
				createdAt: 0,
			},
		],
	})) {
		// drain
	}
	return sent;
}

describe("Cline User-Agent on the wire", () => {
	it.each([
		{
			providerId: "openai-compatible",
			apiKey: "test-key",
			baseUrl: "http://127.0.0.1:18600/v2",
		},
		{ providerId: "gemini", apiKey: "test-key" },
		{ providerId: "vertex", apiKey: "test-key" },
	])("leads the AI SDK user agent for $providerId", async (config) => {
		const headers = await wireHeaders(config, "test-model");
		expect(headers.get("user-agent")).toMatch(/^Cline\/3\.0\.76 ai-sdk-/);
	});

	it("survives Bedrock SigV4 signing, which leaves user-agent unsigned", async () => {
		const headers = await wireHeaders(
			{
				providerId: "bedrock",
				options: {
					region: "us-east-1",
					accessKeyId: "AKIDEXAMPLE",
					secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
				},
			},
			"us.anthropic.claude-sonnet-4-5-20250929-v1:0",
		);
		expect(headers.get("user-agent")).toMatch(/^Cline\/3\.0\.76 ai-sdk-/);
		expect(headers.get("authorization")).toMatch(/SignedHeaders=[^,]+/);
		expect(headers.get("authorization")).not.toMatch(/user-agent/);
	});
});
