"use client";

import {
	Bug,
	ExternalLink,
	FileText,
	Loader2,
	Rss,
	Sparkles,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { MemoizedMarkdown } from "@/components/ui/markdown";
import { WhatsNewDialog } from "@/components/whats-new-dialog";
import {
	checkForUpdateNow,
	restartToApplyUpdate,
	useAppUpdateStatus,
} from "@/hooks/use-app-update";
import { useFeatureFlags } from "@/hooks/use-feature-flags";
import { isBetaVersion, productNameForVersion } from "@/lib/app-channel";
import {
	CHANGELOG_URL_ON_GITHUB,
	type ChangelogRelease,
	fetchChangelog,
	ISSUES_URL,
	releaseUrl,
} from "@/lib/changelog";
import {
	desktopClient,
	isTauriAvailable,
	openExternalUrl,
} from "@/lib/desktop-client";
import { latestWhatsNew } from "@/lib/whats-new";
import { PageFrame, PageHeader } from "../page-layout";

const RECENT_RELEASE_COUNT = 5;

function useAppVersion(): string | null {
	const [appVersion, setAppVersion] = useState<string | null>(null);
	useEffect(() => {
		let cancelled = false;
		void desktopClient
			.invoke<{ appVersion?: unknown }>("get_process_context")
			.then((context) => {
				if (cancelled) return;
				const version =
					typeof context?.appVersion === "string"
						? context.appVersion.trim()
						: "";
				setAppVersion(version || null);
			})
			.catch(() => {
				// Stay versionless if the sidecar is unreachable.
			});
		return () => {
			cancelled = true;
		};
	}, []);
	return appVersion;
}

// The notices ship as a Tauri resource; web mode has no file to open.
function ThirdPartyNoticesRow() {
	const [available, setAvailable] = useState(false);
	useEffect(() => setAvailable(isTauriAvailable()), []);
	if (!available) return null;
	return (
		<div className="flex items-center justify-between gap-5 border-b py-4 max-[720px]:flex-col max-[720px]:items-stretch">
			<div className="flex flex-col gap-1">
				<p className="text-base font-semibold text-foreground">
					Third-party notices
				</p>
				<p className="text-sm text-muted-foreground">
					Licenses for the open source software included in Cline.
				</p>
			</div>
			<Button
				className="shrink-0"
				onClick={() =>
					void desktopClient
						.invoke("open_third_party_notices")
						.catch((error: unknown) =>
							console.error("Failed to open third-party notices", error),
						)
				}
				size="sm"
				type="button"
				variant="outline"
			>
				<FileText className="size-3" />
				View notices
			</Button>
		</div>
	);
}

function UpdateAction() {
	const status = useAppUpdateStatus();
	const [checking, setChecking] = useState(false);
	const [checkResult, setCheckResult] = useState<
		"up-to-date" | "unavailable" | null
	>(null);
	const [restarting, setRestarting] = useState(false);

	const busy =
		checking || status.state === "checking" || status.state === "downloading";
	const description =
		status.state === "ready"
			? `Version ${status.version} is downloaded and will be used the next time Cline starts.`
			: status.state === "downloading"
				? `Downloading version ${status.version ?? ""}…`
				: status.state === "error" && status.error
					? `The last check failed: ${status.error}`
					: checkResult === "up-to-date"
						? "You're up to date."
						: checkResult === "unavailable"
							? "Update checks are only available in the desktop app."
							: null;

	return (
		<div className="flex max-w-sm flex-col items-end gap-2">
			{status.state === "ready" ? (
				<Button
					className="shrink-0"
					disabled={restarting}
					onClick={() => {
						setRestarting(true);
						void restartToApplyUpdate().then((ok) => {
							if (!ok) setRestarting(false);
						});
					}}
					size="sm"
					type="button"
				>
					{restarting ? <Loader2 className="size-3 animate-spin" /> : null}
					Restart to update
				</Button>
			) : (
				<Button
					className="shrink-0"
					disabled={busy}
					onClick={() => {
						setChecking(true);
						void checkForUpdateNow().then((result) => {
							setChecking(false);
							setCheckResult(result ? "up-to-date" : "unavailable");
						});
					}}
					size="sm"
					type="button"
					variant="outline"
				>
					{busy ? (
						<Loader2 className="size-3 animate-spin" />
					) : (
						<Rss className="size-3" />
					)}
					Check for updates
				</Button>
			)}
			{description ? (
				<output className="text-right text-xs text-muted-foreground">
					{description}
				</output>
			) : null}
		</div>
	);
}

function ReleaseNotes({
	appVersion,
	releases,
	error,
}: {
	appVersion: string | null;
	releases: ChangelogRelease[] | null;
	error: string | null;
}) {
	if (error) {
		return <p className="py-4 text-sm text-muted-foreground">{error}</p>;
	}
	if (!releases) {
		return (
			<p className="py-4 text-sm text-muted-foreground">
				Loading release notes…
			</p>
		);
	}
	return (
		<ol className="flex flex-col">
			{releases.slice(0, RECENT_RELEASE_COUNT).map((release) => (
				<li
					className="grid gap-x-8 gap-y-2 border-b py-5 last:border-b-0 sm:grid-cols-[8rem_1fr]"
					key={release.version}
				>
					<div className="flex items-start gap-2">
						<button
							className="font-mono text-sm text-foreground hover:underline"
							onClick={() => void openExternalUrl(releaseUrl(release.version))}
							title="Open this release on GitHub"
							type="button"
						>
							v{release.version}
						</button>
						{release.version === appVersion ? (
							<Badge variant="secondary">Installed</Badge>
						) : null}
					</div>
					<MemoizedMarkdown
						classNames="text-sm text-muted-foreground [&_li]:my-1 [&_ul]:pl-4"
						content={release.notes.map((note) => `- ${note}`).join("\n")}
					/>
				</li>
			))}
		</ol>
	);
}

export function AboutContent({
	onOpenConnectors,
}: {
	onOpenConnectors: () => void;
}) {
	const appVersion = useAppVersion();
	const [releases, setReleases] = useState<ChangelogRelease[] | null>(null);
	const [changelogError, setChangelogError] = useState<string | null>(null);
	const [whatsNewOpen, setWhatsNewOpen] = useState(false);
	const latest = latestWhatsNew();
	// The removed Cline provider stage drops connectors, so skip their spotlight.
	const connectorsRemoved =
		useFeatureFlags().clineProviderStage?.stage === "removed";
	const whatsNew =
		latest && "spotlight" in latest && connectorsRemoved ? undefined : latest;

	useEffect(() => {
		let cancelled = false;
		fetchChangelog()
			.then((loaded) => {
				if (!cancelled) setReleases(loaded);
			})
			.catch(() => {
				if (!cancelled) {
					setChangelogError(
						"Release notes aren't available in this build. The full changelog is on GitHub.",
					);
				}
			});
		return () => {
			cancelled = true;
		};
	}, []);

	return (
		<PageFrame>
			<PageHeader
				actions={<UpdateAction />}
				meta={
					<span className="flex items-center gap-2">
						{appVersion ? (
							<span className="font-mono text-base text-muted-foreground">
								v{appVersion}
							</span>
						) : null}
						{isBetaVersion(appVersion) ? (
							<Badge className="uppercase tracking-wide" variant="secondary">
								Beta
							</Badge>
						) : null}
					</span>
				}
				title={productNameForVersion(appVersion)}
			/>
			<section className="max-w-344">
				{whatsNew ? (
					<div className="flex items-center justify-between gap-5 border-b py-4 max-[720px]:flex-col max-[720px]:items-stretch">
						<div className="flex flex-col gap-1">
							<p className="text-base font-semibold text-foreground">
								Highlights
							</p>
							<p className="text-sm text-muted-foreground">
								A short tour of the biggest recent additions.
							</p>
						</div>
						<Button
							className="shrink-0"
							onClick={() => setWhatsNewOpen(true)}
							size="sm"
							type="button"
							variant="outline"
						>
							<Sparkles className="size-3" />
							Show what's new
						</Button>
						<WhatsNewDialog
							onOpenChange={setWhatsNewOpen}
							onOpenConnectors={onOpenConnectors}
							open={whatsNewOpen}
							release={whatsNew}
						/>
					</div>
				) : null}
				<div className="flex items-center justify-between gap-5 border-b py-4 max-[720px]:flex-col max-[720px]:items-stretch">
					<div className="flex flex-col gap-1">
						<p className="text-base font-semibold text-foreground">
							Report an issue
						</p>
						<p className="text-sm text-muted-foreground">
							Found a bug or have a request? Open an issue on GitHub.
						</p>
					</div>
					<Button
						className="shrink-0"
						onClick={() => void openExternalUrl(ISSUES_URL)}
						size="sm"
						type="button"
						variant="outline"
					>
						<Bug className="size-3" />
						Open GitHub issues
					</Button>
				</div>
				<ThirdPartyNoticesRow />
				<div className="pt-6">
					<div className="flex items-center justify-between gap-4">
						<h2 className="text-lg font-semibold text-foreground">
							Release notes
						</h2>
						<Button
							className="text-muted-foreground"
							onClick={() => void openExternalUrl(CHANGELOG_URL_ON_GITHUB)}
							size="sm"
							type="button"
							variant="ghost"
						>
							Full changelog
							<ExternalLink className="size-3" />
						</Button>
					</div>
					<ReleaseNotes
						appVersion={appVersion}
						error={changelogError}
						releases={releases}
					/>
				</div>
			</section>
		</PageFrame>
	);
}
