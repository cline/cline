"use client";

import {
	Message as AgentMessage,
	type AgentMessageRole,
	MessageAction,
	MessageActions,
	MessageContent,
} from "@cline/ui/components/agent-chat";
import {
	Check,
	Copy,
	Loader2,
	PencilIcon,
	SplitIcon,
	UndoIcon,
} from "lucide-react";
import { memo, useMemo } from "react";
import { Button } from "@/components/ui/button";
import { resolveCredentialFailureAction } from "@/hooks/chat-session/helpers";
import type {
	ChatMessage,
	ChatMessageImage,
	ChatMessageMedia,
} from "@/lib/chat-schema";
import { CLINE_PROVIDER_REMOVED_GUIDANCE } from "@/lib/cline-provider-stage";
import {
	getComposerHighlights,
	useKnownComposerTokens,
} from "@/lib/composer-tokens";
import { needsAnotherProvider } from "@/lib/run-error";
import { cn } from "@/lib/utils";
import { MemoizedMarkdown } from "../../../ui/markdown";
import { formatChatMessageContent } from "../message-content";
import { ArtifactImage } from "./artifact-image";
import { isSystemSteeringMessage } from "./group-messages";
import { MessageImageCarousel } from "./image-carousel";
import { ReasoningBlock } from "./reasoning-block";

function MessageImages({
	images,
	isUser,
	onExpandImage,
}: {
	images: ChatMessageImage[];
	isUser: boolean;
	onExpandImage?: (image: ChatMessageImage) => void;
}) {
	if (!isUser) {
		return (
			<MessageImageCarousel images={images} onExpandImage={onExpandImage} />
		);
	}

	return (
		<div className="grid max-w-2xl gap-2">
			{images.map((image, index) => (
				<button
					aria-label={`Expand attachment ${index + 1}`}
					className="cursor-zoom-in overflow-hidden rounded-lg border border-border bg-muted text-left transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
					key={image.id}
					onClick={() => onExpandImage?.(image)}
					type="button"
				>
					{/* biome-ignore lint/performance/noImgElement: In-memory data URLs do not have dimensions and cannot use Next's optimizer. */}
					<img
						alt={`Attachment ${index + 1}`}
						className="max-h-56.25 max-w-56.25 object-contain"
						src={`data:${image.mediaType};base64,${image.data}`}
					/>
				</button>
			))}
		</div>
	);
}

// Chips the same tokens the composer did: known commands, plus mentions the
// composer saw in search results or the history recorded as attached files.
function UserMessageMarkdown({
	content,
	attachedFiles,
}: {
	content: string;
	attachedFiles?: string[];
}) {
	const { commandNames, mentionPaths } = useKnownComposerTokens();
	const tokenKey = getComposerHighlights(
		content,
		commandNames,
		(path) => mentionPaths.has(path) || Boolean(attachedFiles?.includes(path)),
	)
		.map(({ start, end }) => content.slice(start, end))
		.join("\n");
	const chipTokens = useMemo(
		() => new Set(tokenKey ? tokenKey.split("\n") : []),
		[tokenKey],
	);
	return <MemoizedMarkdown chipTokens={chipTokens} content={content} />;
}

function MessageMedia({
	media,
	sessionId,
}: {
	media: ChatMessageMedia[];
	sessionId: string | null;
}) {
	return (
		<div className="flex max-w-2xl flex-col gap-2">
			{media.map((item) => (
				<ArtifactImage
					sessionId={sessionId}
					classNames={{
						image:
							"max-h-96 max-w-full rounded-lg border border-border bg-muted object-contain",
						audio: "w-full",
						video: "max-h-96 max-w-full rounded-lg",
						file: "text-sm underline",
						unavailable: "rounded-lg border border-border bg-muted p-3 text-sm",
					}}
					key={item.id}
					media={item}
				/>
			))}
		</div>
	);
}

// Memoized with id-parameterized callbacks: during streaming only the message
// object that received a delta changes identity, so all other bubbles skip
// re-rendering (and re-running their Markdown pipeline) per flush.
export const MessageBubble = memo(function MessageBubble({
	agentRole,
	canPurchase = true,
	message,
	runCount,
	isStreaming = false,
	onCopyMessage,
	onExpandImage,
	onEditMessage,
	editDisabled = false,
	editPending = false,
	editError,
	onRestoreCheckpoint,
	restoreDisabled = false,
	restoreNothingToRevert = false,
	restorePending = false,
	restoreError,
	wasCopied = false,
	onForkSession,
	forkDisabled = false,
	forkPending = false,
	forkError,
	isLastAssistantMessage = false,
	followsWorkingRows = false,
	onFixCredentials,
	reasoningContent,
	reasoningRedacted,
	thoughtDurationMilliseconds,
}: {
	agentRole: AgentMessageRole;
	message: ChatMessage;
	runCount?: number;
	isStreaming?: boolean;
	onCopyMessage?: (messageId: string, content: string) => void | Promise<void>;
	onExpandImage?: (image: ChatMessageImage) => void;
	onEditMessage?: (
		messageId: string,
		content: string,
		runCount: number,
	) => void | Promise<void>;
	editDisabled?: boolean;
	editPending?: boolean;
	editError?: string;
	onRestoreCheckpoint?: (
		messageId: string,
		runCount: number,
	) => void | Promise<void>;
	restoreDisabled?: boolean;
	/** The checkpoint sits on the transcript's trailing message, so restoring
	 * it would discard nothing. */
	restoreNothingToRevert?: boolean;
	restorePending?: boolean;
	restoreError?: string;
	wasCopied?: boolean;
	onForkSession?: (messageId: string) => void | Promise<void>;
	forkDisabled?: boolean;
	forkPending?: boolean;
	forkError?: string;
	isLastAssistantMessage?: boolean;
	/** Pulls the bubble closer to the working rows (tool calls/run summary)
	 * directly above it, which it answers. */
	followsWorkingRows?: boolean;
	/** False once the Cline provider stage stops purchases. */
	canPurchase?: boolean;
	/** Opens the page that fixes a failed turn: Settings → Account for Cline
	 * credentials, Settings → Providers otherwise or to choose another provider. */
	onFixCredentials?: (target: "account" | "models") => void;
	reasoningContent: string;
	reasoningRedacted: boolean;
	thoughtDurationMilliseconds?: number;
}) {
	const isUser = message.role === "user";
	const isError = message.role === "error";
	const checkpoint = message.meta?.checkpoint;
	// Runtime steering notes (completion nudges in scheduled/automation runs,
	// team-obligation reminders) are user-role messages the machinery sends to
	// the model, not something the person said or needs to read — hide them
	// from the transcript entirely. Grouping still treats them as working-row
	// machinery (never a turn boundary, an answer, or a run-count increment).
	if (isSystemSteeringMessage(message)) {
		return null;
	}
	const displayContent = formatChatMessageContent(
		message.role,
		message.content,
		message.meta?.providerId,
		message.meta?.providerAuth,
		message.meta?.messageKind,
		canPurchase,
	);
	// The removed-stage block is guidance, so it skips the red error style.
	const providerBlocked =
		isError && displayContent.endsWith(CLINE_PROVIDER_REMOVED_GUIDANCE);
	const fixAction =
		!isError || !onFixCredentials
			? null
			: needsAnotherProvider(displayContent)
				? { label: "Open settings", target: "models" as const }
				: message.meta?.reason === "credentials" && message.meta.providerId
					? resolveCredentialFailureAction(
							message.meta.providerId,
							message.meta.providerAuth,
						)
					: null;
	const shouldRenderAssistantActions =
		message.role === "assistant" &&
		!isStreaming &&
		!isError &&
		Boolean(displayContent.trim()) &&
		Boolean(onCopyMessage || onForkSession);
	const shouldRenderUserActions =
		isUser &&
		Boolean(
			onCopyMessage ||
				checkpoint ||
				(onEditMessage && runCount && displayContent.trim()),
		);
	const keepUserActionsVisible =
		restorePending ||
		editPending ||
		Boolean(restoreError) ||
		Boolean(editError);
	const keepAssistantActionsVisible =
		isLastAssistantMessage || forkPending || Boolean(forkError);

	const messageDate = new Date(message.createdAt);
	const hasValidMessageDate = !Number.isNaN(messageDate.getTime());
	const messageTime = hasValidMessageDate
		? messageDate.toLocaleTimeString(undefined, {
				hour: "numeric",
				minute: "2-digit",
			})
		: null;
	const messageTimestamp = messageTime ? (
		<time
			className="shrink-0 whitespace-nowrap text-xs leading-none text-muted-foreground/70"
			dateTime={messageDate.toISOString()}
			title={messageDate.toLocaleString()}
		>
			{messageTime}
		</time>
	) : null;

	// Spacing between blocks comes from the conversation list's `gap-4` and
	// this content column's `gap-2`, with two exceptions: a user message opens
	// a new turn so it adds top margin, and an answer under its run's working
	// rows pulls itself closer to them.
	return (
		<AgentMessage
			className={cn(
				"relative flex flex-col gap-2",
				isUser && "mt-4 first:mt-0",
				followsWorkingRows && "-mt-2",
			)}
			from={providerBlocked ? "status" : agentRole}
		>
			<MessageContent
				className={cn(
					"flex min-w-0 flex-col gap-2 wrap-break-word",
					providerBlocked && "rounded-md border border-border p-3",
				)}
			>
				{reasoningContent || reasoningRedacted ? (
					<ReasoningBlock
						content={reasoningContent}
						durationMilliseconds={thoughtDurationMilliseconds}
						redacted={reasoningRedacted}
						streaming={isStreaming}
					/>
				) : null}

				{message.images?.length ? (
					<MessageImages
						images={message.images}
						isUser={isUser}
						onExpandImage={onExpandImage}
					/>
				) : null}

				{message.media?.length ? (
					<MessageMedia media={message.media} sessionId={message.sessionId} />
				) : null}

				{displayContent ? (
					<div className="min-w-0 max-w-full wrap-break-word">
						{isUser ? (
							<UserMessageMarkdown
								attachedFiles={message.meta?.attachedFiles}
								content={displayContent}
							/>
						) : (
							<MemoizedMarkdown
								content={displayContent}
								streaming={isStreaming && message.role === "assistant"}
							/>
						)}
					</div>
				) : null}

				{fixAction ? (
					<div>
						<Button
							onClick={() => onFixCredentials?.(fixAction.target)}
							size="sm"
							type="button"
							variant="outline"
						>
							{fixAction.label}
						</Button>
					</div>
				) : null}
			</MessageContent>

			{shouldRenderUserActions ? (
				<>
					<MessageActions side="end" visible={keepUserActionsVisible}>
						{onCopyMessage ? (
							<MessageAction
								label={wasCopied ? "Copied user message" : "Copy user message"}
								onClick={() => void onCopyMessage(message.id, displayContent)}
								title={wasCopied ? "Copied" : "Copy message"}
							>
								{wasCopied ? (
									<Check className="h-3.5 w-3.5" />
								) : (
									<Copy className="h-3.5 w-3.5" />
								)}
							</MessageAction>
						) : null}
						{onEditMessage && runCount && displayContent.trim() ? (
							<MessageAction
								disabled={editDisabled || editPending}
								label="Edit user message"
								onClick={() =>
									void onEditMessage(message.id, displayContent, runCount)
								}
								title="Edit message and restart from this point"
							>
								{editPending ? (
									<Loader2 className="h-3.5 w-3.5 animate-spin" />
								) : (
									<PencilIcon className="h-3.5 w-3.5" />
								)}
							</MessageAction>
						) : null}
						{checkpoint ? (
							<MessageAction
								disabled={
									restoreDisabled || restorePending || restoreNothingToRevert
								}
								label="Restore checkpoint"
								onClick={() =>
									void onRestoreCheckpoint?.(message.id, checkpoint.runCount)
								}
								title={
									restoreNothingToRevert
										? "Nothing to revert"
										: "Restore checkpoint"
								}
							>
								{restorePending ? (
									<Loader2 className="h-3.5 w-3.5 animate-spin" />
								) : (
									<UndoIcon className="h-3.5 w-3.5" />
								)}
							</MessageAction>
						) : null}
						{messageTimestamp}
					</MessageActions>
					{restoreError ? (
						<div className="text-right text-xs text-destructive">
							{restoreError}
						</div>
					) : null}
					{editError ? (
						<div className="text-right text-xs text-destructive">
							{editError}
						</div>
					) : null}
				</>
			) : null}

			{shouldRenderAssistantActions ? (
				<MessageActions side="start" visible={keepAssistantActionsVisible}>
					{onCopyMessage ? (
						<MessageAction
							label={
								wasCopied
									? "Copied assistant message"
									: "Copy assistant message"
							}
							onClick={() => void onCopyMessage(message.id, message.content)}
							title={wasCopied ? "Copied" : "Copy raw assistant output"}
						>
							{wasCopied ? (
								<Check className="h-3 w-3" />
							) : (
								<Copy className="h-3 w-3" />
							)}
						</MessageAction>
					) : null}
					{onForkSession ? (
						<MessageAction
							disabled={forkDisabled || forkPending}
							label="Fork session"
							onClick={() => void onForkSession(message.id)}
							title="Fork session - copy full message history into a new session"
						>
							{forkPending ? (
								<Loader2 className="h-3 w-3 animate-spin" />
							) : (
								<SplitIcon className="h-3 w-3 rotate-90" />
							)}
						</MessageAction>
					) : null}
					{messageTimestamp}
					{forkError ? (
						<span className="text-[11px] text-destructive">{forkError}</span>
					) : null}
				</MessageActions>
			) : null}
		</AgentMessage>
	);
});
