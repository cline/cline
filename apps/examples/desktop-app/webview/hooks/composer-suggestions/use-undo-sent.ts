"use client";

import {
	SUGGESTION_SEND_VERDICT_MS,
	type SuggestionsLocal,
} from "@cline/shared/browser";
import { type RefObject, useCallback, useRef } from "react";
import { BUSY_STATUSES } from "@/hooks/use-chat-session";
import { toast } from "@/hooks/use-toast";
import type { ChatSessionStatus } from "@/lib/chat-schema";
import { desktopClient } from "@/lib/desktop-client";
import { eventEnvironmentId } from "@/lib/session-identity";
import {
	findSentMessage,
	type SendSnapshot,
	samePrompt,
	takenBackDraft,
} from "./sent-prompt";
import { delay } from "./timing";
import type {
	ComposerSuggestionsOptions,
	SuggestionComposer,
	SuggestionsDispatch,
	SuggestionsInvoke,
} from "./types";

/** ⌘3 waits this long for a stopped run to go idle before it forks. */
const STOP_WAIT_MS = 5_000;
const STOP_POLL_MS = 50;
const STILL_STOPPING = "Still stopping — try again";
/** The queue would not give the prompt back: it already started, or the sidecar does not know its id yet. */
const NOT_TAKEN_BACK = "Couldn't take it back yet — try again";
/** The sidecar's statuses for a run that has not ended; `provisioning` is its name for `starting`. */
const RUNNING_STATUSES: ReadonlySet<string> = new Set([
	...BUSY_STATUSES,
	"provisioning",
]);

/**
 * Listens for the sidecar reporting a session's run over. A pane that closed
 * no longer renders its chat's status, so the status it last rendered cannot
 * tell that a stop finished.
 */
function watchRunEnd(environmentId: string, sessionId: string) {
	let ended = false;
	const ofSession = (payload: unknown) => {
		if (!payload || typeof payload !== "object") return undefined;
		const record = payload as { sessionId?: unknown; status?: unknown };
		return record.sessionId === sessionId &&
			eventEnvironmentId(payload) === environmentId
			? record
			: undefined;
	};
	const unsubscribes = [
		desktopClient.subscribe("chat_session_ended", (payload) => {
			if (ofSession(payload)) ended = true;
		}),
		desktopClient.subscribe("chat_session_status", (payload) => {
			const status = ofSession(payload)?.status;
			if (typeof status !== "string" || !status.trim()) return;
			if (!RUNNING_STATUSES.has(status.trim())) ended = true;
		}),
	];
	return {
		ended: () => ended,
		close: () => {
			for (const unsubscribe of unsubscribes) unsubscribe();
		},
	};
}

export function useUndoSent({
	status,
	onUndoTurn,
	invoke,
	localRef,
	latest,
	dispatch,
	sendSnapshotRef,
}: {
	status: ChatSessionStatus;
	onUndoTurn: ComposerSuggestionsOptions["onUndoTurn"];
	invoke: SuggestionsInvoke;
	localRef: RefObject<SuggestionsLocal>;
	latest: RefObject<ComposerSuggestionsOptions>;
	dispatch: SuggestionsDispatch;
	sendSnapshotRef: RefObject<SendSnapshot>;
}) {
	const statusRef = useRef(status);
	statusRef.current = status;
	const onUndoTurnRef = useRef(onUndoTurn);
	onUndoTurnRef.current = onUndoTurn;
	/** An Undo is taking the sent prompt back; another press then does nothing. */
	const undoInFlightRef = useRef(false);

	/**
	 * A sent prompt the queue still holds comes back into the box, or into the
	 * saved draft of a pane that closed meanwhile, with the files that went
	 * with it and no verb, since no turn ran. Otherwise, including when
	 * the runtime started it before the removal landed, the turn is forked away
	 * from before the sent message, after stopping a run the fork would refuse,
	 * and the fork's draft gets the prompt and those files back. Once its turn
	 * started, the same text in the queue is a later prompt, so it stays.
	 */
	const undoSent = useCallback(
		async (composer: SuggestionComposer) => {
			const sent = localRef.current.sent;
			if (!sent || undoInFlightRef.current) return;
			undoInFlightRef.current = true;
			const {
				abort,
				environmentId,
				sessionId,
				onAttachFiles,
				onRemoveQueuedPrompt,
				promptsInQueue,
			} = latest.current;
			const findTarget = () =>
				findSentMessage(
					latest.current.messages,
					sent.prompt,
					sendSnapshotRef.current.runCount,
				);
			try {
				const queuedPrompt = findTarget()
					? undefined
					: promptsInQueue.find((item) => samePrompt(item.prompt, sent.prompt));
				if (queuedPrompt) {
					if (await onRemoveQueuedPrompt(queuedPrompt.id)) {
						const takeBack = (draft: string) =>
							takenBackDraft(sent.prompt, draft);
						if (!latest.current.onUpdateClosedDraft(takeBack)) {
							composer.setDraft(takeBack(composer.draft()));
						}
						const { attachments } = sendSnapshotRef.current;
						if (attachments.length > 0) onAttachFiles([...attachments]);
						composer.focus();
						dispatch({ type: "unsent" });
						return;
					}
					if (localRef.current.sent !== sent) return;
				}
				const target = findTarget();
				if (!target) {
					if (queuedPrompt) toast({ title: NOT_TAKEN_BACK });
					return;
				}
				if (BUSY_STATUSES.has(statusRef.current)) {
					const run = watchRunEnd(environmentId, sessionId ?? "");
					const stopping = () =>
						BUSY_STATUSES.has(statusRef.current) && !run.ended();
					try {
						void abort();
						const deadline = Date.now() + STOP_WAIT_MS;
						while (stopping() && Date.now() < deadline) {
							await delay(STOP_POLL_MS);
						}
						if (stopping()) {
							toast({ title: STILL_STOPPING });
							return;
						}
					} finally {
						run.close();
					}
				}
				await Promise.race([
					invoke({
						verb: "undo",
						revision: sent.revision,
						itemId: sent.itemId,
					}),
					delay(SUGGESTION_SEND_VERDICT_MS),
				]);
				await onUndoTurnRef.current(
					target.messageId,
					sent.prompt,
					target.runCount,
					sendSnapshotRef.current.attachments,
				);
			} catch (error) {
				toast({
					variant: "destructive",
					title: "Could not undo the suggestion",
					description: error instanceof Error ? error.message : String(error),
				});
			} finally {
				undoInFlightRef.current = false;
			}
		},
		[dispatch, invoke, latest, localRef, sendSnapshotRef],
	);

	return undoSent;
}
