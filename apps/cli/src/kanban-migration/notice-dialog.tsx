// @jsxImportSource @opentui/react
import type { ChoiceContext } from "@opentui-ui/dialog";
import { useDialogKeyboard } from "@opentui-ui/dialog/react";
import { useCallback, useState } from "react";
import { useDialogPalette } from "../tui/hooks/use-theme";
import {
	type DialogDismissKey,
	isAnyKeyDismiss,
} from "../tui/utils/dialog-keys";
import open from "../utils/open";
import type { CliMigrationNotice } from "./notice";

/**
 * Enter opens the notice's page; any other (unmodified) key dismisses the
 * dialog; modifier-held keys are ignored.
 *
 * The dialog used to be dismissible only with Esc, but Esc is the least
 * reliable key across terminals (it arrives as a bare `\x1b` that needs
 * timeout disambiguation, and Windows console input layers are known to
 * swallow it), which left users stuck behind the promo with no way out.
 * Modifier-held keys are ignored so that holding Cmd/Ctrl to click the
 * link never dismisses the dialog mid-click.
 */
export function resolveMigrationNoticeKeyAction(
	key: DialogDismissKey,
): "open" | "dismiss" | "ignore" {
	if (!isAnyKeyDismiss(key)) return "ignore";
	return key.name === "return" || key.name === "enter" ? "open" : "dismiss";
}

const PROVIDER_BUTTONS = ["Choose another provider", "Got it"] as const;
const SWITCH_KEYS = ["left", "right", "up", "down", "tab"];

/**
 * Provider stage notices resolve true for "Choose another provider" (Enter on
 * the first button) and false for "Got it" or any other closing key.
 */
export function resolveProviderNoticeKeyAction(
	key: DialogDismissKey,
	selected: number,
): "switch" | "configure" | "dismiss" | "ignore" {
	if (SWITCH_KEYS.includes(key.name)) return "switch";
	const action = resolveMigrationNoticeKeyAction(key);
	if (action === "ignore") return "ignore";
	return action === "open" && selected === 0 ? "configure" : "dismiss";
}

export function MigrationNoticeContent(
	props: ChoiceContext<boolean> & {
		notice: CliMigrationNotice;
	},
) {
	const { dialogId, notice, resolve } = props;
	const palette = useDialogPalette();
	const [status, setStatus] = useState<string | undefined>();
	const stage = notice.providerStage;
	const [selected, setSelected] = useState(0);
	// Amber for the warning, neutral once removed (no blue accent).
	const stageColor = stage === "warning" ? palette.plan : palette.muted;

	const openNoticePage = useCallback(() => {
		if (!notice.url) return;
		setStatus("Opening in your browser...");
		void open(notice.url, { wait: false })
			.then(() => {
				setStatus("Opened in your browser.");
			})
			.catch(() => {
				setStatus(
					"Could not open the browser automatically. Use the URL below.",
				);
			});
	}, [notice.url]);

	useDialogKeyboard((key) => {
		if (stage) {
			const action = resolveProviderNoticeKeyAction(key, selected);
			if (action === "switch") setSelected((s) => 1 - s);
			else if (action !== "ignore") resolve(action === "configure");
			return;
		}
		const action = resolveMigrationNoticeKeyAction(key);
		if (action === "ignore") return;
		if (action === "open" && notice.url) {
			openNoticePage();
			return;
		}
		resolve(false);
	}, dialogId);

	if (stage) {
		const links = [
			[notice.openLabel, notice.url],
			["Refunds and billing", notice.refundsUrl],
		] as const;
		return (
			<box
				flexDirection="column"
				paddingX={1}
				gap={1}
				border
				borderStyle="rounded"
				borderColor={stageColor}
			>
				<text fg={stage === "warning" ? stageColor : undefined}>
					<strong>
						{stage === "warning" ? "! " : ""}
						{notice.title}
					</strong>
				</text>
				<text selectable>{notice.body}</text>
				<box flexDirection="column">
					{links.map(
						([label, url]) =>
							url && (
								<text key={label} selectable>
									<span fg={palette.muted}>{label}: </span>
									<a href={url}>{url}</a>
								</text>
							),
					)}
				</box>
				<box flexDirection="row" gap={1}>
					{PROVIDER_BUTTONS.map((label, i) => (
						<box
							key={label}
							paddingX={1}
							backgroundColor={i === selected ? stageColor : undefined}
						>
							<text fg={i === selected ? "#000000" : undefined}>{label}</text>
						</box>
					))}
				</box>
				<text fg={palette.muted}>
					←/→ to choose, Enter to select, any other key to close
				</text>
			</box>
		);
	}

	return (
		<box flexDirection="column" paddingX={1} gap={1}>
			<text fg={palette.act}>{notice.title}</text>
			<box flexDirection="column">
				{notice.body.split("\n").map((line) => (
					<text key={line} selectable>
						{line}
					</text>
				))}
			</box>
			{notice.url && (
				<>
					<box flexDirection="row">
						<text fg={palette.act} selectable>
							<a href={notice.url}>{notice.url}</a>
						</text>
					</box>
					<box flexDirection="row">
						<box paddingX={1} backgroundColor={palette.act}>
							<text fg={palette.textOnSelection}>{notice.openLabel}</text>
						</box>
					</box>
				</>
			)}
			{status && <text fg={palette.muted}>{status}</text>}
			<text fg={palette.muted}>
				{notice.url
					? "Press Enter to open, any other key to close"
					: "Press any key to close"}
			</text>
		</box>
	);
}
