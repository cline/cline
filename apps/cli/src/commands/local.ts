import {
	getLocalModelsStatus,
	type ProviderSettingsManager,
} from "@cline/core";
import {
	buildLocalModelRows,
	describeLocalHardware,
	describeMemoryBudget,
	formatGb,
	isLocalRuntime,
	LOCAL_RUNTIMES,
	type LocalModelRow,
	type LocalModelsStatus,
	type LocalRuntime,
} from "@cline/shared";
import React from "react";
import { disableOpenTuiGraphicsProbe } from "../tui/opentui-env";
import {
	describeRowState,
	describeRuntimeState,
	formatLocalModelCells,
	formatLocalModelHeader,
	getLocalModelLayout,
	getRuntimeAddress,
} from "../tui/views/local-models/model";
import type { CliOutputMode } from "../utils/types";

type LocalCommandInput = {
	providerSettingsManager: ProviderSettingsManager;
	runtime?: string;
	outputMode: CliOutputMode;
	interactive: boolean;
	io: {
		writeln: (text?: string) => void;
		writeErr: (text: string) => void;
	};
};

export function formatLocalModelsText(
	status: LocalModelsStatus,
	rows: LocalModelRow[],
): string {
	const layout = getLocalModelLayout(rows, 120);
	const lines = [
		"Local models",
		describeLocalHardware(status.hardware),
		describeMemoryBudget(status.hardware),
		"",
		"Runtimes",
		...(Object.keys(LOCAL_RUNTIMES) as LocalRuntime[]).map((runtime) =>
			[
				runtime === status.runtime ? ">" : " ",
				LOCAL_RUNTIMES[runtime].name.padEnd(13),
				describeRuntimeState(status.runtimes[runtime]).padEnd(26),
				runtime === status.runtime ? getRuntimeAddress(status) : "",
			]
				.join(" ")
				.trimEnd(),
		),
		"",
		`  ${formatLocalModelHeader(layout)}State`,
	];
	let section: LocalModelRow["section"] | undefined;
	for (const row of rows) {
		if (row.section !== section) {
			section = row.section;
			lines.push(
				section === "downloaded"
					? `Downloaded${status.disk ? `  ${formatGb(status.disk.freeBytes)} free` : ""}`
					: "Recommended for this machine",
			);
		}
		const cells = formatLocalModelCells(row, layout);
		lines.push(
			`  ${cells.model}${cells.details}${cells.fit}${describeRowState(row)}`.trimEnd(),
		);
	}
	lines.push(
		"",
		"Run `cline local` in a terminal to download, load, and switch models.",
	);
	return lines.join("\n");
}

async function runLocalModelsTui(
	providerSettingsManager: ProviderSettingsManager,
	runtime: LocalRuntime | undefined,
): Promise<number> {
	disableOpenTuiGraphicsProbe();
	const { createCliRenderer } = await import("@opentui/core");
	const { createRoot } = await import("@opentui/react");
	const { getInitialThemeId } = await import("../tui/hooks/theme-provider");
	const { resolveTheme } = await import("../tui/themes");
	const { LocalModelsScreen } = await import("../tui/views/local-models/view");

	const renderer = await createCliRenderer({
		exitOnCtrlC: false,
		autoFocus: false,
	});
	const palette = await renderer.getPalette({ timeout: 150 }).catch(() => null);
	const terminalColors = {
		background: palette?.defaultBackground ?? null,
		foreground: palette?.defaultForeground ?? null,
	};
	const themeId = getInitialThemeId();
	const theme = resolveTheme(themeId, terminalColors);
	if (theme.appBackground) {
		renderer.setBackgroundColor(theme.appBackground);
	}

	return await new Promise<number>((resolve) => {
		const root = createRoot(renderer);
		renderer.on("destroy", () => resolve(0));
		root.render(
			React.createElement(LocalModelsScreen, {
				terminalColors,
				themeId,
				providerSettingsManager,
				runtime,
				onExit: () => {
					root.unmount();
					renderer.destroy();
				},
			}),
		);
	});
}

export async function runLocalCommand(
	input: LocalCommandInput,
): Promise<number> {
	if (input.runtime !== undefined && !isLocalRuntime(input.runtime)) {
		input.io.writeErr("--runtime must be ollama or lmstudio");
		return 1;
	}
	const lastUsed = input.providerSettingsManager.getLastUsedProviderSettings();
	// Without a choice, show the runtime Cline already runs on.
	const runtime =
		input.runtime ??
		(isLocalRuntime(lastUsed?.provider) ? lastUsed.provider : undefined);

	if (input.outputMode === "text" && input.interactive) {
		return await runLocalModelsTui(input.providerSettingsManager, runtime);
	}

	const status = await getLocalModelsStatus(runtime);
	const rows = buildLocalModelRows(status, lastUsed);
	input.io.writeln(
		input.outputMode === "json"
			? JSON.stringify({ ...status, models: rows }, null, 2)
			: formatLocalModelsText(status, rows),
	);
	return 0;
}
