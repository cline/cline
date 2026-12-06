import type { LocalModelsStatus } from "@cline/shared";
import { describe, expect, it } from "vitest";
import {
	buildLocalModelRows,
	describeRowState,
	formatLocalModelCells,
	formatLocalModelHeader,
	getLocalModelLayout,
	getVisibleRowRange,
} from "./model";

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
});

describe("describeRowState", () => {
	const [row] = buildLocalModelRows(
		status({ installed: [installed("my-model")] }),
	);

	it("shows download progress over everything else", () => {
		const pull = { runtime: "ollama" as const, model: row.model };
		expect(
			describeRowState(
				{ ...row, loaded: true },
				{ ...pull, status: "pulling", completed: 61, total: 100 },
			),
		).toBe("downloading 61%");
		expect(
			describeRowState(row, {
				...pull,
				status: "pulling manifest",
				completed: 0,
				total: 0,
			}),
		).toBe("pulling manifest");
	});

	it("combines loaded and in use", () => {
		expect(describeRowState({ ...row, loaded: true, inUse: true })).toBe(
			"loaded · in use",
		);
		expect(describeRowState(row)).toBe("");
	});
});

describe("formatLocalModelCells", () => {
	it("truncates names that don't fit the model column and hides :latest", () => {
		const [row] = buildLocalModelRows(
			status({ installed: [installed("a-very-long-model-name:latest")] }),
		);
		const wide = getLocalModelLayout([row], 60);
		expect(wide).toEqual({ compact: true, modelWidth: 16 });
		expect(formatLocalModelCells(row, wide).model).toBe("a-very-long-mo… ");
	});

	it("drops the quantization and tools columns on narrow terminals", () => {
		const [row] = buildLocalModelRows(
			status({ installed: [installed("my-model")] }),
		);
		const narrow = getLocalModelLayout([row], 80);
		const wide = getLocalModelLayout([row], 120);

		expect(formatLocalModelHeader(narrow)).not.toContain("Quant");
		expect(formatLocalModelCells(row, narrow).details).not.toContain("Q4_K_M");
		expect(formatLocalModelHeader(wide)).toContain("Quant");
		expect(formatLocalModelCells(row, wide)).toMatchObject({
			model: "my-model".padEnd(16),
			details: expect.stringMatching(/^1\.0 GB\s+Q4_K_M\s+32K\s+✓\s+$/),
		});
	});
});

describe("getVisibleRowRange", () => {
	it("shows everything when it fits", () => {
		expect(getVisibleRowRange(5, 4, 10)).toEqual({ start: 0, end: 5 });
	});

	it("keeps the selected row in view at both ends and in the middle", () => {
		expect(getVisibleRowRange(20, 0, 6)).toEqual({ start: 0, end: 6 });
		expect(getVisibleRowRange(20, 10, 6)).toEqual({ start: 7, end: 13 });
		expect(getVisibleRowRange(20, 19, 6)).toEqual({ start: 14, end: 20 });
	});
});
