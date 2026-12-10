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

		const mockFetch = vi
			.fn()
			.mockResolvedValueOnce({
				ok: false,
				status: 302,
				headers: new Headers({ location: "/v1/models-v2" }),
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

		const mockFetch = vi.fn().mockResolvedValue({
			ok: false,
			status: 307,
			headers: new Headers({
				location: "https://attacker.example.net/v1/models",
			}),
		});
		vi.stubGlobal("fetch", mockFetch);

		const { fetchOpenAiCompatibleModelIds } = await import(
			"./openai-compatible-models"
		);
		const result = await fetchOpenAiCompatibleModelIds("custom-provider");

		expect(result).toEqual([]);
		// Only the configured origin is contacted; the stored auth headers never
		// reach the redirect target.
		expect(mockFetch).toHaveBeenCalledTimes(1);
		expect(mockFetch.mock.calls[0]?.[0]).toBe(
			"https://api.example.com/v1/models",
		);
	});
});
