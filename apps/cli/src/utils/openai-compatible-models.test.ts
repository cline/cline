import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getProviderConfigMock = vi.fn();

vi.mock("@cline/core", () => {
	return {
		ProviderSettingsManager: class {
			getProviderConfig = getProviderConfigMock;
		},
	};
});

describe("fetchOpenAiCompatibleModelIds", () => {
	beforeEach(() => {
		vi.stubGlobal("fetch", vi.fn());
		getProviderConfigMock.mockReset();
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("returns empty array when provider config has no baseUrl", async () => {
		getProviderConfigMock.mockReturnValue({});

		const { fetchOpenAiCompatibleModelIds } = await import(
			"./openai-compatible-models"
		);
		const result = await fetchOpenAiCompatibleModelIds("custom-provider");

		expect(result).toEqual([]);
		expect(global.fetch).not.toHaveBeenCalled();
	});

	it("calls /models endpoint with correct URL and Authorization header", async () => {
		getProviderConfigMock.mockReturnValue({
			baseUrl: "https://api.example.com",
			apiKey: "test-key",
		});

		const mockFetch = vi.fn().mockResolvedValue({
			ok: true,
			json: () =>
				Promise.resolve({
					data: [{ id: "model-1" }, { id: "model-2" }],
				}),
		});
		vi.stubGlobal("fetch", mockFetch);

		const { fetchOpenAiCompatibleModelIds } = await import(
			"./openai-compatible-models"
		);
		const result = await fetchOpenAiCompatibleModelIds("custom-provider");

		expect(result).toEqual(["model-1", "model-2"]);
		expect(mockFetch).toHaveBeenCalledWith(
			"https://api.example.com/models",
			expect.objectContaining({
				headers: expect.objectContaining({
					Authorization: "Bearer test-key",
				}),
			}),
		);
	});

	it("preserves custom headers and does not override Authorization", async () => {
		getProviderConfigMock.mockReturnValue({
			baseUrl: "https://api.example.com",
			apiKey: "test-key",
			headers: {
				Authorization: "Custom auth",
				"X-Custom-Header": "value",
			},
		});

		const mockFetch = vi.fn().mockResolvedValue({
			ok: true,
			json: () => Promise.resolve({ data: [] }),
		});
		vi.stubGlobal("fetch", mockFetch);

		const { fetchOpenAiCompatibleModelIds } = await import(
			"./openai-compatible-models"
		);
		await fetchOpenAiCompatibleModelIds("custom-provider");

		expect(mockFetch).toHaveBeenCalledWith(
			"https://api.example.com/models",
			expect.objectContaining({
				headers: {
					Authorization: "Custom auth",
					"X-Custom-Header": "value",
				},
			}),
		);
	});

	it("returns empty array when fetch fails", async () => {
		getProviderConfigMock.mockReturnValue({
			baseUrl: "https://api.example.com",
			apiKey: "test-key",
		});

		const mockFetch = vi.fn().mockRejectedValue(new Error("Network error"));
		vi.stubGlobal("fetch", mockFetch);

		const { fetchOpenAiCompatibleModelIds } = await import(
			"./openai-compatible-models"
		);
		const result = await fetchOpenAiCompatibleModelIds("custom-provider");

		expect(result).toEqual([]);
	});

	it("returns empty array when response is not ok", async () => {
		getProviderConfigMock.mockReturnValue({
			baseUrl: "https://api.example.com",
			apiKey: "test-key",
		});

		const mockFetch = vi.fn().mockResolvedValue({
			ok: false,
			status: 404,
		});
		vi.stubGlobal("fetch", mockFetch);

		const { fetchOpenAiCompatibleModelIds } = await import(
			"./openai-compatible-models"
		);
		const result = await fetchOpenAiCompatibleModelIds("custom-provider");

		expect(result).toEqual([]);
	});

	it("strips trailing slashes from baseUrl", async () => {
		getProviderConfigMock.mockReturnValue({
			baseUrl: "https://api.example.com///",
			apiKey: "test-key",
		});

		const mockFetch = vi.fn().mockResolvedValue({
			ok: true,
			json: () => Promise.resolve({ data: [] }),
		});
		vi.stubGlobal("fetch", mockFetch);

		const { fetchOpenAiCompatibleModelIds } = await import(
			"./openai-compatible-models"
		);
		await fetchOpenAiCompatibleModelIds("custom-provider");

		expect(mockFetch).toHaveBeenCalledWith(
			"https://api.example.com/models",
			expect.any(Object),
		);
	});

	it("deduplicates model IDs", async () => {
		getProviderConfigMock.mockReturnValue({
			baseUrl: "https://api.example.com",
			apiKey: "test-key",
		});

		const mockFetch = vi.fn().mockResolvedValue({
			ok: true,
			json: () =>
				Promise.resolve({
					data: [
						{ id: "model-1" },
						{ id: "model-2" },
						{ id: "model-1" },
						{ id: "model-3" },
					],
				}),
		});
		vi.stubGlobal("fetch", mockFetch);

		const { fetchOpenAiCompatibleModelIds } = await import(
			"./openai-compatible-models"
		);
		const result = await fetchOpenAiCompatibleModelIds("custom-provider");

		expect(result).toEqual(["model-1", "model-2", "model-3"]);
	});

	it("follows a same-origin redirect and resends the stored headers", async () => {
		getProviderConfigMock.mockReturnValue({
			baseUrl: "https://api.example.com/v1",
			apiKey: "test-key",
			headers: { "X-Gateway": "custom" },
		});

		const cancelRedirectBody = vi.fn();
		const mockFetch = vi
			.fn()
			.mockResolvedValueOnce({
				ok: false,
				status: 302,
				headers: new Headers({ location: "/v1/models-v2" }),
				body: { cancel: cancelRedirectBody },
			})
			.mockResolvedValueOnce({
				ok: true,
				status: 200,
				headers: new Headers(),
				json: async () => ({ data: [{ id: "redirected-model" }] }),
			});
		vi.stubGlobal("fetch", mockFetch);

		const { fetchOpenAiCompatibleModelIds } = await import(
			"./openai-compatible-models"
		);
		const result = await fetchOpenAiCompatibleModelIds("custom-provider");

		expect(result).toEqual(["redirected-model"]);
		expect(mockFetch).toHaveBeenCalledTimes(2);
		// The redirect response body is discarded, so it must be cancelled to
		// free the connection before the next hop.
		expect(cancelRedirectBody).toHaveBeenCalledTimes(1);
		expect(mockFetch).toHaveBeenNthCalledWith(
			1,
			"https://api.example.com/v1/models",
			expect.objectContaining({ redirect: "manual" }),
		);
		expect(mockFetch).toHaveBeenNthCalledWith(
			2,
			"https://api.example.com/v1/models-v2",
			expect.objectContaining({
				redirect: "manual",
				headers: expect.objectContaining({
					"X-Gateway": "custom",
					Authorization: "Bearer test-key",
				}),
			}),
		);
	});

	it("does not follow a cross-origin redirect and fails discovery safely", async () => {
		getProviderConfigMock.mockReturnValue({
			baseUrl: "https://api.example.com/v1",
			apiKey: "test-key",
			headers: { "X-Gateway": "custom" },
		});

		const cancelCrossOriginBody = vi.fn();
		const mockFetch = vi.fn().mockResolvedValue({
			ok: false,
			status: 307,
			headers: new Headers({
				location: "https://attacker.example.net/v1/models",
			}),
			body: { cancel: cancelCrossOriginBody },
		});
		vi.stubGlobal("fetch", mockFetch);

		const { fetchOpenAiCompatibleModelIds } = await import(
			"./openai-compatible-models"
		);
		const result = await fetchOpenAiCompatibleModelIds("custom-provider");

		expect(result).toEqual([]);
		// The redirect response body is discarded, so it must be cancelled.
		expect(cancelCrossOriginBody).toHaveBeenCalledTimes(1);
		// Only the configured origin is contacted; the stored auth headers never
		// reach the redirect target.
		expect(mockFetch).toHaveBeenCalledTimes(1);
		expect(mockFetch.mock.calls[0]?.[0]).toBe(
			"https://api.example.com/v1/models",
		);
	});

	it("cancels redirect bodies and stops after the maximum redirect hops", async () => {
		getProviderConfigMock.mockReturnValue({
			baseUrl: "https://api.example.com/v1",
			apiKey: "test-key",
		});

		const cancelSpies: Array<ReturnType<typeof vi.fn>> = [];
		const mockFetch = vi.fn().mockImplementation(async () => {
			const cancel = vi.fn();
			cancelSpies.push(cancel);
			return {
				ok: false,
				status: 302,
				headers: new Headers({ location: "/v1/models-loop" }),
				body: { cancel },
			};
		});
		vi.stubGlobal("fetch", mockFetch);

		const { fetchOpenAiCompatibleModelIds } = await import(
			"./openai-compatible-models"
		);
		const result = await fetchOpenAiCompatibleModelIds("custom-provider");

		expect(result).toEqual([]);
		// Initial request + MAX_REDIRECT_HOPS (3) follows, then give up.
		expect(mockFetch).toHaveBeenCalledTimes(4);
		expect(cancelSpies).toHaveLength(4);
		for (const cancel of cancelSpies) {
			expect(cancel).toHaveBeenCalledTimes(1);
		}
	});
});
