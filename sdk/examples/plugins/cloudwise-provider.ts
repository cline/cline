/**
 * CloudWise MaaS Model Provider Plugin
 *
 * Registers CloudWise MaaS as a model provider so any Cline agent — CLI, VS
 * Code, JetBrains, Kanban — can run inference against it without changes to
 * Cline itself.
 *
 * CloudWise MaaS is an OpenAI-compatible relay serving third-party lab models
 * (Zhipu GLM, DeepSeek, Moonshot Kimi, Alibaba Qwen) through one endpoint. It
 * follows the same `registerProvider` shape as `openrouter-provider.ts`, with
 * three differences that come from the host itself:
 *
 *   1. Context window and output cap are separate limits. Both are published
 *      here from the host catalog, because a model that accepts 1M of context
 *      does not necessarily return more than 393K tokens.
 *   2. Reasoning controls differ per model. Some take `thinking.type`, some
 *      expose no toggle at all, and one takes `enable_thinking`. Only models
 *      with a working toggle declare `reasoning-effort`.
 *   3. Prompt caching is billed even where no hit was observed, so
 *      `prompt-cache` is declared wherever the catalog carries a cache-read
 *      price rather than only where a hit was measured.
 *
 * Pricing is USD per 1M tokens, read from `GET /v1/models`, the same public
 * endpoint any CloudWise account can call.
 */

import { type AgentPlugin, Llms } from "@cline/core";

// ---------------------------------------------------------------------------
// Provider definition
// ---------------------------------------------------------------------------

const PROVIDER_ID = "cloudwise";
const PROVIDER_NAME = "CloudWise MaaS";
const BASE_URL = "https://api-us.cloudwise.ai/api/v1";
/** Env var the gateway reads for the API key when the session config carries
 * none. */
const API_KEY_ENV = "CLOUDWISE_API_KEY";
const DEFAULT_MODEL_ID = "glm-5.3";

// ---------------------------------------------------------------------------
// Model catalog
//
// `contextWindow` and `maxTokens` are deliberately distinct: the first is what
// the model reads, the second is the most it returns. CloudWise publishes both
// in `GET /v1/models` as `context_length` and
// `top_provider.max_completion_tokens`.
//
// Capabilities come from live probes, not from the lab model cards, because
// this host does not always expose the same surface as the labs it relays.
// ---------------------------------------------------------------------------

const MODELS: Record<string, Llms.ModelInfo> = {
	"glm-5.3": {
		id: "glm-5.3",
		name: "GLM-5.3",
		contextWindow: 1_048_576,
		maxTokens: 943_718,
		// No reasoning toggle: `thinking.type=disabled` is rejected with
		// "must be one of enabled", and the model always thinks. So no
		// `reasoning-effort` here — there is no knob to turn.
		capabilities: ["tools", "streaming", "prompt-cache", "reasoning"],
		pricing: { input: 1.4, output: 4.4, cacheRead: 0.26 },
	},
	"glm-5.3-flash": {
		id: "glm-5.3-flash",
		name: "GLM-5.3 Flash",
		contextWindow: 1_048_576,
		maxTokens: 943_718,
		// Also always-on: returns "this model always thinks" when asked to
		// disable.
		capabilities: ["tools", "streaming", "prompt-cache", "reasoning"],
		pricing: { input: 0.15, output: 0.5, cacheRead: 0.03 },
	},
	"glm-5.2": {
		id: "glm-5.2",
		name: "GLM-5.2",
		contextWindow: 1_048_576,
		maxTokens: 943_718,
		// Takes `thinking.type` as a toggle and `reasoning_effort` at
		// low/high/max. The lab file lists only high/max; this host accepts
		// low too, verified by probing reasoning tokens at each level.
		// `structured_output` is deliberately absent: a strict json_schema was
		// ignored on three consecutive calls and answered in prose.
		capabilities: [
			"tools",
			"streaming",
			"prompt-cache",
			"reasoning",
			"reasoning-effort",
		],
		pricing: { input: 8, output: 28, cacheRead: 2 },
	},
	"deepseek-v4-flash": {
		id: "deepseek-v4-flash",
		name: "DeepSeek V4 Flash",
		contextWindow: 1_048_576,
		maxTokens: 393_216,
		capabilities: [
			"tools",
			"streaming",
			"prompt-cache",
			"reasoning",
			"reasoning-effort",
			"structured_output",
		],
		pricing: { input: 0.14, output: 0.28, cacheRead: 0.028 },
	},
	"deepseek-v4-pro": {
		id: "deepseek-v4-pro",
		name: "DeepSeek V4 Pro",
		contextWindow: 1_048_576,
		maxTokens: 393_216,
		capabilities: [
			"tools",
			"streaming",
			"prompt-cache",
			"reasoning",
			"reasoning-effort",
			"structured_output",
		],
		pricing: { input: 1.74, output: 3.48, cacheRead: 0.0145 },
	},
	"deepseek-v4.1-flash": {
		id: "deepseek-v4.1-flash",
		name: "DeepSeek V4.1 Flash",
		contextWindow: 1_048_576,
		maxTokens: 393_216,
		capabilities: [
			"tools",
			"streaming",
			"prompt-cache",
			"reasoning",
			"reasoning-effort",
			"structured_output",
		],
		pricing: { input: 0.3, output: 1.2, cacheRead: 0.006 },
	},
	"kimi-k3": {
		id: "kimi-k3",
		name: "Kimi K3",
		contextWindow: 1_048_576,
		maxTokens: 943_718,
		// This host exposes a toggle the lab file does not: `thinking.type` is
		// accepted and `disabled` returns no reasoning content.
		capabilities: [
			"tools",
			"streaming",
			"prompt-cache",
			"reasoning",
			"reasoning-effort",
			"structured_output",
		],
		pricing: { input: 3, output: 15, cacheRead: 0.3 },
	},
	"qwen3.7-max": {
		id: "qwen3.7-max",
		name: "Qwen3.7 Max",
		contextWindow: 1_000_000,
		// Note the gap: 1M of context, but only 131K of output. Passed as
		// `max_completion_tokens`; anything larger is rejected with
		// "Allowed values: [1,131072]".
		maxTokens: 131_072,
		// Toggled through `enable_thinking` plus `thinking_budget` instead of
		// `thinking.type`, so it takes no `reasoning-effort` here.
		capabilities: [
			"tools",
			"streaming",
			"prompt-cache",
			"reasoning",
			"structured_output",
		],
		pricing: { input: 2.5, output: 7.5, cacheRead: 0.5 },
	},
};

function buildCollection(): Llms.ModelCollection {
	const provider: Llms.ProviderInfo = {
		id: PROVIDER_ID,
		name: PROVIDER_NAME,
		description:
			"OpenAI-compatible relay for GLM, DeepSeek, Kimi and Qwen models.",
		// `openai-chat` + `openai-compatible` makes the gateway build an
		// OpenAI-compatible handler from baseUrl and the resolved key.
		protocol: "openai-chat",
		client: "openai-compatible",
		baseUrl: BASE_URL,
		defaultModelId: DEFAULT_MODEL_ID,
		env: [API_KEY_ENV],
		docsUrl: "https://maas-us.cloudwise.ai/ai-agents/opencode/",
		// Provider-level capabilities: every model in the catalog takes text in
		// and returns text, supports tools and streams. Image input is not
		// offered, so `vision` stays off.
		capabilities: ["tools", "streaming", "prompt-cache", "reasoning"],
		// "file" marks this as user-added rather than built in, which is what a
		// plugin registration is.
		source: "file",
	};

	return { provider, models: MODELS };
}

// ---------------------------------------------------------------------------
// Plugin
// ---------------------------------------------------------------------------

const plugin: AgentPlugin = {
	name: "cloudwise-provider",
	manifest: {
		capabilities: ["providers"],
		providerIds: [PROVIDER_ID],
	},

	setup(api, ctx) {
		Llms.registerProvider(buildCollection());

		api.registerProvider({
			name: PROVIDER_ID,
			description: `${PROVIDER_NAME}: OpenAI-compatible endpoint at ${BASE_URL}`,
			metadata: {
				baseUrl: BASE_URL,
				apiKeyEnv: API_KEY_ENV,
				defaultModelId: DEFAULT_MODEL_ID,
				modelIds: Object.keys(MODELS),
			},
		});

		ctx.logger?.log(
			`[cloudwise-provider] registered provider "${PROVIDER_ID}" with ${Object.keys(MODELS).length} model(s)`,
		);
	},
};

export { buildCollection, MODELS, plugin };
export default plugin;
