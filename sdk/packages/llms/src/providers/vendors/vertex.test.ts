import type {
	GatewayProviderContext,
	GatewayResolvedProviderConfig,
} from "@cline/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createVertexProviderModule } from "./vertex";

const createVertexMock = vi.hoisted(() => vi.fn());
const createVertexAnthropicMock = vi.hoisted(() => vi.fn());
const vertexModelMock = vi.hoisted(() =>
	vi.fn((modelId: string) => ({ provider: "vertex", modelId })),
);
const vertexAnthropicModelMock = vi.hoisted(() =>
	vi.fn((modelId: string) => ({ provider: "vertex-anthropic", modelId })),
);

vi.mock("@ai-sdk/google-vertex", () => ({
	createVertex: createVertexMock,
}));

vi.mock("@ai-sdk/google-vertex/anthropic", () => ({
	createVertexAnthropic: createVertexAnthropicMock,
}));

/**
 * The vendor hands the SDK a fetch wrapped by `ensureFetch`, which opts every
 * request out of Bun's runtime default fetch timeout (see cline/cline#16050)
 * before delegating. Assert the wrapper delegates to `delegate` with that
 * opt-out on the init.
 */
async function expectDelegatesWithRuntimeTimeoutOptOut(
	wrappedFetch: unknown,
	delegate: ReturnType<typeof vi.fn>,
): Promise<void> {
	expect(wrappedFetch).toBeTypeOf("function");
	const response = await (wrappedFetch as typeof fetch)(
		"https://vertex.example/test",
		{ method: "GET" },
	);
	await response.text();
	const lastInit = delegate.mock.calls.at(-1)?.[1] as RequestInit;
	expect(lastInit.timeout).toBe(false);
	expect(lastInit.method).toBe("GET");
}

/** The fetch-relevant part of the settings the vertex factories receive. */
type VertexFactorySettings = {
	fetch?: typeof fetch;
	googleAuthOptions?: {
		clientOptions?: {
			transporterOptions?: { fetchImplementation?: typeof fetch };
		};
	};
};

function lastVertexFactorySettings(
	mock: ReturnType<typeof vi.fn>,
): VertexFactorySettings {
	return mock.mock.calls.at(-1)?.[0] as VertexFactorySettings;
}

/**
 * Run `body` with `globalThis.fetch` replaced by a vi.fn stub so the
 * delegation of the wrapper `ensureFetch` builds over the runtime fetch can
 * be observed. Restores the runtime fetch afterwards.
 */
async function withRuntimeFetchStub(
	body: (runtimeFetch: ReturnType<typeof vi.fn>) => Promise<void>,
): Promise<void> {
	const runtimeFetch = vi.fn(async () => new Response("{}"));
	const originalFetch = globalThis.fetch;
	try {
		globalThis.fetch = runtimeFetch as unknown as typeof fetch;
		await body(runtimeFetch);
	} finally {
		globalThis.fetch = originalFetch;
	}
}

describe("createVertexProviderModule", () => {
	beforeEach(() => {
		createVertexMock.mockReset();
		createVertexMock.mockReturnValue(vertexModelMock);
		createVertexAnthropicMock.mockReset();
		createVertexAnthropicMock.mockReturnValue(vertexAnthropicModelMock);
		vertexModelMock.mockClear();
		vertexAnthropicModelMock.mockClear();
	});

	it("passes providerConfig.gcp project settings as googleAuthOptions for Gemini models", async () => {
		await withRuntimeFetchStub(async (runtimeFetch) => {
			await createVertexProviderModule(
				config({
					apiKey: "api-key-should-not-enable-express-mode",
					options: {
						project: "test-project",
						projectId: "test-project",
						location: "global",
						region: "global",
					},
				}),
				context("gemini-3-flash-preview"),
			);

			expect(createVertexMock).toHaveBeenCalledWith(
				expect.objectContaining({
					project: "test-project",
					location: "global",
					apiKey: undefined,
					googleAuthOptions: expect.objectContaining({
						projectId: "test-project",
						clientOptions: {
							transporterOptions: {
								fetchImplementation: expect.any(Function),
							},
						},
					}),
					fetch: expect.any(Function),
				}),
			);
			// One `ensureFetch` wrapper serves both the model requests and the
			// ADC refresh transport, delegating to the runtime fetch with Bun's
			// runtime timeout disabled (cline/cline#16050).
			const settings = lastVertexFactorySettings(createVertexMock);
			expect(
				settings.googleAuthOptions?.clientOptions?.transporterOptions
					?.fetchImplementation,
			).toBe(settings.fetch);
			await expectDelegatesWithRuntimeTimeoutOptOut(
				settings.fetch,
				runtimeFetch,
			);
			expect(createVertexAnthropicMock).not.toHaveBeenCalled();
		});
	});

	it("accepts nested gcp project and region options", async () => {
		await createVertexProviderModule(
			config({
				options: {
					gcp: {
						projectId: "nested-project",
						region: "europe-west4",
					},
				},
			}),
			context("gemini-3-flash-preview"),
		);

		expect(createVertexMock).toHaveBeenCalledWith(
			expect.objectContaining({
				project: "nested-project",
				location: "europe-west4",
				googleAuthOptions: expect.objectContaining({
					projectId: "nested-project",
				}),
			}),
		);
	});

	it("keeps API-key express mode when Gemini config has no GCP settings", async () => {
		await createVertexProviderModule(
			config({
				apiKey: "vertex-api-key",
			}),
			context("gemini-3-flash-preview"),
		);

		expect(createVertexMock).toHaveBeenCalledWith(
			expect.objectContaining({
				apiKey: "vertex-api-key",
				googleAuthOptions: undefined,
				fetch: expect.any(Function),
			}),
		);
	});

	it("continues routing Claude models through Vertex Anthropic", async () => {
		await withRuntimeFetchStub(async (runtimeFetch) => {
			await createVertexProviderModule(
				config({
					options: {
						project: "test-project",
						location: "us-east5",
					},
				}),
				context("claude-sonnet-4-5@20250929"),
			);

			expect(createVertexAnthropicMock).toHaveBeenCalledWith(
				expect.objectContaining({
					project: "test-project",
					location: "us-east5",
					googleAuthOptions: expect.objectContaining({
						projectId: "test-project",
						clientOptions: {
							transporterOptions: {
								fetchImplementation: expect.any(Function),
							},
						},
					}),
				}),
			);
			// One `ensureFetch` wrapper serves both the model requests and the
			// ADC refresh transport, delegating to the runtime fetch with Bun's
			// runtime timeout disabled (cline/cline#16050).
			const settings = lastVertexFactorySettings(createVertexAnthropicMock);
			expect(
				settings.googleAuthOptions?.clientOptions?.transporterOptions
					?.fetchImplementation,
			).toBe(settings.fetch);
			await expectDelegatesWithRuntimeTimeoutOptOut(
				settings.fetch,
				runtimeFetch,
			);
			expect(createVertexMock).not.toHaveBeenCalled();
		});
	});

	it("passes a configured fetch to Vertex requests and the ADC refresh transport", async () => {
		const customFetch = vi.fn(async () => new Response("{}"));

		await createVertexProviderModule(
			config({
				fetch: customFetch as unknown as typeof fetch,
				options: {
					project: "test-project",
					location: "global",
				},
			}),
			context("claude-sonnet-4-5@20250929"),
		);

		// The configured fetch is wrapped once by `ensureFetch` and that same
		// wrapper serves both the model requests and the ADC refresh
		// transport, delegating to the configured fetch with Bun's runtime
		// timeout disabled (cline/cline#16050).
		const settings = lastVertexFactorySettings(createVertexAnthropicMock);
		expect(
			settings.googleAuthOptions?.clientOptions?.transporterOptions
				?.fetchImplementation,
		).toBe(settings.fetch);
		await expectDelegatesWithRuntimeTimeoutOptOut(settings.fetch, customFetch);
	});

	it.each([
		["my-private-claude-model", "vertex-anthropic"],
		["my-private-gemini-model", "vertex"],
	] as const)("passes the custom model id %s unchanged", async (modelId, expectedProvider) => {
		const result = await createVertexProviderModule(
			config({}),
			context(modelId),
		);

		expect(result.operations.language(modelId)).toEqual({
			provider: expectedProvider,
			modelId,
		});
	});
});

function config(
	overrides: Partial<GatewayResolvedProviderConfig>,
): GatewayResolvedProviderConfig {
	return {
		providerId: "vertex",
		...overrides,
	};
}

function context(modelId: string): GatewayProviderContext {
	return {
		provider: {
			id: "vertex",
			name: "Google Vertex AI",
			defaultModelId: modelId,
			models: [],
		},
		model: {
			providerId: "vertex",
			id: modelId,
			name: modelId,
		},
		config: config({}),
	};
}
