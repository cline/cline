"use client";

import { ExternalLink } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogTitle,
} from "@/components/ui/dialog";
import { useFeatureFlags } from "@/hooks/use-feature-flags";
import { isClineManagedProvider } from "@/lib/cline-provider-stage";
import { openExternalUrl } from "@/lib/desktop-client";

// Module scope lives as long as the webview, so the notice shows at most once per launch.
let dismissed = false;

export function clearClineProviderStageDismissalForTesting() {
	dismissed = false;
}

const DEFAULT_COPY = {
	warning: {
		title: "Cline provider is retiring",
		message:
			"Thank you for supporting Cline over the years. You can keep using your Cline account for now. To continue afterward, choose another provider. Your conversations and projects will stay available.",
	},
	removed: {
		title: "Cline provider has been retired",
		message:
			"Thank you for supporting Cline over the years. To start new tasks, choose another provider. Your saved settings, conversations, and projects stay available.",
	},
};

export function ClineProviderStageNotice({
	provider,
	visible,
	onConfigure,
}: {
	provider: string;
	visible: boolean;
	onConfigure: () => void;
}) {
	const { clineProviderStage, capabilities } = useFeatureFlags();
	const [, setDismissedVersion] = useState(0);
	if (
		dismissed ||
		!visible ||
		!isClineManagedProvider(provider) ||
		!capabilities.showNotice
	) {
		return null;
	}
	const copy =
		DEFAULT_COPY[
			clineProviderStage?.stage === "removed" ? "removed" : "warning"
		];
	const announcement = clineProviderStage?.announcement;
	const supportUrl = announcement?.supportUrl;
	const dismiss = () => {
		dismissed = true;
		setDismissedVersion((version) => version + 1);
	};
	return (
		<Dialog open onOpenChange={(open) => !open && dismiss()}>
			<DialogContent>
				<DialogTitle>{announcement?.title ?? copy.title}</DialogTitle>
				<DialogDescription className="whitespace-pre-line">
					{announcement?.message ?? copy.message}
				</DialogDescription>
				{supportUrl && (
					<a
						className="inline-flex w-fit items-center gap-1 text-sm text-primary underline underline-offset-4"
						href={supportUrl}
						rel="noreferrer"
						target="_blank"
						onClick={(event) => {
							event.preventDefault();
							void openExternalUrl(supportUrl);
						}}
					>
						Billing and migration support
						<ExternalLink aria-hidden className="size-3.5" />
					</a>
				)}
				<Button
					className="w-fit"
					onClick={() => {
						dismiss();
						onConfigure();
					}}
				>
					Configure another provider
				</Button>
			</DialogContent>
		</Dialog>
	);
}
