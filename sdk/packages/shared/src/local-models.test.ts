import { describe, expect, it } from "vitest";
import {
	buildLocalModelRows,
	evaluateLocalModelFit,
	getLocalContextWindowOptions,
	getLocalModelPageUrl,
	getLocalModelToUnload,
	getMachineMemoryBytes,
	getRecommendedLocalModel,
	type LocalModelsStatus,
	normalizeLocalModelName,
	parseOllamaParameters,
	toLocalModelDownloadName,
} from "./local-models";

const mac = (totalMemoryGb: number) => ({
	totalMemoryGb,
	unifiedMemory: true,
	gpus: [],
});
const pc = (totalMemoryGb: number, vramGb?: number) => ({
	totalMemoryGb,
	unifiedMemory: false,
	gpus: vramGb ? [{ name: "GPU", memoryGb: vramGb }] : [],
});

describe("local models", () => {
	it("rates fit against GPU memory first, then system memory", () => {
		expect(evaluateLocalModelFit(23, pc(64, 24))).toBe("great");
		expect(evaluateLocalModelFit(23, pc(32, 12))).toBe("slow");
		expect(evaluateLocalModelFit(56, pc(16, 8))).toBe("too-large");
		expect(evaluateLocalModelFit(10, pc(32))).toBe("slow");
	});

	it("recommends Qwen3.8 27B when it fits on the GPU", () => {
		expect(getRecommendedLocalModel(mac(32))?.ids.ollama).toBe("qwen3.8:27b");
		expect(getRecommendedLocalModel(pc(32, 24))?.ids.ollama).toBe(
			"qwen3.8:27b",
		);
	});

	it("falls back to smaller models on smaller machines", () => {
		expect(getRecommendedLocalModel(mac(24))?.ids.ollama).toBe("gpt-oss:20b");
		expect(getRecommendedLocalModel(mac(16))?.ids.ollama).toBe("qwen3:8b");
	});

	it("prefers mixture-of-experts models when only the CPU can run them", () => {
		expect(getRecommendedLocalModel(pc(32))?.ids.ollama).toBe("gpt-oss:20b");
		expect(getRecommendedLocalModel(pc(4))).toBeUndefined();
	});

	it("treats untagged Ollama names as :latest but keeps LM Studio keys", () => {
		expect(normalizeLocalModelName("ollama", "laguna-xs-2.1")).toBe(
			"laguna-xs-2.1:latest",
		);
		expect(normalizeLocalModelName("ollama", "qwen3.8:27b")).toBe(
			"qwen3.8:27b",
		);
		expect(normalizeLocalModelName("lmstudio", "qwen/qwen3-8b")).toBe(
			"qwen/qwen3-8b",
		);
	});

	it("parses ollama show parameters, keeping repeated stop sequences", () => {
		expect(
			parseOllamaParameters(
				[
					"repeat_penalty                 1",
					'stop                           "<|im_start|>"',
					'stop                           "<|im_end|>"',
					"temperature                    0.6",
					"",
				].join("\n"),
			),
		).toEqual({
			repeat_penalty: ["1"],
			stop: ["<|im_start|>", "<|im_end|>"],
			temperature: ["0.6"],
		});
		expect(parseOllamaParameters("")).toEqual({});
	});

	it("counts dedicated GPU memory but not unified memory twice", () => {
		expect(getMachineMemoryBytes(pc(32, 24))).toBe(56 * 1024 ** 3);
		expect(getMachineMemoryBytes(mac(32))).toBe(32 * 1024 ** 3);
	});
});

type Installed = LocalModelsStatus["installed"][number];

function installed(
	name: string,
	overrides: Partial<Installed> = {},
): Installed {
	return {
		name,
		sizeBytes: 1e9,
		parameterSize: "",
		quantization: "Q4_K_M",
		capabilities: ["tools"],
		contextLength: 0,
		deletable: true,
		...overrides,
	};
}

function status(overrides: Partial<LocalModelsStatus> = {}): LocalModelsStatus {
	return {
		runtime: "ollama",
		// A 64 GB Apple Silicon Mac: 48 GB for the GPU.
		hardware: {
			platform: "darwin",
			arch: "arm64",
			cpuModel: "Apple M4 Max",
			cpuCores: 16,
			totalMemoryGb: 64,
			unifiedMemory: true,
			gpus: [],
		},
		runtimes: {
			ollama: { reachable: true, installed: true },
			lmstudio: { reachable: false, installed: false },
		},
		baseUrl: "",
		reachable: true,
		installed: [],
		running: [],
		activePulls: [],
		...overrides,
	};
}

describe("local model downloads and context windows", () => {
	it("offers context windows up to the model's limit", () => {
		expect(getLocalContextWindowOptions(32768)).toEqual([16384, 32768]);
		// A model whose limit is below the floor only offers its limit.
		expect(getLocalContextWindowOptions(8192)).toEqual([8192]);
		expect(getLocalContextWindowOptions(40960).at(-1)).toBe(40960);
		// Unknown limit.
		expect(getLocalContextWindowOptions(0).at(-1)).toBe(131072);
	});

	it("unloads the local model Cline was using before switching to another", () => {
		const next = { runtime: "ollama" as const, model: "qwen3:4b" };
		expect(
			getLocalModelToUnload({ provider: "ollama", model: "qwen3" }, next),
		).toEqual({ runtime: "ollama", model: "qwen3:latest" });
		expect(
			getLocalModelToUnload(
				{ provider: "lmstudio", model: "qwen3-0.6b" },
				next,
			),
		).toEqual({ runtime: "lmstudio", model: "qwen3-0.6b" });
		// The same model again, a provider that isn't local, and nothing in use.
		expect(
			getLocalModelToUnload({ provider: "ollama", model: "qwen3:4b" }, next),
		).toBeUndefined();
		expect(
			getLocalModelToUnload({ provider: "anthropic", model: "claude" }, next),
		).toBeUndefined();
		expect(getLocalModelToUnload(undefined, next)).toBeUndefined();
	});

	it("links each runtime's model page", () => {
		expect(getLocalModelPageUrl("ollama", "qwen3:8b")).toBe(
			"https://ollama.com/library/qwen3",
		);
		expect(getLocalModelPageUrl("lmstudio", "qwen/qwen3-8b")).toBe(
			"https://lmstudio.ai/models/qwen/qwen3-8b",
		);
	});

	it("turns pasted links into names the runtime can download", () => {
		const link =
			"https://huggingface.co/lmstudio-community/Qwen3-0.6B-GGUF/tree/main";
		expect(toLocalModelDownloadName("ollama", link)).toBe(
			"hf.co/lmstudio-community/Qwen3-0.6B-GGUF",
		);
		expect(toLocalModelDownloadName("lmstudio", link)).toBe(
			"https://huggingface.co/lmstudio-community/Qwen3-0.6B-GGUF",
		);
		expect(
			toLocalModelDownloadName("ollama", "https://ollama.com/library/qwen3:8b"),
		).toBe("qwen3:8b");
		expect(
			toLocalModelDownloadName(
				"lmstudio",
				"https://lmstudio.ai/models/qwen/qwen3-8b",
			),
		).toBe("qwen/qwen3-8b");
		expect(toLocalModelDownloadName("ollama", "  llama3.2  ")).toBe("llama3.2");
	});
});

describe("buildLocalModelRows", () => {
	it("lists downloaded models largest first, then the rest of the catalog", () => {
		const rows = buildLocalModelRows(
			status({
				installed: [
					installed("my-model", { sizeBytes: 2e9 }),
					installed("qwen3.8:27b", { sizeBytes: 18e9 }),
				],
			}),
		);

		expect(rows.slice(0, 2).map((row) => [row.model, row.section])).toEqual([
			["qwen3.8:27b", "downloaded"],
			["my-model:latest", "downloaded"],
		]);
		const others = rows.slice(2);
		expect(others.every((row) => row.section === "recommended")).toBe(true);
		expect(others.map((row) => row.model)).not.toContain("qwen3.8:27b");
	});

	it("rates catalog models against the hardware and leaves others unrated", () => {
		const rows = buildLocalModelRows(
			status({ installed: [installed("my-model"), installed("qwen3.8:27b")] }),
		);
		const fitOf = (model: string) =>
			rows.find((row) => row.model === model)?.fit;

		expect(fitOf("qwen3.8:27b")).toBe("great");
		expect(fitOf("qwen3-coder-next:latest")).toBe("too-large");
		expect(fitOf("my-model:latest")).toBeUndefined();
		expect(
			rows.filter((row) => row.recommended).map((row) => row.model),
		).toEqual(["qwen3.8:27b"]);
	});

	it("marks the model Cline last ran with, matching untagged names", () => {
		const rows = buildLocalModelRows(
			status({
				installed: [installed("my-model:latest"), installed("other")],
				running: [
					{ name: "my-model:latest", sizeBytes: 1e9, contextLength: 0 },
				],
			}),
			{ provider: "ollama", model: "my-model" },
		);

		expect(rows[0]).toMatchObject({
			model: "my-model:latest",
			inUse: true,
			loaded: true,
		});
		expect(rows[1]).toMatchObject({ inUse: false, loaded: false });
		expect(
			buildLocalModelRows(status({ installed: [installed("my-model")] }), {
				provider: "lmstudio",
				model: "my-model",
			})[0].inUse,
		).toBe(false);
	});

	it("runs each model at its catalog context window, within the model's limit", () => {
		const rows = buildLocalModelRows(
			status({
				contextWindow: 16384,
				installed: [
					installed("qwen3.8:27b", { contextLength: 262144 }),
					installed("devstral-small-2:24b", { contextLength: 8192 }),
					installed("my-model"),
					installed("active-model"),
				],
			}),
			{ provider: "ollama", model: "active-model" },
		);
		const contextWindow = (model: string) =>
			rows.find((row) => row.model === model)?.contextWindow;

		expect(contextWindow("qwen3.8:27b")).toBe(65536);
		expect(contextWindow("devstral-small-2:24b")).toBe(8192);
		expect(contextWindow("my-model:latest")).toBe(32768);
		// The model in use keeps the context window saved for it.
		expect(contextWindow("active-model:latest")).toBe(16384);
	});

	it("reports thinking support from the runtime's capabilities", () => {
		const rows = buildLocalModelRows(
			status({
				installed: [
					installed("thinking-model", { capabilities: ["tools", "thinking"] }),
					installed("plain-model", { capabilities: ["tools"] }),
					installed("unknown-model", { capabilities: [] }),
				],
			}),
		);
		const thinkingOf = (model: string) =>
			rows.find((row) => row.model === model)?.thinking;

		expect(thinkingOf("thinking-model:latest")).toBe(true);
		expect(thinkingOf("plain-model:latest")).toBe(false);
		expect(thinkingOf("unknown-model:latest")).toBeUndefined();
		expect(
			rows
				.filter((row) => row.section === "recommended")
				.every((row) => row.thinking === undefined),
		).toBe(true);
	});
});
