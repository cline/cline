import {
	cancelLocalModelPull,
	clearPublicModelsCatalogCache,
	getLocalModelsStatus,
	LOCAL_RUNTIME_BACKENDS,
	type ProviderSettingsManager,
	startLocalModelPull,
} from "@cline/core";
import {
	buildLocalModelRows,
	describeLocalHardware,
	describeMemoryBudget,
	formatGb,
	getLocalContextWindowOptions,
	getLocalModelToUnload,
	LOCAL_RUNTIMES,
	type LocalModelPullProgress,
	type LocalModelRow,
	type LocalModelsStatus,
	type LocalRuntime,
} from "@cline/shared";
import type { KeyEvent } from "@opentui/core";
import { useKeyboard, useTerminalDimensions } from "@opentui/react";
import type { ChoiceContext } from "@opentui-ui/dialog";
import { useDialogKeyboard } from "@opentui-ui/dialog/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { ThemeProvider } from "../../hooks/theme-provider";
import {
	type TerminalColors,
	TerminalColorsContext,
	useTheme,
} from "../../hooks/use-theme";
import { getInputRuleColor } from "../../palette";
import {
	buildLocalModelSwitchSettings,
	describeRowState,
	describeRuntimeState,
	formatLocalModelCells,
	formatLocalModelHeader,
	getLocalModelLayout,
	getRuntimeAddress,
	getVisibleRowRange,
	type LocalModelLayout,
	nextLocalRuntime,
} from "./model";

const POLL_MS = 5000;
const RUNTIME_IDS = Object.keys(LOCAL_RUNTIMES) as LocalRuntime[];
/** Lines of the screen that aren't model rows. */
const CHROME_LINES = 18;
const PROGRESS_BAR_WIDTH = 12;

type Busy = "using" | "loading" | "unloading" | "deleting" | "starting";

type KeyHandler = (key: KeyEvent) => void;

export interface LocalModelsViewProps {
	providerSettingsManager: ProviderSettingsManager;
	runtime?: LocalRuntime;
	/**
	 * Switches the running session to the model that was just saved. Without
	 * it the view is the whole app, and tells the user to start Cline.
	 */
	onUse?: (selection: {
		providerId: LocalRuntime;
		modelId: string;
		thinking?: boolean;
	}) => void | Promise<void>;
	onExit: () => void;
}

function useColors() {
	const theme = useTheme();
	return {
		fg: theme.defaultForeground,
		accent: theme.accents.act,
		success: theme.accents.success,
		error: theme.accents.error,
		selection: theme.selection,
		textOnSelection: theme.textOnSelection,
		muted: "gray",
		faint: getInputRuleColor(theme.background),
	};
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function ModelRow(props: {
	row: LocalModelRow;
	layout: LocalModelLayout;
	selected: boolean;
	pull?: LocalModelPullProgress;
	busy?: Busy;
}) {
	const c = useColors();
	const { row, selected, pull, busy } = props;
	const tooLarge = row.fit === "too-large";
	const on = (color: string | undefined) =>
		selected ? c.textOnSelection : color;
	const primary = tooLarge ? c.faint : row.installed ? c.fg : c.muted;
	const secondary = tooLarge ? c.faint : c.muted;
	const fitColor = tooLarge
		? c.faint
		: row.fit === "great"
			? c.success
			: c.muted;
	const cells = formatLocalModelCells(row, props.layout);
	const percent = pull && pull.total > 0 ? pull.completed / pull.total : 0;
	const filled = Math.round(percent * PROGRESS_BAR_WIDTH);
	const state = busy ? `${busy}…` : describeRowState(row, pull);

	return (
		<box
			flexDirection="row"
			height={1}
			flexShrink={0}
			backgroundColor={selected ? c.selection : undefined}
			overflow="hidden"
		>
			<text>
				<span fg={on(c.muted)}>{selected ? " ❯ " : "   "}</span>
				<span fg={on(primary)}>{cells.model}</span>
				<span fg={on(secondary)}>{cells.details}</span>
				<span fg={on(fitColor)}>{cells.fit}</span>
				{row.loaded && !busy && !pull ? (
					<span fg={on(c.success)}>● </span>
				) : null}
				<span fg={on(pull || busy ? c.accent : primary)}>{state}</span>
				{pull && pull.total > 0 ? (
					<>
						<span fg={on(c.accent)}>{` ${"█".repeat(filled)}`}</span>
						<span fg={on(c.faint)}>
							{"░".repeat(PROGRESS_BAR_WIDTH - filled)}
						</span>
					</>
				) : null}
			</text>
		</box>
	);
}

/** The view with the theme it needs when it is the whole app. */
export function LocalModelsScreen(
	props: LocalModelsViewProps & {
		terminalColors: TerminalColors;
		themeId: string;
	},
) {
	const { terminalColors, themeId, ...viewProps } = props;
	return (
		<TerminalColorsContext value={terminalColors}>
			<ThemeProvider initialThemeId={themeId}>
				<LocalModelsView {...viewProps} />
			</ThemeProvider>
		</TerminalColorsContext>
	);
}

/** The view filling the terminal. */
export function LocalModelsView(props: LocalModelsViewProps) {
	const handlerRef = useRef<KeyHandler>(() => {});
	const registerKeyHandler = useCallback((handler: KeyHandler) => {
		handlerRef.current = handler;
	}, []);
	useKeyboard((key) => handlerRef.current(key));
	return (
		<LocalModelsContent {...props} registerKeyHandler={registerKeyHandler} />
	);
}

/** The view inside a dialog of the interactive TUI. */
export function LocalModelsDialogContent(
	props: ChoiceContext<void> & Omit<LocalModelsViewProps, "onExit">,
) {
	const { dialogId, dismiss, resolve: _resolve, ...viewProps } = props;
	const handlerRef = useRef<KeyHandler>(() => {});
	const registerKeyHandler = useCallback((handler: KeyHandler) => {
		handlerRef.current = handler;
	}, []);
	useDialogKeyboard((key) => handlerRef.current(key), dialogId);
	return (
		<LocalModelsContent
			{...viewProps}
			onExit={dismiss}
			registerKeyHandler={registerKeyHandler}
			inDialog
		/>
	);
}

function LocalModelsContent(
	props: LocalModelsViewProps & {
		registerKeyHandler: (handler: KeyHandler) => void;
		inDialog?: boolean;
	},
) {
	const { providerSettingsManager, onExit, onUse, inDialog } = props;
	const c = useColors();
	const { width, height } = useTerminalDimensions();
	const [runtime, setRuntime] = useState(props.runtime);
	const runtimeRef = useRef(runtime);
	const [status, setStatus] = useState<LocalModelsStatus>();
	const [selectedModel, setSelectedModel] = useState<string>();
	const [pulls, setPulls] = useState<Record<string, LocalModelPullProgress>>(
		{},
	);
	const [busy, setBusy] = useState<Record<string, Busy>>({});
	const [message, setMessage] = useState<{ text: string; error?: boolean }>();
	const [confirmingDelete, setConfirmingDelete] = useState<string>();
	const [inUse, setInUse] = useState(() => {
		const settings = providerSettingsManager.getLastUsedProviderSettings();
		return settings
			? { provider: settings.provider, model: settings.model }
			: undefined;
	});
	/** A model to switch Cline to once its download finishes. */
	const switchAfterPullRef = useRef<string | undefined>(undefined);
	/** Loading takes a while, so only the latest switch takes effect. */
	const switchAttemptRef = useRef(0);
	/** Bumped when a server setting is saved, so a read of the previous server is never shown. */
	const serverEpochRef = useRef(0);
	/** Set while the cursor is on a runtime instead of a model. */
	const [focusedRuntime, setFocusedRuntime] = useState<LocalRuntime>();
	/** A runtime's server setting while it is being typed. */
	const [editing, setEditing] = useState<{
		runtime: LocalRuntime;
		field: "baseUrl" | "apiKey";
		value: string;
	}>();
	/** Context lengths picked with the arrow keys, by model, until they are applied. */
	const [contextChoices, setContextChoices] = useState<Record<string, number>>(
		{},
	);

	const refresh = useCallback(async () => {
		const requested = runtimeRef.current;
		const serverEpoch = serverEpochRef.current;
		try {
			const next = await getLocalModelsStatus(requested);
			if (
				requested !== runtimeRef.current ||
				serverEpoch !== serverEpochRef.current
			) {
				return undefined;
			}
			if (!requested) {
				runtimeRef.current = next.runtime;
				setRuntime(next.runtime);
			}
			setStatus(next);
			return next;
		} catch (error) {
			setMessage({ text: errorMessage(error), error: true });
			return undefined;
		}
	}, []);

	useEffect(() => {
		void refresh();
		// Runtimes start, stop, and load or unload models on their own.
		const timer = setInterval(() => void refresh(), POLL_MS);
		return () => clearInterval(timer);
	}, [refresh]);

	const savedRows = status ? buildLocalModelRows(status, inUse) : [];
	const rows = savedRows.map((row) => ({
		...row,
		contextWindow: contextChoices[row.model] ?? row.contextWindow,
	}));
	const selectedIndex = Math.max(
		0,
		rows.findIndex((row) => row.model === selectedModel),
	);
	const selectedRow = rows[selectedIndex];
	const shownRuntime = runtime ?? status?.runtime ?? "ollama";
	const runtimeName = LOCAL_RUNTIMES[shownRuntime].name;
	const backend = LOCAL_RUNTIME_BACKENDS[shownRuntime];
	const canStart =
		!!status &&
		!status.reachable &&
		!!status.install?.installed &&
		status.install.localServer;
	const pullFor = (model: string) =>
		pulls[model]?.runtime === shownRuntime ? pulls[model] : undefined;

	const run = async (key: string, action: Busy, task: () => Promise<void>) => {
		setBusy((prev) => ({ ...prev, [key]: action }));
		setMessage(undefined);
		try {
			await task();
		} catch (error) {
			setMessage({ text: errorMessage(error), error: true });
		} finally {
			setBusy(({ [key]: _, ...rest }) => rest);
			void refresh();
		}
	};

	const switchToModel = (row: LocalModelRow) =>
		run(row.model, "using", async () => {
			const attempt = ++switchAttemptRef.current;
			// Freed first, so the two models never have to fit in memory together.
			const previous = getLocalModelToUnload(inUse, {
				runtime: shownRuntime,
				model: row.model,
			});
			if (previous) {
				await LOCAL_RUNTIME_BACKENDS[previous.runtime]
					.unload(previous.model)
					.catch(() => {});
				if (attempt !== switchAttemptRef.current) {
					return;
				}
			}
			// Loading first means a model that can't run here is never switched to.
			await backend.load(row.model, row.contextWindow);
			if (attempt !== switchAttemptRef.current) {
				return;
			}
			const existing =
				providerSettingsManager.getProviderSettings(shownRuntime);
			providerSettingsManager.saveProviderSettings(
				buildLocalModelSwitchSettings(existing, shownRuntime, row),
				{ setLastUsed: true },
			);
			setInUse({ provider: shownRuntime, model: row.model });
			await onUse?.({
				providerId: shownRuntime,
				modelId: row.model,
				thinking: row.thinking,
			});
			// Worded to fit one line at 80 columns with a short model name.
			setMessage({
				text: onUse
					? `Cline now uses ${row.model}. It stays in memory until you unload it (L).`
					: `Cline now uses ${row.model} (stays in memory, L unloads). Esc, then run cline.`,
			});
		});

	const download = (row: LocalModelRow) => {
		if (status?.disk && row.downloadBytes > status.disk.freeBytes) {
			setMessage({
				text: `Not enough disk space for ${row.model} (${formatGb(status.disk.freeBytes)} free).`,
				error: true,
			});
			return;
		}
		setMessage(undefined);
		const started = startLocalModelPull(shownRuntime, row.model, (progress) => {
			if (!progress.done) {
				setPulls((prev) => ({ ...prev, [progress.model]: progress }));
				return;
			}
			setPulls(({ [progress.model]: _, ...rest }) => rest);
			const switchNext = switchAfterPullRef.current === progress.model;
			if (switchNext) {
				switchAfterPullRef.current = undefined;
			}
			if (progress.status === "error") {
				if (progress.error) {
					setMessage({ text: progress.error, error: true });
				}
				return;
			}
			void refresh().then((next) => {
				const downloaded = next
					? buildLocalModelRows(next).find(
							(entry) => entry.model === progress.model,
						)
					: undefined;
				if (switchNext && downloaded?.installed) {
					void switchToModel(downloaded);
				}
			});
		});
		setPulls((prev) => ({ ...prev, [row.model]: started }));
	};

	const deleteModel = (row: LocalModelRow) =>
		run(row.model, "deleting", async () => {
			if (row.loaded) {
				await backend.unload(row.model);
			}
			await backend.delete(row.model);
			// Model pickers list a cached copy of the runtime's models.
			clearPublicModelsCatalogCache();
		});

	// The server address and key are the runtime provider's own settings.
	const saveServerSetting = () => {
		if (!editing) {
			return;
		}
		const { runtime: target, field } = editing;
		const settings: Record<string, unknown> = {
			provider: target,
			...providerSettingsManager.getProviderSettings(target),
		};
		const value = editing.value.trim();
		if (value) {
			settings[field] = value;
		} else {
			delete settings[field];
		}
		try {
			providerSettingsManager.saveProviderSettings(settings, {
				setLastUsed: false,
			});
		} catch {
			setMessage({ text: `${value} isn't a valid URL.`, error: true });
			return;
		}
		setEditing(undefined);
		serverEpochRef.current++;
		setMessage({
			text: `Saved ${LOCAL_RUNTIMES[target].name}'s ${field === "baseUrl" ? "server URL" : "API key"}.`,
		});
		if (target === shownRuntime) {
			// What is on screen, and any switch still running, belong to the server being replaced.
			switchAfterPullRef.current = undefined;
			switchAttemptRef.current++;
			setStatus(undefined);
			void refresh();
		}
	};

	const handleKey: KeyHandler = (key) => {
		if (editing) {
			// The input has the keyboard; Enter saves through its onSubmit.
			if (key.name === "escape") {
				setEditing(undefined);
			}
			return;
		}
		if (key.name === "escape" || (key.ctrl && key.name === "c")) {
			for (const pull of Object.values(pulls)) {
				cancelLocalModelPull(pull.runtime, pull.model);
			}
			// A download or load still running must not switch models after leaving.
			switchAfterPullRef.current = undefined;
			switchAttemptRef.current++;
			onExit();
			return;
		}
		// Ctrl+D quits the main TUI, and must not double as the delete key here.
		if (key.ctrl || key.meta || key.option) {
			return;
		}
		const confirming = confirmingDelete;
		setConfirmingDelete(undefined);
		const showRuntime = (next: LocalRuntime) => {
			runtimeRef.current = next;
			setRuntime(next);
			setStatus(undefined);
			setSelectedModel(undefined);
			setMessage(undefined);
			void refresh();
		};
		// The runtimes sit above the first model, so the cursor moves through both.
		const focusedRuntimeIndex = focusedRuntime
			? RUNTIME_IDS.indexOf(focusedRuntime)
			: -1;
		if (key.name === "up" || key.name === "k") {
			if (focusedRuntime) {
				setFocusedRuntime(RUNTIME_IDS[Math.max(0, focusedRuntimeIndex - 1)]);
			} else if (selectedIndex === 0) {
				setFocusedRuntime(RUNTIME_IDS[RUNTIME_IDS.length - 1]);
			} else {
				setSelectedModel(rows[selectedIndex - 1]?.model);
			}
			return;
		}
		if (key.name === "down" || key.name === "j") {
			if (focusedRuntime) {
				setFocusedRuntime(RUNTIME_IDS[focusedRuntimeIndex + 1]);
			} else {
				setSelectedModel(
					rows[Math.min(rows.length - 1, selectedIndex + 1)]?.model,
				);
			}
			return;
		}
		if (key.name === "r") {
			showRuntime(nextLocalRuntime(shownRuntime));
			return;
		}
		if (key.name === "s" && canStart && !busy[shownRuntime]) {
			void run(shownRuntime, "starting", async () => {
				if (!(await backend.start())) {
					throw new Error(
						`${runtimeName} didn't respond in time. Try opening it yourself.`,
					);
				}
			});
			return;
		}
		if (focusedRuntime) {
			if (
				(key.name === "return" || key.name === "enter") &&
				focusedRuntime !== shownRuntime
			) {
				showRuntime(focusedRuntime);
			} else if (key.name === "u" || key.name === "a") {
				// An action still running would finish against the new address.
				if (Object.keys(busy).length > 0) {
					setMessage({
						text: "Wait for the current action to finish before changing the server.",
						error: true,
					});
					return;
				}
				setMessage(undefined);
				setEditing({
					runtime: focusedRuntime,
					field: key.name === "u" ? "baseUrl" : "apiKey",
					value:
						key.name === "u"
							? LOCAL_RUNTIME_BACKENDS[focusedRuntime].readSettings().baseUrl
							: "",
				});
			}
			return;
		}
		if (!selectedRow || !status?.reachable || busy[selectedRow.model]) {
			return;
		}
		if (
			(key.name === "left" || key.name === "right") &&
			selectedRow.installed
		) {
			const options = getLocalContextWindowOptions(
				selectedRow.maxContextWindow,
			);
			const current = options.findIndex(
				(option) => option >= selectedRow.contextWindow,
			);
			const next =
				options[
					Math.max(
						0,
						Math.min(
							options.length - 1,
							(current < 0 ? options.length - 1 : current) +
								(key.name === "left" ? -1 : 1),
						),
					)
				];
			setContextChoices((prev) => ({ ...prev, [selectedRow.model]: next }));
			return;
		}
		const pulling = !!pullFor(selectedRow.model);
		if (key.name === "return" || key.name === "enter") {
			if (selectedRow.installed) {
				void switchToModel(selectedRow);
			} else {
				switchAfterPullRef.current = selectedRow.model;
				if (!pulling) {
					download(selectedRow);
				}
			}
			return;
		}
		if (key.name === "p" && !selectedRow.installed && !pulling) {
			download(selectedRow);
			return;
		}
		if (
			key.name === "c" &&
			pulling &&
			LOCAL_RUNTIMES[shownRuntime].canCancelDownloads
		) {
			switchAfterPullRef.current = undefined;
			cancelLocalModelPull(shownRuntime, selectedRow.model);
			return;
		}
		if (key.name === "l" && selectedRow.installed) {
			void run(
				selectedRow.model,
				selectedRow.loaded ? "unloading" : "loading",
				() =>
					selectedRow.loaded
						? backend.unload(selectedRow.model)
						: backend.load(selectedRow.model, selectedRow.contextWindow),
			);
			return;
		}
		if (key.name === "d" && selectedRow.installed) {
			if (!selectedRow.deletable) {
				setMessage({
					text: `Cline can't delete this model. Remove it in ${runtimeName}.`,
					error: true,
				});
			} else if (confirming === selectedRow.model) {
				void deleteModel(selectedRow);
			} else {
				setConfirmingDelete(selectedRow.model);
			}
		}
	};
	const { registerKeyHandler } = props;
	useEffect(() => registerKeyHandler(handleKey));

	// A dialog adds its own border and padding around the view.
	const layout = getLocalModelLayout(rows, width - (inDialog ? 13 : 7));
	const range = getVisibleRowRange(
		rows.length,
		selectedIndex,
		Math.max(3, height - CHROME_LINES - (inDialog ? 4 : 0)),
	);
	const visibleRows = rows.slice(range.start, range.end);
	const hidden = rows.length - visibleRows.length;

	const selectedPull = selectedRow ? pullFor(selectedRow.model) : undefined;
	const footer = editing
		? "Enter save, Esc cancel"
		: [
				...(focusedRuntime
					? [
							focusedRuntime === shownRuntime
								? ""
								: `Enter show ${LOCAL_RUNTIMES[focusedRuntime].name}`,
							"U server URL",
							"A API key",
						]
					: !selectedRow || !status?.reachable
						? []
						: selectedPull
							? [
									LOCAL_RUNTIMES[shownRuntime].canCancelDownloads
										? "C cancel download"
										: "",
								]
							: selectedRow.installed
								? [
										"Enter use with Cline",
										"←/→ context",
										selectedRow.loaded ? "L unload" : "L load",
										"D delete",
									]
								: ["Enter download and use", "P download only"]),
				canStart ? `S start ${runtimeName}` : "",
				"R runtime",
				onUse ? "Esc back" : "Esc exit",
			]
				.filter(Boolean)
				.join(", ");

	return (
		<box
			flexDirection="column"
			width="100%"
			height={inDialog ? undefined : "100%"}
			paddingX={inDialog ? 1 : 2}
			paddingY={inDialog ? 0 : 1}
		>
			<box flexDirection="row" justifyContent="space-between" flexShrink={0}>
				<text fg={c.accent}>
					<strong>Local models</strong>
				</text>
				{onUse ? null : <text fg={c.muted}>cline local</text>}
			</box>
			{status ? (
				<box flexDirection="column" flexShrink={0}>
					<text fg={c.fg}>{describeLocalHardware(status.hardware)}</text>
					<text fg={c.muted}>{describeMemoryBudget(status.hardware)}</text>
				</box>
			) : (
				<text fg={c.muted} flexShrink={0}>
					Checking this machine…
				</text>
			)}

			<box flexDirection="column" marginTop={1} flexShrink={0}>
				<text fg={c.fg}>
					<strong>Runtimes</strong>
				</text>
				{RUNTIME_IDS.map((id) => {
					const state = status?.runtimes[id];
					const isShown = id === shownRuntime;
					const focused = id === focusedRuntime;
					const on = (color: string | undefined) =>
						focused ? c.textOnSelection : color;
					return (
						<box
							key={id}
							height={1}
							flexShrink={0}
							backgroundColor={focused ? c.selection : undefined}
						>
							<text>
								<span fg={on(c.accent)}>
									{(focusedRuntime ? focused : isShown) ? " ❯ " : "   "}
								</span>
								<span fg={on(state?.reachable ? c.success : c.muted)}>
									{state?.reachable ? "● " : "○ "}
								</span>
								<span fg={on(isShown ? c.accent : c.fg)}>
									{LOCAL_RUNTIMES[id].name.padEnd(13)}
								</span>
								<span fg={on(state?.reachable ? c.fg : c.muted)}>
									{(state ? describeRuntimeState(state) : "").padEnd(26)}
								</span>
								{isShown && status ? (
									<span fg={on(c.muted)}>{getRuntimeAddress(status)}</span>
								) : null}
							</text>
						</box>
					);
				})}
			</box>

			{editing ? (
				<box flexDirection="row" marginTop={1} flexShrink={0}>
					<text fg={c.fg}>
						{`${LOCAL_RUNTIMES[editing.runtime].name} ${editing.field === "baseUrl" ? "server URL" : "API key"}: `}
					</text>
					<input
						value={editing.value}
						onInput={(value: string) => setEditing({ ...editing, value })}
						onSubmit={saveServerSetting}
						placeholder={
							editing.field === "baseUrl"
								? `${LOCAL_RUNTIMES[editing.runtime].defaultBaseUrl} (leave empty for the default)`
								: "leave empty to remove the saved key"
						}
						textColor={c.fg}
						focusedTextColor={c.fg}
						cursorColor={c.fg}
						flexGrow={1}
						focused
					/>
				</box>
			) : null}

			{status && !status.reachable ? (
				<text marginTop={1} flexShrink={0} fg={c.fg}>
					{busy[shownRuntime]
						? `Starting ${runtimeName}…`
						: canStart
							? `${runtimeName} isn't running. Press S to start it.`
							: status.install?.installed
								? `${runtimeName} isn't responding at ${getRuntimeAddress(status)}.`
								: `${runtimeName} isn't installed. Get it from ${LOCAL_RUNTIMES[shownRuntime].downloadUrl}, or press R to switch runtime.`}
				</text>
			) : null}

			<box flexDirection="column" marginTop={1} flexShrink={0}>
				<text fg={c.muted}>{`   ${formatLocalModelHeader(layout)}State`}</text>
				{visibleRows.map((row, index) => (
					<box flexDirection="column" flexShrink={0} key={row.model}>
						{index === 0 || visibleRows[index - 1].section !== row.section ? (
							<text fg={c.fg} marginTop={index === 0 ? 0 : 1}>
								<strong>
									{row.section === "downloaded"
										? "Downloaded"
										: "Recommended for this machine"}
								</strong>
								{row.section === "downloaded" && status?.disk ? (
									<span fg={c.muted}>
										{`  ${formatGb(status.disk.freeBytes)} free`}
									</span>
								) : null}
							</text>
						) : null}
						<ModelRow
							row={row}
							layout={layout}
							selected={
								!focusedRuntime && range.start + index === selectedIndex
							}
							pull={pullFor(row.model)}
							busy={busy[row.model]}
						/>
					</box>
				))}
				{hidden > 0 ? (
					<text fg={c.muted}>{`   ${hidden} more, ↑/↓ to scroll`}</text>
				) : null}
			</box>

			{inDialog ? <text> </text> : <box flexGrow={1} />}

			{confirmingDelete ? (
				<text fg={c.error} flexShrink={0}>
					{`Press D again to delete ${confirmingDelete} from this machine.`}
				</text>
			) : message ? (
				<text fg={message.error ? c.error : c.success} flexShrink={0}>
					{message.text}
				</text>
			) : null}
			<text fg={c.muted} flexShrink={0}>
				{footer}
			</text>
		</box>
	);
}
