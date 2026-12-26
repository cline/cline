/** The local model servers Cline can manage. Each is also the id of the provider Cline chats through. */
export type LocalRuntime = "ollama" | "lmstudio";

export const LOCAL_RUNTIMES: Record<
	LocalRuntime,
	{
		name: string;
		defaultBaseUrl: string;
		downloadUrl: string;
		canCancelDownloads: boolean;
	}
> = {
	ollama: {
		name: "Ollama",
		defaultBaseUrl: "http://localhost:11434",
		downloadUrl: "https://ollama.com/download",
		canCancelDownloads: true,
	},
	lmstudio: {
		name: "LM Studio",
		defaultBaseUrl: "http://localhost:1234",
		downloadUrl: "https://lmstudio.ai/download",
		// LM Studio's REST API has no way to stop a download job.
		canCancelDownloads: false,
	},
};

export function isLocalRuntime(value: unknown): value is LocalRuntime {
	return value === "ollama" || value === "lmstudio";
}

/**
 * Curated models that work well with Cline, each with the context window
 * Cline should run it at. Ordered by how strongly we recommend them, so the
 * first one that fits a machine is its recommendation.
 *
 * `memoryGb` estimates weights plus KV cache at `contextWindow`; it is what
 * decides whether a model fits on the user's hardware.
 */
export interface LocalModelCatalogEntry {
	/** Ollama library names and LM Studio Hub keys. */
	ids: Record<LocalRuntime, string>;
	name: string;
	description: string;
	sizeGb: number;
	memoryGb: number;
	contextWindow: number;
	tags: string[];
}

export const LOCAL_MODEL_CATALOG: LocalModelCatalogEntry[] = [
	{
		ids: { ollama: "qwen3.8:27b", lmstudio: "qwen/qwen3.8-27b" },
		name: "Qwen3.8 27B",
		description:
			"The strongest all-round local model for agentic coding. Reliable tool use across long tasks.",
		sizeGb: 18,
		memoryGb: 23,
		contextWindow: 65536,
		tags: ["Best overall", "Vision"],
	},
	{
		ids: {
			ollama: "inkling-2-mini",
			lmstudio: "thinkingmachines/inkling-2-mini",
		},
		name: "Inkling 2 Mini",
		description:
			"Thinking Machines' open-weights model for coding agents and tool use. 26B parameters with 5.4B active per token.",
		sizeGb: 19,
		memoryGb: 24,
		contextWindow: 65536,
		tags: ["New", "Vision"],
	},
	{
		ids: { ollama: "laguna-xs-2.1", lmstudio: "poolside/laguna-xs-2.1" },
		name: "Laguna XS 2.1",
		description:
			"Mixture-of-experts model from Poolside built for long-horizon coding. Only 3B active parameters, so it's fast.",
		sizeGb: 20,
		memoryGb: 24,
		contextWindow: 65536,
		tags: ["Fast"],
	},
	{
		ids: { ollama: "qwen3.6:35b-a3b", lmstudio: "qwen/qwen3.6-35b-a3b" },
		name: "Qwen3.6 35B A3B",
		description:
			"Fast mixture-of-experts Qwen with solid agentic coding. A good pick when speed matters more than depth.",
		sizeGb: 24,
		memoryGb: 26,
		contextWindow: 65536,
		tags: ["Fast", "Vision"],
	},
	{
		ids: {
			ollama: "devstral-small-2:24b",
			lmstudio: "mistralai/devstral-small-2-2512",
		},
		name: "Devstral Small 2",
		description:
			"Mistral's agentic coding model, tuned for exploring codebases and editing many files.",
		sizeGb: 15,
		memoryGb: 21,
		contextWindow: 32768,
		tags: ["Vision"],
	},
	{
		ids: { ollama: "gpt-oss:20b", lmstudio: "openai/gpt-oss-20b" },
		name: "gpt-oss 20B",
		description:
			"OpenAI's open-weight reasoning model. Light on memory and quick, a great fit for 16-24 GB machines.",
		sizeGb: 14,
		memoryGb: 16,
		contextWindow: 65536,
		tags: ["Fast"],
	},
	{
		ids: { ollama: "qwen3-coder-next", lmstudio: "qwen/qwen3-coder-next" },
		name: "Qwen3-Coder-Next",
		description:
			"80B mixture-of-experts coder with 3B active parameters, for machines with 64 GB or more.",
		sizeGb: 52,
		memoryGb: 56,
		contextWindow: 65536,
		tags: ["Fast"],
	},
	{
		ids: { ollama: "qwen3:8b", lmstudio: "qwen/qwen3-8b" },
		name: "Qwen3 8B",
		description:
			"Small enough for 8-16 GB machines. Handles simple edits, but struggles with larger multi-step tasks.",
		sizeGb: 5.2,
		memoryGb: 10,
		contextWindow: 32768,
		tags: ["Lightweight"],
	},
];

/** Context window for installed models that aren't in the catalog; matches the SDK's Ollama default. */
export const DEFAULT_LOCAL_CONTEXT_WINDOW = 32768;

export interface LocalHardwareInfo {
	platform: string;
	arch: string;
	cpuModel: string;
	cpuCores: number;
	totalMemoryGb: number;
	unifiedMemory: boolean;
	gpus: { name: string; memoryGb: number }[];
}

export interface LocalModelPullProgress {
	runtime: LocalRuntime;
	model: string;
	status: string;
	completed: number;
	total: number;
	/** Set on the final event of a download. */
	done?: boolean;
	error?: string;
}

/** Payload of `get_local_models_status`, for one runtime. */
export interface LocalModelsStatus {
	runtime: LocalRuntime;
	hardware: LocalHardwareInfo;
	/** Whether each runtime is up, for picking between them. */
	runtimes: Record<LocalRuntime, { reachable: boolean; installed: boolean }>;
	/** The runtime provider's saved base URL and context window. */
	baseUrl: string;
	contextWindow?: number;
	reachable: boolean;
	/** Only checked while the runtime is unreachable. */
	install?: {
		installed: boolean;
		/** The base URL points at this machine, so Cline can start the runtime itself. */
		localServer: boolean;
	};
	/** Space on the drive the runtime stores models on. Local servers only. */
	disk?: { freeBytes: number; totalBytes: number };
	installed: {
		name: string;
		displayName?: string;
		sizeBytes: number;
		parameterSize: string;
		quantization: string;
		/** e.g. `tools`, `thinking`, `vision`. */
		capabilities: string[];
		/** The longest context the model supports, or 0 if unknown. */
		contextLength: number;
		/** False when Cline can't tell which files belong to the model. */
		deletable: boolean;
	}[];
	running: {
		name: string;
		sizeBytes: number;
		/** Unknown for LM Studio. */
		sizeVramBytes?: number;
		/** Unknown for LM Studio. */
		expiresAtMs?: number;
		contextLength: number;
	}[];
	activePulls: LocalModelPullProgress[];
}

/** Payload of `show_local_model`. */
export interface LocalModelDetails {
	name: string;
	architecture: string;
	parameterSize: string;
	quantization: string;
	format: string;
	contextLength: number;
	embeddingLength: number;
	layers: number;
	capabilities: string[];
	/** Ollama defaults baked into the model, e.g. `{ temperature: ["0.6"], stop: ["<|im_end|>"] }`. */
	parameters: Record<string, string[]>;
	template: string;
	system: string;
	license: string;
	modelfile: string;
	/** The settings LM Studio loaded the model with, while it's loaded. */
	loadConfig?: Record<string, string | number | boolean>;
}

export const LOCAL_MODEL_PULL_PROGRESS_EVENT = "local_model_pull_progress";

export const formatGb = (bytes: number) => `${(bytes / 1e9).toFixed(1)} GB`;

/** Memory is counted in binary gigabytes, the way RAM is sold and the machine summary shows it. */
export const formatMemory = (bytes: number) =>
	`${(bytes / 1024 ** 3).toFixed(1)} GB`;

export const formatContext = (tokens: number) =>
	`${Math.round(tokens / 1024)}K context`;

/** Ollama reports models pinned with keep_alive -1 as expiring centuries from now. */
export function isPinnedLoaded(expiresAtMs: number): boolean {
	return expiresAtMs - Date.now() >= 365 * 24 * 60 * 60 * 1000;
}

export function describeModelPlacement(
	running: Pick<
		LocalModelsStatus["running"][number],
		"sizeBytes" | "sizeVramBytes"
	>,
): string | undefined {
	if (running.sizeVramBytes === undefined) {
		return undefined;
	}
	if (running.sizeVramBytes <= 0) {
		return "on CPU";
	}
	if (running.sizeVramBytes >= running.sizeBytes) {
		return "on GPU";
	}
	return `${Math.round((running.sizeVramBytes / running.sizeBytes) * 100)}% on GPU`;
}

export function describeUnloadTime(
	expiresAtMs: number | undefined,
): string | undefined {
	if (expiresAtMs === undefined || expiresAtMs <= 0) {
		return undefined;
	}
	if (isPinnedLoaded(expiresAtMs)) {
		return "stays loaded until unloaded";
	}
	const time = new Date(expiresAtMs).toLocaleTimeString([], {
		hour: "numeric",
		minute: "2-digit",
	});
	return `unloads at ${time} if idle`;
}

/**
 * - `great`: fits entirely in GPU (or Apple unified) memory
 * - `slow`: only fits by spilling onto the CPU
 * - `too-large`: doesn't fit in memory at all
 */
export type LocalModelFit = "great" | "slow" | "too-large";

type LocalHardware = Pick<
	LocalHardwareInfo,
	"totalMemoryGb" | "unifiedMemory" | "gpus"
>;

/** System RAM plus dedicated GPU memory, in bytes. */
export function getMachineMemoryBytes(hardware: LocalHardware): number {
	const gpuGb = hardware.unifiedMemory
		? 0
		: hardware.gpus.reduce((sum, gpu) => sum + gpu.memoryGb, 0);
	return (hardware.totalMemoryGb + gpuGb) * 1024 ** 3;
}

export function getLocalMemoryBudget(hardware: LocalHardware): {
	gpuGb: number;
	totalGb: number;
} {
	if (hardware.unifiedMemory) {
		// macOS lets the GPU use roughly three quarters of unified memory.
		return {
			gpuGb: hardware.totalMemoryGb * 0.75,
			totalGb: hardware.totalMemoryGb * 0.85,
		};
	}
	const gpuGb = hardware.gpus.reduce((sum, gpu) => sum + gpu.memoryGb, 0);
	return { gpuGb, totalGb: gpuGb + hardware.totalMemoryGb * 0.7 };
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

export function evaluateLocalModelFit(
	memoryGb: number,
	hardware: LocalHardware,
): LocalModelFit {
	const { gpuGb, totalGb } = getLocalMemoryBudget(hardware);
	if (memoryGb <= gpuGb) {
		return "great";
	}
	return memoryGb <= totalGb ? "slow" : "too-large";
}

export function getRecommendedLocalModel(
	hardware: LocalHardware,
): LocalModelCatalogEntry | undefined {
	const great = LOCAL_MODEL_CATALOG.find(
		(entry) => evaluateLocalModelFit(entry.memoryGb, hardware) === "great",
	);
	if (great) {
		return great;
	}
	// Mixture-of-experts models only compute a few billion parameters per token, so they hold up far better on CPU.
	const slow = LOCAL_MODEL_CATALOG.filter(
		(entry) => evaluateLocalModelFit(entry.memoryGb, hardware) === "slow",
	);
	return slow.find((entry) => entry.tags.includes("Fast")) ?? slow[0];
}

export interface LocalModelRow {
	/** The name the runtime knows the model by. */
	model: string;
	section: "downloaded" | "recommended";
	size: string;
	quantization: string;
	/** The context window Cline runs the model at. */
	contextWindow: number;
	/** The longest context the model supports, or 0 if unknown. */
	maxContextWindow: number;
	/** Both are unknown when the runtime doesn't report capabilities. */
	tools?: boolean;
	thinking?: boolean;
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
	const running = new Map(
		status.running.map((model) => [normalize(model.name), model.contextLength]),
	);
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
			// The model in use keeps the window saved for it. LM Studio saves none
			// with the provider, so there the window it is loaded with stands in.
			const preferred =
				(model === activeModel &&
					(status.contextWindow || running.get(model))) ||
				(entry?.contextWindow ?? DEFAULT_LOCAL_CONTEXT_WINDOW);
			return {
				model,
				section: "downloaded",
				size: formatGb(installed.sizeBytes),
				quantization: installed.quantization,
				// Runtimes won't load past the model's own limit.
				contextWindow: installed.contextLength
					? Math.min(preferred, installed.contextLength)
					: preferred,
				maxContextWindow: installed.contextLength,
				tools:
					installed.capabilities.length > 0
						? installed.capabilities.includes("tools")
						: undefined,
				thinking:
					installed.capabilities.length > 0
						? installed.capabilities.includes("thinking")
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
				maxContextWindow: 0,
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

/**
 * The model to unload before Cline switches to `next`: the local model it was
 * using, unless that is the one being switched to. A model chosen for Cline
 * stays in memory until it is unloaded, and two of them may not fit together.
 */
export function getLocalModelToUnload(
	inUse: { provider: string; model?: string } | undefined,
	next: { runtime: LocalRuntime; model: string },
): { runtime: LocalRuntime; model: string } | undefined {
	if (!inUse?.model || !isLocalRuntime(inUse.provider)) {
		return undefined;
	}
	const model = normalizeLocalModelName(inUse.provider, inUse.model);
	return inUse.provider === next.runtime &&
		model === normalizeLocalModelName(next.runtime, next.model)
		? undefined
		: { runtime: inUse.provider, model };
}

/**
 * Context windows a user can pick for a model: powers of two from 16K up to
 * the model's own limit, which is included even when it isn't one. Cline's
 * own instructions and tools don't leave room for a task in less than 16K.
 */
export function getLocalContextWindowOptions(
	maxContextWindow: number,
): number[] {
	const max = maxContextWindow > 0 ? maxContextWindow : 131072;
	const options: number[] = [];
	for (let size = 16384; size < max; size *= 2) {
		options.push(size);
	}
	return [...options, max];
}

/** Where a runtime describes one of its models. */
export function getLocalModelPageUrl(
	runtime: LocalRuntime,
	model: string,
): string {
	return runtime === "ollama"
		? `https://ollama.com/library/${model.split(":")[0]}`
		: `https://lmstudio.ai/models/${model}`;
}

/**
 * Turns what a user typed or pasted into a name the runtime can download.
 * Ollama pulls Hugging Face repos as `hf.co/<user>/<repo>`; LM Studio takes
 * the link to the repo.
 */
export function toLocalModelDownloadName(
	runtime: LocalRuntime,
	input: string,
): string {
	let name = input.trim();
	while (name.endsWith("/")) {
		name = name.slice(0, -1);
	}
	const page = name.match(
		/^https?:\/\/(?:www\.)?(?:ollama\.com\/library|lmstudio\.ai\/models)\/(.+)$/,
	);
	if (page) {
		return page[1];
	}
	const huggingFace = name.match(
		/^https?:\/\/(?:www\.)?(?:huggingface\.co|hf\.co)\/([^/]+\/[^/?#]+)/,
	);
	if (!huggingFace) {
		return name;
	}
	return runtime === "ollama"
		? `hf.co/${huggingFace[1]}`
		: `https://huggingface.co/${huggingFace[1]}`;
}

/**
 * Parse `ollama show`'s `parameters` text, one `name value` pair per line.
 * Names like `stop` can repeat.
 */
export function parseOllamaParameters(text: string): Record<string, string[]> {
	const parameters: Record<string, string[]> = {};
	for (const line of text.split("\n")) {
		const match = line.trim().match(/^(\S+)\s+(.+)$/);
		if (!match) {
			continue;
		}
		const [, name, raw] = match;
		const value = raw.trim().replace(/^"(.*)"$/, "$1");
		parameters[name] = [...(parameters[name] ?? []), value];
	}
	return parameters;
}

/** Ollama treats an untagged name as `:latest`; LM Studio keys are used as is. */
export function normalizeLocalModelName(
	runtime: LocalRuntime,
	name: string,
): string {
	return runtime === "ollama" && !name.includes(":") ? `${name}:latest` : name;
}
