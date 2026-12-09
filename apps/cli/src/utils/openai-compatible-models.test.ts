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
});
