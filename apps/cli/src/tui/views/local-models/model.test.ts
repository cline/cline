import { buildLocalModelRows, type LocalModelsStatus } from "@cline/shared";
import { describe, expect, it } from "vitest";
import {
	buildLocalModelSwitchSettings,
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

describe("buildLocalModelSwitchSettings", () => {
	const existing = {
		provider: "ollama" as const,
		model: "qwen3:1.7b",
		reasoning: { enabled: true, effort: "high" as const },
	};

	it.each([
		{ model: "plain-model", capabilities: ["tools"] },
		{ model: "unknown-model", capabilities: [] },
	])("clears a saved thinking level for $model", ({ model, capabilities }) => {
		const [row] = buildLocalModelRows(
			status({ installed: [installed(model, { capabilities })] }),
		);
		expect(buildLocalModelSwitchSettings(existing, "ollama", row)).toEqual({
			provider: "ollama",
			model: `${model}:latest`,
			contextWindow: 32768,
			reasoning: { enabled: false },
		});
	});

	it("keeps a saved thinking level when the model reports thinking", () => {
		const [row] = buildLocalModelRows(
			status({
				installed: [
					installed("thinking-model", { capabilities: ["tools", "thinking"] }),
				],
			}),
		);
		expect(buildLocalModelSwitchSettings(existing, "ollama", row)).toEqual({
			provider: "ollama",
			model: "thinking-model:latest",
			contextWindow: 32768,
			reasoning: { enabled: true, effort: "high" },
		});
	});
});
