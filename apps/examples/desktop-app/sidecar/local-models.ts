import {
	cancelLocalModelPull,
	clearPublicModelsCatalogCache,
	getLocalModelsStatus,
	LOCAL_RUNTIME_BACKENDS,
	startLocalModelPull,
} from "@cline/core";
import {
	isLocalRuntime,
	LOCAL_MODEL_PULL_PROGRESS_EVENT,
	LOCAL_RUNTIMES,
	type LocalRuntime,
} from "@cline/shared";
import { broadcastEvent } from "./context";
import type { SidecarContext } from "./types";

export const LOCAL_MODELS_COMMANDS = new Set([
	"get_local_models_status",
	"pull_local_model",
	"cancel_local_model_pull",
	"load_local_model",
	"unload_local_model",
	"delete_local_model",
	"show_local_model",
	"start_local_runtime",
]);

function readRuntime(args: Record<string, unknown> | undefined): LocalRuntime {
	if (!isLocalRuntime(args?.runtime)) {
		throw new Error("runtime must be ollama or lmstudio");
	}
	return args.runtime;
}

function readModel(args: Record<string, unknown> | undefined): string {
	const model = typeof args?.model === "string" ? args.model.trim() : "";
	if (!model) {
		throw new Error("model is required");
	}
	return model;
}

export async function handleLocalModelsCommand(
	ctx: SidecarContext,
	command: string,
	args: Record<string, unknown> | undefined,
): Promise<unknown> {
	if (command === "get_local_models_status") {
		return await getLocalModelsStatus(
			isLocalRuntime(args?.runtime) ? args.runtime : undefined,
		);
	}
	const runtime = readRuntime(args);
	const backend = LOCAL_RUNTIME_BACKENDS[runtime];
	switch (command) {
		case "pull_local_model":
			// Downloads outlive the settings page that started them, so progress goes to every window.
			return startLocalModelPull(runtime, readModel(args), (progress) =>
				broadcastEvent(ctx, LOCAL_MODEL_PULL_PROGRESS_EVENT, progress),
			);
		case "cancel_local_model_pull":
			cancelLocalModelPull(runtime, readModel(args));
			return {};
		case "load_local_model":
			await backend.load(
				readModel(args),
				typeof args?.contextWindow === "number" ? args.contextWindow : 0,
			);
			return {};
		case "unload_local_model":
			await backend.unload(readModel(args));
			return {};
		case "delete_local_model":
			await backend.delete(readModel(args));
			clearPublicModelsCatalogCache();
			return {};
		case "show_local_model":
			return await backend.show(readModel(args));
		case "start_local_runtime":
			if (!backend.isLocal()) {
				throw new Error(
					`Cline can only start ${LOCAL_RUNTIMES[runtime].name} on this computer.`,
				);
			}
			return { started: await backend.start() };
		default:
			throw new Error(`Unsupported local models command: ${command}`);
	}
}
