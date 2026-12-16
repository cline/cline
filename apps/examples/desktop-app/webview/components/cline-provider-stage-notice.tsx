"use client";

import { clineProviderStageNotice } from "@cline/shared/browser";
import { Button } from "@cline/ui";
import { CircleAlert, ExternalLink } from "lucide-react";
import { type ReactNode, useState } from "react";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogTitle,
} from "@/components/ui/dialog";
import { useFeatureFlags } from "@/hooks/use-feature-flags";
import { isClineManagedProvider } from "@/lib/cline-provider-stage";
import { openExternalUrl } from "@/lib/desktop-client";
import { cn } from "@/lib/utils";

/** The stage whose notice the user closed. The dialog comes back only when the stage changes. */
export const CLINE_PROVIDER_NOTICE_STORAGE_KEY =
	"cline.code.cline-provider-notice.v1";

function readDismissedStage(): string | null {
	try {
		return window.localStorage.getItem(CLINE_PROVIDER_NOTICE_STORAGE_KEY);
	} catch {
		// Unreadable storage cannot remember the dismissal; the dialog shows again.
		return null;
	}
}

function NoticeLink({
	children,
	className,
	href,
}: {
	children: ReactNode;
	className?: string;
	href: string;
}) {
	return (
		<a
			className={cn(
				"inline-flex w-fit items-center gap-1 underline underline-offset-4",
				className,
			)}
			href={href}
			rel="noreferrer"
			target="_blank"
			onClick={(event) => {
				event.preventDefault();
				void openExternalUrl(href);
			}}
		>
			{children}
			<ExternalLink aria-hidden className="size-3" />
		</a>
	);
}

/**
 * The Cline credits and ClinePass notice for users on a Cline provider: a
 * dialog once per stage, then a one-line banner above the chat.
 */
export function ClineProviderStageNotice({
	provider,
	visible,
	onConfigure,
}: {
	provider: string;
	visible: boolean;
	onConfigure: () => void;
}) {
	const { clineProviderStage } = useFeatureFlags();
	const [dismissedStage, setDismissedStage] = useState(readDismissedStage);
	const notice = clineProviderStageNotice(clineProviderStage, "conversations");
	if (!notice || !visible || !isClineManagedProvider(provider)) {
		return null;
	}
	const warning = notice.stage === "warning";
	if (dismissedStage === notice.stage) {
		return (
			<div
				className={cn(
					"flex items-center gap-2 border-b px-4 py-1.5 text-xs",
					warning
						? "border-warning-border bg-warning-surface text-warning-text"
						: "border-border bg-muted/40 text-muted-foreground",
				)}
				data-cline-provider-banner={notice.stage}
			>
				<CircleAlert aria-hidden className="size-3.5 shrink-0" />
				<span className="min-w-0 truncate">{notice.title}</span>
				<NoticeLink className="shrink-0" href={notice.announcementUrl}>
					Read the announcement
				</NoticeLink>
			</div>
		);
	}
	const dismiss = () => {
		try {
			window.localStorage.setItem(
				CLINE_PROVIDER_NOTICE_STORAGE_KEY,
				notice.stage,
			);
		} catch {
			// Still closes for this launch.
		}
		setDismissedStage(notice.stage);
	};
	// The built-in warning names the announcement URL in its text.
	const linkAt = notice.message.indexOf(notice.announcementUrl);
	return (
		<Dialog open onOpenChange={(open) => !open && dismiss()}>
			<DialogContent>
				<DialogTitle
					className={cn(
						"flex items-start gap-2 pr-2 text-balance text-base leading-snug",
						warning && "text-warning-text",
					)}
				>
					<CircleAlert
						aria-hidden
						className={cn(
							"mt-0.5 size-4 shrink-0",
							!warning && "text-muted-foreground",
						)}
					/>
					{notice.title}
				</DialogTitle>
				<DialogDescription className="whitespace-pre-line">
					{linkAt < 0 ? (
						<>
							{notice.message}
							{"\n\n"}
							<NoticeLink href={notice.announcementUrl}>
								Read the announcement
							</NoticeLink>
						</>
					) : (
						<>
							{notice.message.slice(0, linkAt)}
							<NoticeLink href={notice.announcementUrl}>
								{notice.announcementUrl}
							</NoticeLink>
							{notice.message.slice(linkAt + notice.announcementUrl.length)}
						</>
					)}
					{"\n\n"}See our ClinePass refund policy here:{" "}
					<NoticeLink href={notice.refundsUrl}>{notice.refundsUrl}</NoticeLink>
				</DialogDescription>
				<div className="flex justify-end gap-2">
					<Button
						onClick={() => {
							dismiss();
							onConfigure();
						}}
						tone="neutral"
						type="button"
					>
						Choose another provider
					</Button>
				</div>
			</DialogContent>
		</Dialog>
	);
}
