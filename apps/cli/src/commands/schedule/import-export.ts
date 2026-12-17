import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";
import type { Command } from "commander";
import { assertClineProviderAvailable } from "../../utils/cline-provider-stage";
import { ensureSchedulerHub } from "./client";
import {
	addSharedOptions,
	emitJsonOrText,
	formatResolvedAddressLabel,
	isJsonPath,
	parseJsonObjectFlag,
	parseList,
	parseMode,
	resolveAddress,
	toPositiveInt,
} from "./common";
import {
	addDeliveryOptions,
	hasDeliveryFlags,
	scheduleMetadata,
} from "./delivery-input";
import { resolveScheduleModelSelection } from "./model-selection";
import type { CommandIo, ScheduleActionWrapper } from "./types";

function stringValue(value: unknown): string | undefined {
	return typeof value === "string" ? value : undefined;
}

function resolveImportedModelSelection(parsed: Record<string, unknown>): {
	provider: string;
	model: string;
} {
	const modelSelection =
		parsed.modelSelection &&
		typeof parsed.modelSelection === "object" &&
		!Array.isArray(parsed.modelSelection)
			? (parsed.modelSelection as Record<string, unknown>)
			: undefined;
	return resolveScheduleModelSelection({
		provider:
			stringValue(modelSelection?.providerId) ??
			stringValue(parsed.providerId) ??
			stringValue(parsed.provider),
		model:
			stringValue(modelSelection?.modelId) ??
			stringValue(parsed.modelId) ??
			stringValue(parsed.model),
	});
}

export function registerScheduleExportCommand(
	schedule: Command,
	io: CommandIo,
	fail: () => void,
	action: ScheduleActionWrapper,
): void {
	const exportCmd = schedule
		.command("export")
		.description("Export a schedule")
		.argument("<schedule-id>", "Schedule ID")
		.option("--to <path>", "Output file path");
	addSharedOptions(exportCmd);
	exportCmd.action(
		action(async (scheduleId: string) => {
			const opts = exportCmd.opts();
			const address = resolveAddress(opts.address);
			const ensured = await ensureSchedulerHub(address, process.cwd(), io);
			if (!ensured.ok) {
				io.writeErr(
					`failed to ensure hub server${formatResolvedAddressLabel(address)}`,
				);
				fail();
				return;
			}
			const client = ensured.client;
			try {
				const result = await client.getSchedule(scheduleId);
				if (!result) {
					io.writeErr(`schedule not found: ${scheduleId}`);
					fail();
					return;
				}
				const toPath =
					typeof opts.to === "string" && opts.to.length > 0
						? opts.to
						: undefined;
				if (toPath) {
					try {
						const resolvedPath = isAbsolute(toPath)
							? toPath
							: resolve(process.cwd(), toPath);
						await mkdir(dirname(resolvedPath), { recursive: true });
						const useJson = !!opts.json || isJsonPath(resolvedPath);
						let serialized: string;
						if (useJson) {
							serialized = JSON.stringify(result, null, 2);
						} else {
							const yaml = await import("yaml");
							serialized = yaml.stringify(result);
						}
						await writeFile(resolvedPath, serialized, "utf8");
						io.writeln(`Exported schedule ${scheduleId} to ${resolvedPath}`);
					} catch (error) {
						io.writeErr(error instanceof Error ? error.message : String(error));
						fail();
					}
					return;
				}
				if (opts.json) {
					io.writeln(JSON.stringify(result, null, 2));
					return;
				}
				const yaml = await import("yaml");
				io.writeln(yaml.stringify(result));
			} finally {
				client.close();
			}
		}),
	);
}

export function registerScheduleImportCommand(
	schedule: Command,
	io: CommandIo,
	fail: () => void,
	action: ScheduleActionWrapper,
): void {
	const importCmd = schedule
		.command("import")
		.description("Import a schedule from file")
		.argument("<path>", "Source file path");
	addSharedOptions(importCmd);
	importCmd.action(
		action(async (sourcePath: string) => {
			const opts = importCmd.opts();
			const address = resolveAddress(opts.address);
			const ensured = await ensureSchedulerHub(address, process.cwd(), io);
			if (!ensured.ok) {
				io.writeErr(
					`failed to ensure hub server${formatResolvedAddressLabel(address)}`,
				);
				fail();
				return;
			}
			const client = ensured.client;
			try {
				const sourceRaw = await readFile(sourcePath, "utf8");
				let parsed: Record<string, unknown>;
				if (isJsonPath(sourcePath)) {
					parsed = JSON.parse(sourceRaw) as Record<string, unknown>;
				} else {
					const yaml = await import("yaml");
					parsed = yaml.parse(sourceRaw) as Record<string, unknown>;
				}
				const workspaceRoot = String(
					parsed.workspaceRoot ?? parsed.workspace_root ?? "",
				).trim();
				if (!workspaceRoot) {
					io.writeErr(
						"schedule import requires workspaceRoot/workspace_root in the source file",
					);
					fail();
					return;
				}
				const { provider, model } = resolveImportedModelSelection(parsed);
				const metadata =
					parsed.metadata &&
					typeof parsed.metadata === "object" &&
					!Array.isArray(parsed.metadata)
						? scheduleMetadata({
								metadata: {
									object: parsed.metadata as Record<string, unknown>,
									label: sourcePath,
									objectPath: "metadata.",
								},
							})
						: undefined;
				const created = await client.createSchedule({
					name: String(parsed.name ?? "").trim(),
					cronPattern: String(parsed.cronPattern ?? parsed.cron ?? "").trim(),
					prompt: String(parsed.prompt ?? "").trim(),
					provider,
					model,
					mode:
						parseMode(
							typeof parsed.mode === "string" ? parsed.mode : undefined,
						) ?? "yolo",
					workspaceRoot,
					cwd: String(parsed.cwd ?? "").trim() || undefined,
					systemPrompt:
						String(parsed.systemPrompt ?? parsed.system_prompt ?? "").trim() ||
						undefined,
					timeoutSeconds:
						typeof parsed.timeoutSeconds === "number"
							? parsed.timeoutSeconds
							: typeof parsed.timeout_seconds === "number"
								? parsed.timeout_seconds
								: undefined,
					maxParallel:
						typeof parsed.maxParallel === "number"
							? parsed.maxParallel
							: typeof parsed.max_parallel === "number"
								? parsed.max_parallel
								: 1,
					enabled: parsed.enabled !== false,
					createdBy:
						String(parsed.createdBy ?? parsed.created_by ?? "").trim() ||
						undefined,
					tags: Array.isArray(parsed.tags)
						? parsed.tags
								.map((item) => (typeof item === "string" ? item.trim() : ""))
								.filter((item) => item.length > 0)
						: undefined,
					metadata,
				});
				if (!created) {
					io.writeErr("failed to import schedule");
					fail();
					return;
				}
				emitJsonOrText(!!opts.json, io, created);
			} finally {
				client.close();
			}
		}),
	);
}

export function registerScheduleUpdateCommand(
	schedule: Command,
	io: CommandIo,
	fail: () => void,
	action: ScheduleActionWrapper,
): void {
	const updateCmd = schedule
		.command("update")
		.description("Update a schedule")
		.argument("<schedule-id>", "Schedule ID")
		.option("--clear-timeout", "Clear timeout")
		.option("--cron <pattern>", "New cron pattern")
		.option("--cwd <path>", "New working directory")
		.option("--disabled", "Disable the schedule")
		.option("--enabled", "Enable the schedule")
		.option("--max-parallel <n>", "New max parallel executions")
		.option("--metadata-json <json>", "New metadata as JSON object")
		.option("--mode <act|plan|yolo>", "New execution mode")
		.option("--model <model>", "New model")
		.option("--name <name>", "New name")
		.option("--pause", "Pause the schedule")
		.option("--prompt <text>", "New prompt")
		.option("--provider <id>", "New provider ID")
		.option("--resume", "Resume the schedule")
		.option("--system-prompt <text>", "New system prompt")
		.option("--tags <list>", "New comma-separated tags")
		.option("--timeout <n>", "New timeout in seconds")
		.option("--workspace <path>", "New workspace root");
	addDeliveryOptions(updateCmd);
	addSharedOptions(updateCmd);
	updateCmd.action(
		action(async (scheduleId: string) => {
			const opts = updateCmd.opts();
			const address = resolveAddress(opts.address);
			const ensured = await ensureSchedulerHub(address, process.cwd(), io);
			if (!ensured.ok) {
				io.writeErr(
					`failed to ensure hub server${formatResolvedAddressLabel(address)}`,
				);
				fail();
				return;
			}
			const client = ensured.client;
			try {
				if (opts.pause) {
					const result = await client.pauseSchedule(scheduleId);
					emitJsonOrText(!!opts.json, io, result ?? { updated: false });
					if (!result) fail();
					return;
				}
				if (opts.resume) {
					const result = await client.resumeSchedule(scheduleId);
					emitJsonOrText(!!opts.json, io, result ?? { updated: false });
					if (!result) fail();
					return;
				}
				let metadata: Record<string, unknown> | undefined;
				const metadataJson = parseJsonObjectFlag(opts.metadataJson);
				if (metadataJson || hasDeliveryFlags(opts)) {
					const current = (await client.getSchedule(scheduleId)) as
						| { metadata?: Record<string, unknown> }
						| undefined;
					if (!current) {
						io.writeErr(`schedule not found: ${scheduleId}`);
						fail();
						return;
					}
					metadata = scheduleMetadata({
						stored: current.metadata ?? {},
						metadata: metadataJson && {
							object: metadataJson,
							label: "--metadata-json",
						},
						flags: opts,
					});
				}
				assertClineProviderAvailable(opts.provider);
				const updated = await client.updateSchedule(scheduleId, {
					name: opts.name,
					cronPattern: opts.cron,
					prompt: opts.prompt,
					provider: opts.provider,
					model: opts.model,
					mode: parseMode(opts.mode),
					workspaceRoot: opts.workspace,
					cwd: opts.cwd,
					systemPrompt: opts.systemPrompt,
					timeoutSeconds: opts.timeout
						? toPositiveInt(opts.timeout, 1, "--timeout")
						: opts.clearTimeout
							? null
							: undefined,
					maxParallel: opts.maxParallel
						? toPositiveInt(opts.maxParallel, 1, "--max-parallel")
						: undefined,
					enabled: opts.enabled ? true : opts.disabled ? false : undefined,
					tags: opts.tags ? parseList(opts.tags) : undefined,
					metadata,
				});
				if (!updated) {
					io.writeErr(`schedule not found: ${scheduleId}`);
					fail();
					return;
				}
				emitJsonOrText(!!opts.json, io, updated);
			} finally {
				client.close();
			}
		}),
	);
}
