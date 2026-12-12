/**
 * HUMAIN Node Model Provider Plugin for Cline
 *
 * Registers HUMAIN Node (https://api.node.humain.com/v1) and HUMAIN M3
 * models natively inside Cline's provider catalog via `@cline/core`.
 *
 * Auth: reads `HUMAIN_NODE_API_KEY` from environment or session config.
 */

import { type AgentPlugin, Llms } from "@cline/core";

const PROVIDER_ID = "humain-node";
const PROVIDER_NAME = "HUMAIN Node";
const BASE_URL = "https://api.node.humain.com/v1";
const API_KEY_ENV = "HUMAIN_NODE_API_KEY";
const DEFAULT_MODEL_ID = "humain-m3-preview";

const MODELS: Record<string, Llms.ModelInfo> = {
	"humain-m3-preview": {
		id: "humain-m3-preview",
		name: "HUMAIN M3 Preview (Arabic Frontier · Guardrailed)",
		contextWindow: 204_800,
		maxTokens: 16_384,
		capabilities: ["tools", "reasoning", "images"],
		pricing: { input: 0.3, output: 1.2 },
	},
	"humain-m3-research-preview": {
		id: "humain-m3-research-preview",
		name: "HUMAIN M3 Research Preview (Streaming + Thinking)",
		contextWindow: 204_800,
		maxTokens: 16_384,
		capabilities: ["tools", "streaming", "reasoning", "images"],
		pricing: { input: 0.3, output: 1.2 },
	},
	"deepseek-v4.1-flash": {
		id: "deepseek-v4.1-flash",
		name: "DeepSeek V4.1 Flash (HUMAIN In-Kingdom)",
		contextWindow: 131_072,
		maxTokens: 16_384,
		capabilities: ["tools", "streaming"],
	},
	"qwen3.8-flash-next": {
		id: "qwen3.8-flash-next",
		name: "Qwen 3.8 Flash Next (HUMAIN In-Kingdom)",
		contextWindow: 131_072,
		maxTokens: 16_384,
		capabilities: ["tools", "streaming"],
	},
};

function buildCollection(): Llms.ModelCollection {
	const provider: Llms.ProviderInfo = {
		id: PROVIDER_ID,
		name: PROVIDER_NAME,
		description:
			"Sovereign Arabic-first frontier models (HUMAIN M3) & In-Kingdom endpoints via HUMAIN Node.",
		protocol: "openai-chat",
		client: "openai-compatible",
		baseUrl: BASE_URL,
		defaultModelId: DEFAULT_MODEL_ID,
		env: [API_KEY_ENV],
		capabilities: ["tools", "streaming", "reasoning", "vision"],
		source: "file",
	};

	return { provider, models: MODELS };
}

const plugin: AgentPlugin = {
	name: "humain-node-provider",
	manifest: {
		capabilities: ["providers"],
		providerIds: [PROVIDER_ID],
	},

	setup(api, ctx) {
		Llms.registerProvider(buildCollection());

		api.registerProvider({
			name: PROVIDER_ID,
			description: `${PROVIDER_NAME}: OpenAI-compatible gateway at ${BASE_URL}`,
			metadata: {
				baseUrl: BASE_URL,
				apiKeyEnv: API_KEY_ENV,
				defaultModelId: DEFAULT_MODEL_ID,
				modelIds: Object.keys(MODELS),
			},
		});

		ctx.logger?.log(
			`[humain-node-provider] registered provider "${PROVIDER_ID}" with ${Object.keys(MODELS).length} model(s)`,
		);
	},
};

export { plugin, buildCollection, BASE_URL, API_KEY_ENV, MODELS };
export default plugin;
