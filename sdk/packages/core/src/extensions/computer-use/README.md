# Computer-use extension

This extension gives a Cline agent direct desktop control through a local
screen-capture and input backend ([qwanban's `qbt`](https://github.com/dominiccooney/qwanban))
over a newline-delimited JSON TCP protocol.

`createComputerUseTool()` returns a standard `AgentTool` compatible with any
host that accepts `CoreSessionConfig.extraTools` (including the interactive CLI
and custom SDK hosts). It works with any model provider that supports tool
calling and image tool results. The package depends only on `@cline/shared` and
`zod`, with no dependency on MCP, the plugin sandbox, or host-specific
services, so it can move into an out-of-tree plugin without changing callers.

## Quick start (interactive CLI)

Install qwanban's `qbt` binary on `PATH` from its Git repository. Do not run
`cargo install qbt`, which installs an unrelated qBittorrent crate.

```sh
cargo install --git https://github.com/dominiccooney/qwanban.git qbt
```

Set the backend port and optional launch command before starting `cline` in
interactive mode:

```powershell
$env:CLINE_COMPUTER_USE_PORT = '1234'
$env:CLINE_COMPUTER_USE_BACKEND_COMMAND = 'qbt serve 1234 5678'
cline
```

Computer use is available only in interactive CLI sessions (`cline` or
`cline -i`). One-shot prompts, `--yolo`, `--zen`, and `--json` runs print a
warning when `CLINE_COMPUTER_USE_PORT` is set and do not register the tool.
Restart the CLI after changing these environment variables.

## Environment variables

`createComputerUseToolFromEnv()` (`env.ts`) reads the backend address and
returns a ready-to-use `computer` tool (or `undefined` if
`CLINE_COMPUTER_USE_PORT` is unset). It assumes the backend is already running
and does not wire recovery or observability. The interactive CLI honors all
three variables:

| Variable | Required | Default | Meaning |
| --- | --- | --- | --- |
| `CLINE_COMPUTER_USE_PORT` | yes | — | Backend TCP port (1–65535); enables computer use |
| `CLINE_COMPUTER_USE_HOST` | no | `127.0.0.1` | Backend host |
| `CLINE_COMPUTER_USE_BACKEND_COMMAND` | no | — | Interactive CLI only: shell command to start an absent local backend and enable `computer_restart_backend` |

Display dimensions are not configurable. `createComputerUseTool()` is `async`
and queries the backend with `get_display_info` at construction time so the
tool description always matches the real framebuffer. A mismatched override
would shift every coordinate the model predicts.

## Backend command

`CLINE_COMPUTER_USE_BACKEND_COMMAND` is optional: leave it unset if you start
and stop `qbt` yourself.

When `CLINE_COMPUTER_USE_BACKEND_COMMAND` is set and `CLINE_COMPUTER_USE_HOST`
resolves to loopback:

- **Automatic startup and recovery:** Before constructing the `computer` tool
  and before each computer action, the CLI probes `get_display_info`. If the
  backend responds, Cline leaves it running. If the connection is refused,
  Cline launches the command and waits up to 120 seconds for `get_display_info`
  to succeed. A timeout or connection reset does not prove the backend exited,
  so automatic recovery fails without starting a duplicate.
- **Explicit forced restart:** The agent also receives
  `computer_restart_backend` for cases where `qbt` still answers probes but
  cannot capture screenshots. A forced restart opens a fresh control connection
  and sends `shutdown_backend` to ask a compatible `qbt` at the configured
  loopback port to exit cleanly, or terminates the process tree if Cline
  spawned it, then launches the configured command and waits for readiness. It
  never searches for or kills processes by name.

Shell and process ownership rules:

- The command runs on the CLI host through its platform shell (`cmd.exe` on
  Windows, `/bin/sh` on Unix), from the CLI workspace directory, with the CLI
  environment. Setting `CLINE_COMPUTER_USE_HOST` to another machine does not
  run the command remotely.
- Use a foreground command such as `qbt serve 1234 5678`, not `start` or a
  shell background operator, so Cline can clean up a child it spawned on
  disposal or failed startup.
- The first `qbt serve` port is the agent port and must match
  `CLINE_COMPUTER_USE_PORT`. The second port is the optional observatory
  WebSocket port. Pass `--artifact-root <dir>` to choose where `mark`,
  `flipbook`, and `save_screenshot` write; without it, `qbt` uses its startup
  working directory (the CLI workspace for a Cline-launched backend).
- Installing `qbt` on `PATH` keeps the command independent of the workspace
  directory. For a local checkout build, pass an absolute executable path or an
  explicit directory change. PowerShell syntax requires an explicit PowerShell
  invocation.
- Command output is discarded; run the same command in a terminal to diagnose
  startup failures.

Other SDK hosts that want recovery must wire it explicitly: construct
`ComputerBackendRestart`, call `ensureRunning()` before calling
`createComputerUseTool()`, pass it as `backendAvailability`, and register
`createComputerBackendRestartTool()` separately. Share one `ComputerUseClient`
between the tools, recovery probes, and journal publisher, and dispose recovery
before closing the client.

## Tools and actions

The `computer` tool exposes Anthropic's desktop actions plus `qbt` extensions
for batching, synchronization, clipboard access, and artifact capture.

### Core desktop actions

- **Observation:** `screenshot`, `cursor_position`, `zoom` (`region: [x0, y0, x1, y1]`)
- **Pointer:** `mouse_move`, `left_click`, `right_click`, `middle_click`,
  `double_click`, `triple_click`, `left_mouse_down`, `left_mouse_up`,
  `left_click_drag` (`start_coordinate`, `coordinate`), `scroll`
  (`coordinate`, `scroll_direction`, `scroll_amount`)
- **Keyboard:** `key`, `hold_key` (`text`, `duration`), `type` (`text`)
- **Timing:** `wait` (`duration`), `brief_pause` (fixed 300 ms wait for
  transient UI such as menus or dialogs, followed by a screenshot)

Click actions accept two optional modifiers:

- `key`: a modifier combination held during the click (for example `"ctrl"` or
  `"ctrl+shift"`).
- `expect_unchanged`: a `[x, y, width, height]` guard region. Before clicking,
  `qbt` compares that region against the last full-screen screenshot sent on
  the same connection. If it changed — or if no full-screen reference exists
  yet (including immediately after `zoom`) — `qbt` refuses the click, stops any
  enclosing `run_sequence`, and returns a fresh screenshot with `aborted: true`.
  This is a visual check, not a desktop lock: the screen can still change
  between the check and input delivery.

### Sequences and work budget

`run_sequence` executes 1–20 non-nested actions back-to-back, stops on the
first failure or refused click, and returns one final screenshot.

The `computer` tool validates all inputs before backend recovery or network
activity and enforces a 120-second estimated work budget per call (shared across
all steps of a `run_sequence`):

- explicit `wait` and `hold_key` durations (each 0–120 s)
- 90 ms per Unicode code point in `type`
- 300 ms per `brief_pause`
- 250 ms overhead per action (so a lone `wait` can be at most 119.75 s)

The action response timeout is 150 seconds (120 seconds of work plus 30 seconds
for execution and capture). Backend recovery and connection setup use separate
budgets.

### Clipboard and artifacts

- **`get_clipboard` / `set_clipboard`:** `get_clipboard` runs standalone and
  returns clipboard text (`text: null` when no text is present). `set_clipboard`
  replaces clipboard text and may run inside `run_sequence` (for example before
  pasting). Clipboard text can appear in the agent transcript and logs, so
  avoid using these actions when secrets are on the clipboard.
- **`save_screenshot`:** Runs standalone. Saves the retained full-screen PNG
  for a previously returned `screenshot_id` (even when the model received a
  `zoom` crop) to `path` (relative to or within `qbt`'s artifact root) and
  returns the absolute `saved` path on the `qbt` host. If the retained frame
  has expired, `qbt` returns an error rather than capturing a replacement.
- **`mark` / `list_marks` / `flipbook` / `clear_marks`:** `mark` saves the
  most recent screenshot with a short `label` under `qbt`'s artifact root and
  may run inside `run_sequence`. `list_marks`, `flipbook`, and `clear_marks`
  answer with text and run standalone only. `flipbook` encodes all or a `marks`
  selection into a captioned animated WebP (half-size frames, 1 fps, final
  frame held 3.5 s) and returns the WebP path plus each full-size frame path.
  Marks live on disk and survive a backend restart.

## Wire protocol

The backend bridge uses plain TCP and newline-delimited JSON instead of MCP.
MCP adds a JSON-RPC handshake, capability negotiation, tool discovery, and
namespaced plumbing that pay off for arbitrary third-party servers, whereas
this bridge is a first-party, low-latency loop called on almost every turn.
Plain TCP on `127.0.0.1` works identically on Windows, macOS, and Linux, and
JSON-L keeps the Rust backend simple (`tokio::net` and `serde_json`).

- **Transport:** TCP to `127.0.0.1:<port>` (loopback only).
- **Framing:** One JSON object per line terminated by `\n` (embedded newlines
  are JSON-escaped).
- **Multiplexing:** Each request carries an integer `id`; the backend echoes
  that `id` on its response. Responses may arrive out of order.

### Request (Cline -> backend)

```jsonc
{
  "id": 1,
  "action": "screenshot" | "cursor_position" | "mouse_move" | "left_click" |
            "left_click_drag" | "right_click" | "middle_click" |
            "double_click" | "triple_click" | "left_mouse_down" |
            "left_mouse_up" | "key" | "hold_key" | "type" | "scroll" |
            "brief_pause" | "wait" | "zoom" | "run_sequence" |
            "mark" | "list_marks" | "flipbook" | "clear_marks" |
            "get_clipboard" | "set_clipboard" | "save_screenshot" |
            "get_display_info" | "publish_event" | "shutdown_backend",
  "coordinate": [x, y],                     // pixel coordinate
  "startCoordinate": [x, y],                // left_click_drag start
  "text": "hello world",                    // type, set_clipboard, key, hold_key
  "key": "ctrl+shift",                      // optional click modifier
  "durationSeconds": 0.5,                   // hold_key, wait
  "scrollDirection": "down",                // scroll
  "scrollAmount": 3,                        // scroll
  "region": [x0, y0, x1, y1],               // zoom
  "expectUnchanged": [x, y, width, height], // optional click guard
  "label": "Editor open",                   // mark
  "name": "load-file",                      // flipbook
  "marks": [1, 3] | "2-5" | "3-",           // flipbook, clear_marks
  "screenshot_id": "shot_123",              // save_screenshot
  "path": "screenshots/setup.png",          // save_screenshot
  "actions": [                              // run_sequence (1–20 steps)
    { "action": "mouse_move", "coordinate": [x, y] },
    { "action": "key", "text": "Return" }
  ]
}
```

Internal requests not exposed as `computer` tool actions:

- `get_display_info`: sent at startup and during readiness probes to read
  `{ widthPx, heightPx }`.
- `publish_event`: publishes host-side observability events (`kind`, `payload`)
  into `qbt`'s in-memory journal.
- `shutdown_backend`: sent as the first frame on a fresh control connection
  during `computer_restart_backend` so it bypasses queued actions. `qbt`
  acknowledges it, closes its agent and observatory listeners, and exits.

### Response (backend -> Cline)

```jsonc
{
  "id": 1,
  "ok": true,
  "text": "optional result text (or null for empty clipboard)",
  "image": {
    "data": "<base64>",
    "mediaType": "image/png"
  },
  "screenshot_id": "shot_123",
  "foregroundWindow": { "executable": null, "title": "Editor" },
  "saved": "/abs/path/to/screenshots/setup.png",
  "display": { "widthPx": 1920, "heightPx": 1080 }
}
```

When present, `screenshot_id` and `foregroundWindow` are reported alongside the
returned image (`foregroundWindow` and its fields may be `null`; the window
title is untrusted UI text). Older `qbt` versions may omit these fields or
reject newer actions.

On failure:

```jsonc
{ "id": 1, "ok": false, "error": "description of what went wrong" }
```

On a refused guarded click, `qbt` returns `ok: true`, `aborted: true`,
explanatory `text`, and a fresh `image`. Here `ok: true` means the request was
handled, not that the click occurred.

See `protocol.ts` for exact TypeScript types and `client.ts` for framing and
pending-request management.

## CLI integration and observability

The interactive CLI wires computer use in
`apps/cli/src/runtime/interactive/computer-use.ts`. It registers `computer`
(and `computer_restart_backend` when a loopback backend command is configured)
directly on the active agent, independent of provider, and preserves those
tools and recording hooks across plan/act switches and session rebuilds.

Because `qbt` serves one agent connection at a time (most recent connection
wins), the CLI shares a single `ComputerUseClient` across the `computer` tool,
recovery probes, and the journal publisher.

`qbt` maintains a bounded, in-memory journal for live observation by the
qwanban observatory over its WebSocket port. `qbt` journals computer actions
and full-screen screenshots itself as they execute; Cline publishes host-side
events over `publish_event` via `sdk/packages/core/src/extensions/computer-observability/`:

- `ComputerTaskArtifactRecorder` assigns a gap-free `clientSequence` across
  host sources and writes to an `ArtifactEventSink`.
- `createJournalEventSink` publishes events in emission order without blocking
  actions, and drops into a degraded state rather than failing the session if
  publishing stalls or fails. Before executing a computer action, the CLI
  flushes pending transcript events so they appear ahead of the action in the
  timeline. Hosts must call `dispose()` on the sink before closing the shared
  client.
- `createTranscriptRecordingHooks` records committed messages on
  `message-added` (`transcript.message_committed`, redacting typed/keyed text
  in computer tool previews and omitting tool-output screenshots) and run
  transitions (`session.status_changed`).

## Limitations

- **No authentication on the agent or observatory ports:** Do not bind `qbt`'s
  agent port to a non-loopback address. The observatory WebSocket binds
  externally by design and is unauthenticated: observers can read the journal
  and request fresh screenshots, though they cannot send keyboard or mouse
  input. Restrict network access to trusted observers.
- **No client reconnect/backoff loop:** A dropped TCP connection fails
  in-flight requests and reconnects lazily on the next call.
- **Env-var opt-in only:** There is no persisted setting or UI toggle yet.
- **Static display dimensions:** Display size is queried once at tool
  construction; resizing the display afterwards leaves the tool description
  stale until the tool is rebuilt.
- **Best-effort observability:** `qbt`'s journal is bounded and in-memory;
  events can be evicted or dropped and are lost on backend restart.
