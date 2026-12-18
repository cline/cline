import type {
	ComposerSuggestionsAction,
	ComposerSuggestionsState,
} from "../contracts";
import { applyPluginUiState } from "../envelope";
import {
	SUGGESTION_PENDING_UNDO_MS,
	SUGGESTION_STALE_NOTE_MS,
} from "./constants";
import { highlightedIndex, visibleItems } from "./rows";
import type {
	SuggestionRef,
	SuggestionsEnvelope,
	SuggestionsLocal,
	SuggestionsLocalEvent,
} from "./types";

const EXPOSED_REVISIONS_KEPT = 32;

export function createSuggestionsLocal(): SuggestionsLocal {
	return {
		attachUnconfirmed: false,
		attachDue: false,
		pendingSkipIds: [],
		refreshing: false,
		unanswered: [],
		exposedRevisions: new Set(),
	};
}

/**
 * The sent line ends at the next set, when the plugin goes unavailable, or
 * when the tray is turned off. A cleared state (the plugin failed or was
 * disabled) ends it too, since no later set will.
 */
function endsSentLine(
	state: ComposerSuggestionsState | null,
	sentRevision: string,
): boolean {
	if (!state) return true;
	switch (state.status) {
		case "unavailable":
			return true;
		case "hidden":
			return state.hiddenReason === "user" || state.hiddenReason === "disabled";
		case "ready":
		case "empty":
		case "exhausted":
			return state.revision !== sentRevision;
		case "loading":
			return false;
	}
}

/**
 * At most once per epoch, and never before the first attach reply, which
 * checks the state then on screen itself. An unconfirmed attach re-attaches
 * within its own epoch as well; an old hub sends no envelopes, so that cannot
 * loop.
 */
function makesAttachDue(local: SuggestionsLocal, epoch: number): boolean {
	if (epoch <= (local.attachDueFor ?? Number.NEGATIVE_INFINITY)) return false;
	if (local.attachUnconfirmed)
		return epoch >= (local.boundEpoch ?? Number.NEGATIVE_INFINITY);
	return local.boundEpoch !== undefined && epoch > local.boundEpoch;
}

/** Makes an attach due when the envelope `next` took is from an epoch this viewer has not reached. */
function withAttachDue(
	local: SuggestionsLocal,
	next: SuggestionsLocal,
): SuggestionsLocal {
	const epoch = next.envelope?.epoch;
	if (
		next.envelope === local.envelope ||
		epoch === undefined ||
		!makesAttachDue(local, epoch)
	)
		return next;
	return { ...next, attachDue: true, attachDueFor: epoch };
}

/**
 * Applies an attach reply. A same-id restart starts without viewers, and its
 * state can reach the screen before the reply to an attach it never saw: the
 * reply then names the epoch it replaced, or none. So a state from a newer
 * epoch than any reply has named makes another attach due, once per epoch. A
 * state within the reply's own epoch was already held when the attach went
 * unanswered, and waits for a later envelope or the run's end.
 */
function applyAttached(
	local: SuggestionsLocal,
	event: Extract<SuggestionsLocalEvent, { type: "attached" }>,
): SuggestionsLocal {
	if (event.sessionId !== local.sessionId) return local;
	const boundEpoch = event.epoch ?? local.boundEpoch;
	const attachUnconfirmed =
		event.epoch === undefined || event.outcome === "timeout";
	const shown = local.envelope?.epoch;
	const attachDue =
		shown !== undefined &&
		shown > (boundEpoch ?? Number.NEGATIVE_INFINITY) &&
		shown > (local.attachDueFor ?? Number.NEGATIVE_INFINITY);
	if (
		!attachDue &&
		!local.attachDue &&
		boundEpoch === local.boundEpoch &&
		attachUnconfirmed === local.attachUnconfirmed
	)
		return local;
	return {
		...local,
		boundEpoch,
		attachUnconfirmed,
		attachDue,
		attachDueFor: attachDue ? shown : local.attachDueFor,
	};
}

/**
 * A timed-out attach can leave the plugin without its viewer while the
 * plugin's state is already held, so no later envelope makes a re-attach
 * due. A run cannot end before the session's extensions are initialized, so
 * its end retries the attach once per epoch.
 */
function retryAttachAfterRun(local: SuggestionsLocal): SuggestionsLocal {
	const epoch = local.boundEpoch ?? local.envelope?.epoch;
	if (
		!local.attachUnconfirmed ||
		local.attachDue ||
		epoch === undefined ||
		epoch === local.attachRetriedAfterRunFor
	)
		return local;
	return { ...local, attachDue: true, attachRetriedAfterRunFor: epoch };
}

function withoutOptimisticPaint(local: SuggestionsLocal): SuggestionsLocal {
	if (local.pendingSkipIds.length === 0 && !local.refreshing) return local;
	return { ...local, pendingSkipIds: [], refreshing: false, unanswered: [] };
}

/**
 * Ends the wait for the skip or refresh `action` made on the set on screen.
 * Its paint stays: the plugin took the action, and its next state resolves
 * it. A reply to any other action leaves every wait and its deadline alone.
 */
function withoutWaitFor(
	local: SuggestionsLocal,
	action: ComposerSuggestionsAction,
): SuggestionsLocal {
	if (action.verb !== "skip" && action.verb !== "refresh") return local;
	if (action.revision !== local.envelope?.state?.revision) return local;
	const itemId = action.verb === "skip" ? action.itemId : undefined;
	const unanswered = local.unanswered.filter((wait) => wait.itemId !== itemId);
	return unanswered.length === local.unanswered.length
		? local
		: { ...local, unanswered };
}

/**
 * Applies a newer envelope. Optimistic paint referred to the set on screen, so
 * a new revision resolves it; within one revision only skipped rows the state
 * still carries stay pending. A new revision restarts the exposure clock at
 * its arrival when the tray was on screen.
 */
function applyEnvelope(
	local: SuggestionsLocal,
	envelope: SuggestionsEnvelope,
	now: number,
): SuggestionsLocal {
	if (envelope.sessionId !== local.sessionId) return local;
	const applied = applyPluginUiState(local.envelope, envelope);
	if (applied === local.envelope) return local;
	const next: SuggestionsLocal = { ...local, envelope: applied };
	if (local.sent && endsSentLine(applied.state, local.sent.revision)) {
		next.sent = undefined;
	}
	if (applied.state?.revision !== local.envelope?.state?.revision) {
		next.readyAt = local.readyAt === undefined ? undefined : now;
		next.pendingSkipIds = [];
		next.refreshing = false;
		next.unanswered = [];
		return next;
	}
	const itemIds = new Set(applied.state?.items.map((item) => item.id));
	next.pendingSkipIds = local.pendingSkipIds.filter((id) => itemIds.has(id));
	next.unanswered = local.unanswered.filter(
		(wait) => wait.itemId === undefined || itemIds.has(wait.itemId),
	);
	return next;
}

function applyReply(
	local: SuggestionsLocal,
	event: Extract<SuggestionsLocalEvent, { type: "reply" }>,
): SuggestionsLocal {
	const { result } = event;
	if (event.sessionId !== local.sessionId) return local;
	if (result.state && result.state.sessionId !== local.sessionId) return local;
	let next = result.state
		? applyEnvelope(local, result.state, event.now)
		: local;
	// The state an attach reply carries waits for `attached`, which knows the epoch the attach reached.
	if (event.action.verb !== "attach") next = withAttachDue(local, next);
	switch (result.outcome) {
		case "ok":
			next = withoutWaitFor(next, event.action);
			break;
		case "refused":
			next = {
				...withoutOptimisticPaint(next),
				staleUntil: event.now + SUGGESTION_STALE_NOTE_MS,
			};
			break;
		case "rejected":
		case "timeout":
			next = withoutOptimisticPaint(next);
			break;
		case "unavailable":
			next = withoutOptimisticPaint(next);
			if (!result.state && (next.envelope || next.sent))
				next = { ...next, envelope: undefined, sent: undefined };
			break;
	}
	return next;
}

function refFor(
	local: SuggestionsLocal,
	itemId: string,
): SuggestionRef | undefined {
	const state = local.envelope?.state;
	const item = state?.items.find((candidate) => candidate.id === itemId);
	if (!state || !item) return undefined;
	return {
		itemId: item.id,
		revision: state.revision,
		prompt: item.prompt,
		label: item.label,
		tone: item.tone,
	};
}

/** Keeps the highlight in place when the highlighted row is skipped: the next row, or the previous one at the end. */
function highlightAfterSkip(
	local: SuggestionsLocal,
	itemId: string,
): string | undefined {
	const rows = visibleItems(local);
	const index = highlightedIndex(rows, local.highlightId);
	if (rows[index]?.id !== itemId) return local.highlightId;
	return (rows[index + 1] ?? rows[index - 1])?.id;
}

export function reduceSuggestionsLocal(
	local: SuggestionsLocal,
	event: SuggestionsLocalEvent,
): SuggestionsLocal {
	switch (event.type) {
		case "bind":
			return {
				...createSuggestionsLocal(),
				sessionId: event.sessionId,
				exposedRevisions: local.exposedRevisions,
			};
		case "attached":
			return applyAttached(local, event);
		case "state":
			return withAttachDue(
				local,
				applyEnvelope(local, event.envelope, event.now),
			);
		case "reply":
			return applyReply(local, event);
		case "run_started": {
			const freshAfter = local.envelope
				? { epoch: local.envelope.epoch, seq: local.envelope.seq }
				: local.freshAfter;
			if (
				local.highlightId === undefined &&
				freshAfter?.epoch === local.freshAfter?.epoch &&
				freshAfter?.seq === local.freshAfter?.seq
			)
				return local;
			return { ...local, freshAfter, highlightId: undefined };
		}
		case "run_ended":
			return retryAttachAfterRun(local);
		case "view":
			if (event.ready)
				return local.readyAt === undefined
					? { ...local, readyAt: event.now }
					: local;
			return local.readyAt === undefined
				? local
				: { ...local, readyAt: undefined };
		case "move": {
			const rows = visibleItems(local);
			if (rows.length === 0) return local;
			const from = highlightedIndex(rows, local.highlightId);
			const to = (from + event.delta + rows.length) % rows.length;
			if (to === from) return local;
			return { ...local, highlightId: rows[to].id };
		}
		case "highlight":
			if (
				event.itemId === local.highlightId ||
				!visibleItems(local).some((item) => item.id === event.itemId)
			)
				return local;
			return { ...local, highlightId: event.itemId };
		case "used": {
			const used = refFor(local, event.itemId);
			return used ? { ...local, used, highlightId: event.itemId } : local;
		}
		case "draft_cleared":
			return local.used ? { ...local, used: undefined } : local;
		case "sent":
			// A one-key Send needs an empty box, so a `used` here was picked
			// during its verdict wait and is still in the box.
			if (event.ref) return { ...local, sent: event.ref };
			return local.used
				? { ...local, sent: local.used, used: undefined }
				: local;
		case "unsent":
			return local.sent
				? { ...local, used: local.sent, sent: undefined }
				: local;
		case "skip_pending":
			if (local.pendingSkipIds.includes(event.itemId)) return local;
			return {
				...local,
				highlightId: highlightAfterSkip(local, event.itemId),
				pendingSkipIds: [...local.pendingSkipIds, event.itemId],
				unanswered: [
					...local.unanswered,
					{ itemId: event.itemId, since: event.now },
				],
			};
		case "refresh_pending":
			if (local.refreshing) return local;
			return {
				...local,
				refreshing: true,
				unanswered: [...local.unanswered, { since: event.now }],
			};
		case "tick": {
			const oldest = local.unanswered[0];
			if (!oldest || event.now - oldest.since < SUGGESTION_PENDING_UNDO_MS)
				return local;
			return withoutOptimisticPaint(local);
		}
		case "collapse": {
			const revision = local.envelope?.state?.revision;
			if (revision === undefined || revision === local.collapsedRevision)
				return local;
			return { ...local, collapsedRevision: revision };
		}
		case "exposed": {
			if (local.exposedRevisions.has(event.revision)) return local;
			const kept = [...local.exposedRevisions, event.revision].slice(
				-EXPOSED_REVISIONS_KEPT,
			);
			return { ...local, exposedRevisions: new Set(kept) };
		}
	}
}
