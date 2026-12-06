import {
	DEFAULT_LOCAL_CONTEXT_WINDOW,
	evaluateLocalModelFit,
	formatGb,
	getLocalMemoryBudget,
	getRecommendedLocalModel,
	LOCAL_MODEL_CATALOG,
	LOCAL_RUNTIMES,
	type LocalHardwareInfo,
	type LocalModelFit,
	type LocalModelPullProgress,
	type LocalModelsStatus,
	type LocalRuntime,
	normalizeLocalModelName,
} from "@cline/shared";

export interface LocalModelRow {
	/** The name the runtime knows the model by. */
	model: string;
	section: "downloaded" | "recommended";
	size: string;
	quantization: string;
	/** The context window Cline runs the model at. */
	contextWindow: number;
	/** Unknown when the runtime doesn't report capabilities. */
	tools?: boolean;
	/** Only known for models in the catalog. */
	fit?: LocalModelFit;
	/** The catalog's first pick for this machine. */
	recommended: boolean;
	installed: boolean;
	loaded: boolean;
	inUse: boolean;
	deletable: boolean;
	downloadBytes: number;
}

const FIT_LABELS: Record<LocalModelFit, string> = {
	great: "runs well",
	slow: "runs slowly",
	"too-large": "too large",
};

export const LOCAL_RUNTIME_DOWNLOAD_URLS: Record<LocalRuntime, string> = {
	ollama: "https://ollama.com/download",
	lmstudio: "https://lmstudio.ai/download",
};

const FIT_WIDTH = 13;
/** Room kept for the state column, e.g. `● loaded · in use`. */
const STATE_WIDTH = 20;

export interface LocalModelLayout {
	modelWidth: number;
	/** Narrow terminals drop the quantization and tools columns. */
	compact: boolean;
}

/** Ollama's implied `:latest` tag is noise in a list. */
const displayName = (model: string) => model.replace(/:latest$/, "");

function fitCell(text: string, width: number): string {
	return text.length >= width
		? `${text.slice(0, width - 2)}… `
		: text.padEnd(width);
}

function formatDetails(
	compact: boolean,
	size: string,
	quantization: string,
	context: string,
	tools: string,
): string {
	return (
		size.padEnd(10) +
		(compact ? "" : fitCell(quantization, 9)) +
		context.padEnd(9) +
		(compact ? "" : tools.padEnd(7))
	);
}

export function getLocalModelLayout(
	rows: LocalModelRow[],
	terminalWidth: number,
): LocalModelLayout {
	const compact = terminalWidth < 100;
	const others = formatDetails(compact, "", "", "", "").length + FIT_WIDTH;
	const longest = Math.max(
		5,
		...rows.map((row) => displayName(row.model).length),
	);
	return {
		compact,
		modelWidth: Math.max(
			16,
			Math.min(longest + 2, terminalWidth - others - STATE_WIDTH),
		),
	};
}

export function formatLocalModelHeader(layout: LocalModelLayout): string {
	return (
		fitCell("Model", layout.modelWidth) +
		formatDetails(layout.compact, "Size", "Quant", "Context", "Tools") +
		"Fit".padEnd(FIT_WIDTH)
	);
}

/** The row's fixed-width cells, in column order, without the trailing state. */
export function formatLocalModelCells(
	row: LocalModelRow,
	layout: LocalModelLayout,
): { model: string; details: string; fit: string } {
	return {
		model: fitCell(displayName(row.model), layout.modelWidth),
		details: formatDetails(
			layout.compact,
			row.size,
			row.quantization,
			`${Math.round(row.contextWindow / 1024)}K`,
			row.tools === undefined ? "" : row.tools ? "✓" : "–",
		),
		fit: (row.fit ? FIT_LABELS[row.fit] : "").padEnd(FIT_WIDTH),
	};
}

export function describeLocalHardware(hardware: LocalHardwareInfo): string {
	const memory = `${Math.round(hardware.totalMemoryGb)} GB`;
	const cpu = `${hardware.cpuModel} · ${hardware.cpuCores} cores`;
	if (hardware.unifiedMemory) {
		return `${cpu} · ${memory} unified memory`;
	}
	const gpus = hardware.gpus
		.map((gpu) => `${gpu.name} (${Math.round(gpu.memoryGb)} GB)`)
		.join(", ");
	return [cpu, `${memory} RAM`, gpus].filter(Boolean).join(" · ");
}

export function describeMemoryBudget(hardware: LocalHardwareInfo): string {
	const { gpuGb } = getLocalMemoryBudget(hardware);
	return gpuGb > 0
		? `Models up to ~${Math.floor(gpuGb)} GB run fully on the GPU`
		: "No supported GPU found, so models run on the CPU and respond slowly";
}

export function describeRuntimeState(summary: {
	reachable: boolean;
	installed: boolean;
}): string {
	if (summary.reachable) {
		return "running";
	}
	return summary.installed ? "installed, not running" : "not installed";
}

export function getRuntimeAddress(status: LocalModelsStatus): string {
	return status.baseUrl || LOCAL_RUNTIMES[status.runtime].defaultBaseUrl;
}

/**
 * Downloaded models, largest first, then the catalog models that aren't
 * downloaded yet. `inUse` is the provider and model Cline last ran with.
 */
export function buildLocalModelRows(
	status: LocalModelsStatus,
	inUse?: { provider: string; model?: string },
): LocalModelRow[] {
	const runtime = status.runtime;
	const normalize = (name: string) => normalizeLocalModelName(runtime, name);
	const catalog = new Map(
		LOCAL_MODEL_CATALOG.map((entry) => [normalize(entry.ids[runtime]), entry]),
	);
	const running = new Set(status.running.map((model) => normalize(model.name)));
	const activeModel =
		inUse?.provider === runtime && inUse.model
			? normalize(inUse.model)
			: undefined;
	const recommended = getRecommendedLocalModel(status.hardware);

	const downloaded = [...status.installed]
		.sort((a, b) => b.sizeBytes - a.sizeBytes)
		.map((installed): LocalModelRow => {
			const model = normalize(installed.name);
			const entry = catalog.get(model);
			const preferred =
				model === activeModel && status.contextWindow
					? status.contextWindow
					: (entry?.contextWindow ?? DEFAULT_LOCAL_CONTEXT_WINDOW);
			return {
				model,
				section: "downloaded",
				size: formatGb(installed.sizeBytes),
				quantization: installed.quantization,
				// Runtimes won't load past the model's own limit.
				contextWindow: installed.contextLength
					? Math.min(preferred, installed.contextLength)
					: preferred,
				tools:
					installed.capabilities.length > 0
						? installed.capabilities.includes("tools")
						: undefined,
				fit: entry
					? evaluateLocalModelFit(entry.memoryGb, status.hardware)
					: undefined,
				recommended: !!entry && entry === recommended,
				installed: true,
				loaded: running.has(model),
				inUse: model === activeModel,
				deletable: installed.deletable,
				downloadBytes: installed.sizeBytes,
			};
		});

	const installedNames = new Set(downloaded.map((row) => row.model));
	const notDownloaded = [...catalog.entries()]
		.filter(([model]) => !installedNames.has(model))
		.map(
			([model, entry]): LocalModelRow => ({
				model,
				section: "recommended",
				size: `${entry.sizeGb} GB`,
				quantization: "",
				contextWindow: entry.contextWindow,
				tools: true,
				fit: evaluateLocalModelFit(entry.memoryGb, status.hardware),
				recommended: entry === recommended,
				installed: false,
				loaded: false,
				inUse: false,
				deletable: false,
				downloadBytes: entry.sizeGb * 1e9,
			}),
		);

	return [...downloaded, ...notDownloaded];
}

export function describeRowState(
	row: LocalModelRow,
	pull?: LocalModelPullProgress,
): string {
	if (pull) {
		return pull.total > 0
			? `downloading ${Math.floor((pull.completed / pull.total) * 100)}%`
			: pull.status;
	}
	return [
		row.loaded ? "loaded" : "",
		row.inUse ? "in use" : "",
		row.recommended && !row.installed ? "recommended" : "",
	]
		.filter(Boolean)
		.join(" · ");
}

/** The other runtime, for the switch key. */
export function nextLocalRuntime(runtime: LocalRuntime): LocalRuntime {
	const runtimes = Object.keys(LOCAL_RUNTIMES) as LocalRuntime[];
	return runtimes[(runtimes.indexOf(runtime) + 1) % runtimes.length];
}

/**
 * The slice of `count` rows to show when only `max` fit, keeping `selected`
 * in view.
 */
export function getVisibleRowRange(
	count: number,
	selected: number,
	max: number,
): { start: number; end: number } {
	if (count <= max) {
		return { start: 0, end: count };
	}
	const start = Math.max(
		0,
		Math.min(selected - Math.floor(max / 2), count - max),
	);
	return { start, end: start + max };
}
