import { execFile } from "node:child_process";
import { statfs } from "node:fs/promises";
import os from "node:os";
import { promisify } from "node:util";
import type {
	LocalHardwareInfo,
	LocalModelPullProgress,
	LocalModelsStatus,
	LocalRuntime,
} from "@cline/shared";
import { clearPublicModelsCatalogCache } from "../llms/provider-defaults";
import { lmstudioBackend } from "./runtimes/lmstudio";
import { ollamaBackend } from "./runtimes/ollama";
import type { LocalRuntimeBackend } from "./runtimes/shared";

const execFileAsync = promisify(execFile);
const BYTES_PER_GB = 1024 ** 3;
const PROGRESS_THROTTLE_MS = 250;

export const LOCAL_RUNTIME_BACKENDS: Record<LocalRuntime, LocalRuntimeBackend> =
	{
		ollama: ollamaBackend,
		lmstudio: lmstudioBackend,
	};

let hardwarePromise: Promise<LocalHardwareInfo> | undefined;

// Downloads outlive whatever screen started them (an 18 GB pull takes a
// while), so they are tracked here for the life of the process.
const activePulls = new Map<
	string,
	{ progress: LocalModelPullProgress; abort: AbortController }
>();

async function detectNvidiaGpus(): Promise<LocalHardwareInfo["gpus"]> {
	try {
		const { stdout } = await execFileAsync(
			"nvidia-smi",
			["--query-gpu=name,memory.total", "--format=csv,noheader,nounits"],
			{ timeout: 3000, windowsHide: true },
		);
		return stdout
			.split("\n")
			.map((line) => line.split(",").map((part) => part.trim()))
			.filter(([name, memoryMib]) => name && Number(memoryMib) > 0)
			.map(([name, memoryMib]) => ({
				name,
				memoryGb: Number(memoryMib) / 1024,
			}));
	} catch {
		return [];
	}
}

async function detectHardware(): Promise<LocalHardwareInfo> {
	const platform = os.platform();
	const arch = os.arch();
	const cpus = os.cpus();
	// Apple Silicon GPUs share system memory, so there is no separate VRAM to query.
	const unifiedMemory = platform === "darwin" && arch === "arm64";
	return {
		platform,
		arch,
		cpuModel: cpus[0]?.model.trim() ?? "",
		cpuCores: cpus.length,
		totalMemoryGb: os.totalmem() / BYTES_PER_GB,
		unifiedMemory,
		gpus: unifiedMemory ? [] : await detectNvidiaGpus(),
	};
}

async function readDiskSpace(
	backend: LocalRuntimeBackend,
): Promise<LocalModelsStatus["disk"]> {
	for (const dir of [...(await backend.modelDirs()), os.homedir()]) {
		try {
			const stats = await statfs(dir);
			return {
				freeBytes: stats.bavail * stats.bsize,
				totalBytes: stats.blocks * stats.bsize,
			};
		} catch {}
	}
	return undefined;
}

async function readRuntimeSummaries(): Promise<LocalModelsStatus["runtimes"]> {
	const entries = await Promise.all(
		(Object.keys(LOCAL_RUNTIME_BACKENDS) as LocalRuntime[]).map(
			async (runtime) => {
				const backend = LOCAL_RUNTIME_BACKENDS[runtime];
				const reachable = await backend.isReachable();
				const installed = reachable || (await backend.isInstalled());
				return [runtime, { reachable, installed }] as const;
			},
		),
	);
	return Object.fromEntries(entries) as LocalModelsStatus["runtimes"];
}

/** Without a saved choice, prefer whichever runtime is running, then whichever is installed. */
function pickRuntime(runtimes: LocalModelsStatus["runtimes"]): LocalRuntime {
	const order: LocalRuntime[] = ["ollama", "lmstudio"];
	return (
		order.find((runtime) => runtimes[runtime].reachable) ??
		order.find((runtime) => runtimes[runtime].installed) ??
		"ollama"
	);
}

export async function getLocalModelsStatus(
	requested?: LocalRuntime,
): Promise<LocalModelsStatus> {
	hardwarePromise ??= detectHardware();
	const [hardware, runtimes] = await Promise.all([
		hardwarePromise,
		readRuntimeSummaries(),
	]);
	const runtime = requested ?? pickRuntime(runtimes);
	const backend = LOCAL_RUNTIME_BACKENDS[runtime];
	const { baseUrl, contextWindow } = backend.readSettings();
	const local = backend.isLocal();
	const base = {
		runtime,
		hardware,
		runtimes,
		baseUrl,
		contextWindow,
		disk: local ? await readDiskSpace(backend) : undefined,
		activePulls: [...activePulls.values()]
			.map((pull) => pull.progress)
			.filter((progress) => progress.runtime === runtime),
	};
	if (runtimes[runtime].reachable) {
		try {
			return { ...base, reachable: true, ...(await backend.readModels()) };
		} catch {}
	}
	return {
		...base,
		reachable: false,
		install: { installed: runtimes[runtime].installed, localServer: local },
		installed: [],
		running: [],
	};
}

/**
 * Starts downloading a model and returns right away. `onProgress` is called
 * as the download advances, and a last time with `done` set. Asking for a
 * model that is already downloading returns that download's progress, and
 * `onProgress` isn't called.
 */
export function startLocalModelPull(
	runtime: LocalRuntime,
	model: string,
	onProgress: (progress: LocalModelPullProgress) => void,
): LocalModelPullProgress {
	const key = `${runtime}:${model}`;
	const existing = activePulls.get(key);
	if (existing) {
		return existing.progress;
	}

	const abort = new AbortController();
	const pull = {
		progress: {
			runtime,
			model,
			status: "starting",
			completed: 0,
			total: 0,
		} as LocalModelPullProgress,
		abort,
	};
	activePulls.set(key, pull);

	void (async () => {
		let final: LocalModelPullProgress = {
			...pull.progress,
			status: "success",
			done: true,
		};
		let lastNotifiedAt = 0;
		try {
			await LOCAL_RUNTIME_BACKENDS[runtime].pull(
				model,
				(progress) => {
					const statusChanged = progress.status !== pull.progress.status;
					pull.progress = { runtime, model, ...progress };
					const now = Date.now();
					if (statusChanged || now - lastNotifiedAt >= PROGRESS_THROTTLE_MS) {
						lastNotifiedAt = now;
						onProgress(pull.progress);
					}
				},
				abort.signal,
			);
		} catch (error) {
			final = {
				...final,
				status: "error",
				error: abort.signal.aborted
					? undefined
					: error instanceof Error
						? error.message
						: String(error),
			};
		} finally {
			activePulls.delete(key);
			// Model pickers list a cached copy of the runtime's models.
			clearPublicModelsCatalogCache();
			onProgress(final);
		}
	})();

	return pull.progress;
}

export function cancelLocalModelPull(
	runtime: LocalRuntime,
	model: string,
): void {
	activePulls.get(`${runtime}:${model}`)?.abort.abort();
}
