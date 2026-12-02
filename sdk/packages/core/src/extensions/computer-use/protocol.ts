/**
 * Wire protocol for the Cline <-> computer-use backend socket connection.
 *
 * This is intentionally NOT MCP. The computer-use backend (a Rust process,
 * developed out-of-tree) is a single-purpose, low-latency screen/input
 * bridge: connect once, send an action, get a screenshot back. MCP's
 * JSON-RPC 2.0 handshake, capability negotiation, and stdio/SSE transport
 * machinery buy nothing here and add real latency + complexity for a tool
 * that's called on every turn of an agentic loop. A plain newline-delimited
 * JSON ("JSON Lines" / JSON-L) socket protocol keeps the dependency light
 * and easy to reimplement in Rust with nothing more than `tokio::net` +
 * `serde_json`.
 *
 * Framing: every message is a single JSON value serialized on one line,
 * terminated by "\n". No Content-Length headers, no multipart framing.
 * Newlines inside string values MUST be JSON-escaped (this is automatic with
 * `JSON.stringify`/`serde_json::to_string`), so a bare "\n" always marks a
 * message boundary.
 *
 * Transport: plain TCP, localhost only. TCP (rather than a Unix domain
 * socket / Windows named pipe) is used so the same client code works
 * unmodified on Windows, macOS, and Linux. This is a local trust boundary
 * (loopback only, never bound to 0.0.0.0).
 */

/**
 * Actions understood by the computer-use backend, mirroring Anthropic's
 * `computer` tool action set (see
 * https://platform.claude.com/docs/en/agents-and-tools/tool-use/computer-use-tool).
 * `run_sequence` is a backend extension (not one of Anthropic's actions):
 * it executes a queue of the other actions back-to-back and answers with a
 * single screenshot of the final state. `brief_pause` is another backend
 * extension: it waits for a fixed 300 ms so transient UI can become ready
 * without making the model choose an arbitrary duration. `mark`,
 * `list_marks`, `flipbook`, and `clear_marks` are backend extensions that
 * keep chosen screenshots on disk and turn them into a captioned animated
 * WebP; only `mark` may run inside `run_sequence`.
 */
export type ComputerUseAction =
	| "screenshot"
	| "cursor_position"
	| "mouse_move"
	| "left_click"
	| "left_click_drag"
	| "right_click"
	| "middle_click"
	| "double_click"
	| "triple_click"
	| "left_mouse_down"
	| "left_mouse_up"
	| "key"
	| "hold_key"
	| "type"
	| "scroll"
	| "brief_pause"
	| "wait"
	| "zoom"
	| "save_screenshot"
	| "get_clipboard"
	| "set_clipboard"
	| "mark"
	| "list_marks"
	| "flipbook"
	| "clear_marks"
	| "run_sequence";

/**
 * Internal query (not one of Anthropic's `computer` tool actions) used to
 * ask the backend for the real, native display dimensions before the
 * `computer` tool is built. The tool's description/schema is static once
 * built, so this must be resolved once at startup rather than per model
 * turn — see `ComputerUseClient.getDisplayInfo()`.
 */
export const GET_DISPLAY_INFO_ACTION = "get_display_info";

/**
 * Internal action (not one of Anthropic's `computer` tool actions) that
 * publishes a host-side event (transcript message, session status
 * change, ...) into the backend's journal for the observatory. The backend
 * journals computer actions itself as it executes them; `publish_event`
 * exists for the events only the agent host can see. `kind` namespaces the
 * event (e.g. "transcript.message"); `payload` is passed through to
 * observers untouched.
 */
export const PUBLISH_EVENT_ACTION = "publish_event";

/** Internal request asking the connected qbt process to exit cleanly. */
export const SHUTDOWN_BACKEND_ACTION = "shutdown_backend";

export type ComputerUseInternalAction =
	| typeof GET_DISPLAY_INFO_ACTION
	| typeof PUBLISH_EVENT_ACTION
	| typeof SHUTDOWN_BACKEND_ACTION;

/**
 * Actions valid as one non-recursive step inside `run_sequence`. Clipboard
 * reads and screenshot saves are standalone so the caller sees their result.
 */
export type ComputerUseSequenceAction = Exclude<
	ComputerUseAction,
	| "run_sequence"
	| "list_marks"
	| "flipbook"
	| "clear_marks"
	| "get_clipboard"
	| "save_screenshot"
>;

/**
 * Which pending marks `flipbook` or `clear_marks` applies to: 1-based mark
 * numbers as listed by `list_marks`, or a string such as "2-5", "3-", "-3",
 * "1,4-6", or "all". Omitted means all pending marks.
 */
export type ComputerUseMarkSelector = readonly number[] | string;

/** Native display dimensions reported by the backend. */
export interface ComputerUseDisplayInfo {
	widthPx: number;
	heightPx: number;
}

/** A single [x, y] pixel coordinate in the (possibly scaled) display space. */
export type ComputerUseCoordinate = readonly [number, number];

/**
 * Request envelope sent from Cline to the computer-use backend, one per line.
 */
export interface ComputerUseRequest {
	/** Monotonically increasing id used to match responses to requests. */
	id: number;
	action: ComputerUseAction | ComputerUseInternalAction;
	/** Event kind, required for "publish_event". */
	kind?: string;
	/** Event payload, required for "publish_event". */
	payload?: unknown;
	coordinate?: ComputerUseCoordinate;
	startCoordinate?: ComputerUseCoordinate;
	/**
	 * Text for "type" or "set_clipboard", or a key combination for
	 * "key"/"hold_key".
	 */
	text?: string;
	/** Optional key combination held during a click. */
	key?: string;
	/** Duration in seconds, used by "hold_key" and "wait". */
	durationSeconds?: number;
	scrollDirection?: "up" | "down" | "left" | "right";
	scrollAmount?: number;
	/** Region [x0, y0, x1, y1] for "zoom". */
	region?: readonly [number, number, number, number];
	/**
	 * Steps for "run_sequence": each is one action (never another
	 * run_sequence) executed back-to-back; the response is one screenshot of
	 * the final state. Items are id-less: the backend assigns each a
	 * sequence-local id before execution.
	 */
	actions?: ComputerUseSequenceItem[];
	/**
	 * Click guard for click actions: [x, y, width, height] of a region that
	 * must look unchanged since the last screenshot the backend returned. If
	 * it changed, the click is aborted and a fresh screenshot is returned.
	 */
	expectUnchanged?: readonly [number, number, number, number];
	/** Short caption for "mark"; it is drawn on the flipbook frame. */
	label?: string;
	/** Flipbook name for "flipbook"; slugged into the output file name. */
	name?: string;
	/** Mark selection for "flipbook" and "clear_marks". */
	marks?: ComputerUseMarkSelector;
	/** Retained full-screen frame to save with "save_screenshot". */
	screenshot_id?: string;
	/** Destination for "save_screenshot", under qbt's artifact root. */
	path?: string;
}

/**
 * One step of a "run_sequence" request: any action except another
 * run_sequence (nesting is rejected server-side), without the envelope id —
 * the backend assigns sequence-local ids.
 */
export type ComputerUseSequenceItem = Omit<
	ComputerUseRequest,
	| "id"
	| "action"
	| "actions"
	| "kind"
	| "payload"
	| "name"
	| "marks"
	| "screenshot_id"
	| "path"
> & {
	action: ComputerUseSequenceAction;
	actions?: never;
	kind?: never;
	payload?: never;
	name?: never;
	marks?: never;
	screenshot_id?: never;
	path?: never;
};

/** A single image returned by the backend (typically a screenshot). */
export interface ComputerUseImage {
	/** Base64-encoded image bytes. */
	data: string;
	/** MIME type, e.g. "image/png". */
	mediaType: string;
}

/** Response envelope received from the computer-use backend, one per line. */
export interface ComputerUseResponse {
	/** Echoes the request id this response answers. */
	id: number;
	ok: boolean;
	/** A guarded click was refused; no later sequence steps were executed. */
	aborted?: boolean;
	/** Result text; null means the clipboard has no text. */
	text?: string | null;
	/**
	 * Present for actions that capture the screen ("screenshot", and
	 * optionally others that return a post-action screenshot).
	 */
	image?: ComputerUseImage;
	/** ID of the retained full-screen frame, even when `image` is cropped. */
	screenshot_id?: string;
	/** Foreground observation for this frame, or null if unavailable. */
	foregroundWindow?: { executable: string | null; title: string | null } | null;
	/** Absolute artifact path returned by "save_screenshot". */
	saved?: string;
	/** Present in the response to a "get_display_info" request. */
	display?: ComputerUseDisplayInfo;
	/** Present when ok is false. */
	error?: string;
}

/** Type guard for parsed JSON-L lines from the backend. */
export function isComputerUseResponse(
	value: unknown,
): value is ComputerUseResponse {
	if (!value || typeof value !== "object") {
		return false;
	}
	const candidate = value as Record<string, unknown>;
	if (!Number.isSafeInteger(candidate.id) || typeof candidate.ok !== "boolean")
		return false;
	if (
		candidate.text !== undefined &&
		candidate.text !== null &&
		typeof candidate.text !== "string"
	)
		return false;
	for (const key of ["error", "screenshot_id", "saved"] as const) {
		if (candidate[key] !== undefined && typeof candidate[key] !== "string")
			return false;
	}
	if (candidate.aborted !== undefined && typeof candidate.aborted !== "boolean")
		return false;
	if (candidate.image !== undefined) {
		if (!candidate.image || typeof candidate.image !== "object") return false;
		const image = candidate.image as Record<string, unknown>;
		if (typeof image.data !== "string" || typeof image.mediaType !== "string")
			return false;
	}
	const foreground = candidate.foregroundWindow;
	if (foreground !== undefined && foreground !== null) {
		if (typeof foreground !== "object") return false;
		const { executable, title } = foreground as Record<string, unknown>;
		if (
			![executable, title].every(
				(field) => field === null || typeof field === "string",
			)
		)
			return false;
	}
	if (candidate.display !== undefined) {
		if (!candidate.display || typeof candidate.display !== "object")
			return false;
		const display = candidate.display as Record<string, unknown>;
		if (
			![display.widthPx, display.heightPx].every(
				(size) =>
					typeof size === "number" && Number.isSafeInteger(size) && size > 0,
			)
		)
			return false;
	}
	return true;
}
