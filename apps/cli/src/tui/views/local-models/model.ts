import {
	getLocalMemoryBudget,
	LOCAL_RUNTIMES,
	type LocalHardwareInfo,
	type LocalModelFit,
	type LocalModelPullProgress,
	type LocalModelRow,
	type LocalModelsStatus,
	type LocalRuntime,
} from "@cline/shared";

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
