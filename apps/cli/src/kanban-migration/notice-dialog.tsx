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

/**
 * Provider stage notices resolve true for "Choose another provider" (Enter)
 * and false for any other closing key.
 */
export function resolveProviderNoticeKeyAction(
	key: DialogDismissKey,
): "configure" | "dismiss" | "ignore" {
	const action = resolveMigrationNoticeKeyAction(key);
	return action === "open" ? "configure" : action;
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
			const action = resolveProviderNoticeKeyAction(key);
			if (action !== "ignore") resolve(action === "configure");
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
		const url = notice.url;
		// The built-in warning names the announcement URL in its text.
		const inline = !!url && notice.body.includes(url);
		const links = [
			[notice.openLabel, inline ? undefined : url],
			["Refunds and billing", notice.refundsUrl],
		] as const;
		return (
			<box flexDirection="column" paddingX={1} gap={1}>
				<text fg={stage === "warning" ? stageColor : undefined}>
					<strong>
						{stage === "warning" ? "! " : ""}
						{notice.title}
					</strong>
				</text>
				<box flexDirection="column">
					{notice.body.split("\n").map((line, i) => {
						const at = url ? line.indexOf(url) : -1;
						return (
							// biome-ignore lint/suspicious/noArrayIndexKey: lines are static and may repeat (blank lines)
							<text key={i} selectable>
								{at < 0 ? line : line.slice(0, at)}
								{at >= 0 && url && <a href={url}>{url}</a>}
								{at >= 0 && url ? line.slice(at + url.length) : ""}
							</text>
						);
					})}
				</box>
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
				<box flexDirection="row">
					<box paddingX={1} backgroundColor={stageColor}>
						<text fg="#000000">Choose another provider</text>
					</box>
				</box>
				<text fg={palette.muted}>
					Press Enter to choose another provider, any other key to close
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
