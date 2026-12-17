# Cline SDK Changelog

## 0.2.3

- Local model management moved into the SDK. `@cline/core` exports `getLocalModelsStatus`, `LOCAL_RUNTIME_BACKENDS`, `startLocalModelPull` and `cancelLocalModelPull` for Ollama and LM Studio. `@cline/shared` exports `LOCAL_MODEL_CATALOG`, `evaluateLocalModelFit` and `getRecommendedLocalModel`. `@cline/core` now depends on `ollama`
- `@cline/shared/storage` adds a trusted-folder allow list: `isWorkspaceTrusted`, `trustWorkspace` and `resolveTrustedWorkspacesPath`. Trust applies to the exact folder, not its children. Folders inside Cline's own directories are always trusted
- The skills tool now lists each skill's description, and every skill's instructions start with a `<skill-root>` tag so the model can resolve the skill's relative paths. Before, only agent-plugin skills had it. Derived session titles skip the tag
- Compaction summaries keep structured tool results such as `run_commands` and `read_files` output. Before, the summarizer saw them as empty. Nested image payloads are left out
- Anthropic: the prompt cache now advances through tool loops. Before, every tool-result turn after the last user message was re-sent uncached
- Bedrock: the prompt-cache checkpoint now advances through tool results
- The Dify provider is vendored into `@cline/llms`, so installing it no longer pulls in `undici` 5.29.0 or `@fastify/busboy` 2.1.1. Dify requests and attachment uploads now use the caller's `fetch`
- Refreshed the bundled model catalog. Adds AMD Token Lab, Gnani AI, Kimchi Inference, Respan, SayGM, SubQ, Tencent Token Plan (International) and Token Harbor. Drops AI21 Labs, Clarifai, Jad AI and LLM Tech. GitHub Copilot now reads `COPILOT_GITHUB_TOKEN` instead of `GITHUB_TOKEN`. Base URLs change for Alibaba Token Plan (both regions) and Inference. Default models change for 90 providers. The Cline list drops `reflection/beam-free`, and ClinePass drops Muse Spark 1.3 Contributor

## 0.2.2

- Internal telemetry cleanup. Some telemetry helper exports were removed from `@cline/llms`, `@cline/shared` and `@cline/core`, and `@cline/llms` has fewer dependencies
- `writeGlobalSettings`, `setTelemetryOptOutGlobally` and `setAutoUpdateEnabledGlobally` no longer take an options argument
- Refreshed the bundled model catalog. It adds the `concentrate` and `primalabs` providers and changes the default model for 28 providers. OpenAI ids the upstream catalog now marks deprecated are no longer listed: `gpt-4o`, `gpt-4o-mini`, `gpt-4.1`, `gpt-4.1-mini`, `gpt-5`, `gpt-5-mini`, `gpt-5-nano`, `gpt-5-pro`, `gpt-5.1`, `gpt-5.3-codex`, `gpt-5.3-codex-spark`, `gpt-5.4-nano`, `gpt-image-2`, `o3` and `o3-pro`. `MiniMax-M3` is no longer listed on the MiniMax coding plans

## 0.2.1

- `read_files` results are no longer re-cut to the 8k tool-result cap on the way to the provider. They use the 50k file-content cap, so a read the tool reported in full arrives in full. Command, search, MCP and custom tool results keep the 8k cap, and an explicit tool-result cap still applies
- Models that need interleaved reasoning get a placeholder `reasoning_content` on assistant messages that have none. This fixes Reflection Beam's `400 Missing required parameter: 'messages[n].reasoning_content'` after compaction or a model switch. The fact is carried as `ModelInfo.metadata.interleavedReasoningField`
- The summarizer now states a preference to go without reasoning instead of disabling it outright. The gateway disables it only for models whose catalog entry advertises an off option. Before, uncatalogued models got `reasoning_effort: "none"`, which some endpoints reject, and compaction fell back to basic
- A custom model with saved overrides now has `reasoning` seeded into its capability list unless it sets `supportsReasoning: false`, so an explicit reasoning disable reaches the provider. Before, gpt-5.6 and gpt-6 chat-completions endpoints rejected every tool call
- The native OpenAI adapter fits the reasoning level to the model's advertised effort ladder, so `max` and Extra High are no longer sent verbatim to GPT-5.x and o-series models that reject them
- LiteLLM: the legacy `max_tokens` is no longer used as the input budget when `max_output_tokens` is set. Null limits are treated as missing
- The `cline` provider's bundled default is now the first bundled free model. `resolveClineDefaultModelId()` in `@cline/core` returns the first free model from the live recommended feed, then the bundled one, then `CLINE_DEFAULT_MODEL_ID`
- `CLINE_DEFAULT_MODEL_ID` is now `anthropic/claude-sonnet-5.5`, and the remaining hardcoded default-model literals use it. `@cline/shared` adds `ANTHROPIC_DEFAULT_MODEL_ID` for Anthropic's bare id format
- A running compaction can be stopped, and cancellations are counted in telemetry
- Session config and the hub RPC schema accept the `max` reasoning effort
- With tools and spawning enabled, core registers `ux_verifier`, which delegates an ordered checklist to a subagent through the host's `spawn_agent` executor. Disabling `spawn_agent` disables it too
- `createUxVerificationReportTool()` creates the opt-in `report_ux_verification` tool for structured reports with captions, pass/fail/blocked results and screenshot references
- `createPublishArtifactsTool({ publish })` creates the opt-in `publish_artifacts` tool. `createArtifactPublisher` from `@cline/core/cloud` publishes to cloud sessions through signed upload policies. Artifact IDs default to the source filename
- `McpToolDescriptor.annotations` carries a server's tool hints (`readOnlyHint` and friends) through the stdio and URL clients and the manager cache. `task.tool_used` telemetry gains `mode`
- `session.resume` starts a runtime for a saved session ID and reads history on the hub, instead of requiring `initialMessages`
- Cloud task creation accepts `initialMessage` to create and send in one call, and `localGit` to launch from a captured Git snapshot
- `HubCloudSessionClient.getArtifactDownloadUrl(sessionId, artifactId)` returns a signed URL without starting the sandbox
- Provider, model, MCP and MCP OAuth management are available as hub commands, with token authentication required for provider management
- The hub can return session history in bounded chunks and archived cloud history
- The hub validates caller accounts for cloud commands, and no longer re-sends a rejected Cline refresh token on every cloud poll
- Hub cloud requests no longer duplicate the API prefix
- Hub session handlers are retained when a session deletion fails
- Confirmed cloud handoff publication is exported from `@cline/core/cloud` for direct hosts
- `@cline/shared` adds `resolveClineAppUrl`, and the account response carries `dataPrivacyPath` for the web app's privacy settings page
- `@cline/ui` adds `SectionHeading`, `Banner`, `ItemCard`, `DetailList`, controlled `Dialog` components and a UX verification report carousel with screenshot downloads. Buttons, badges and switches are refreshed (loading and pending states, a small switch size), along with the colour tokens and a new `text-xxs` step
- Removed the `CLINE_CAPTURE_*` provider request capture, which wrote full request bodies to disk
- Every SDK package now includes its license file
- Refreshed the model catalog (6,457 → 7,621 models). Adds 94 providers from models.dev and drops Lilac and Tempr. The Cline recommended list adds Muse Ember. The Cline free list drops Reflection Beam, Laguna S 2.1 and Solar Mini 4, so the `cline` provider's bundled default is Nemotron 3.5 Super VL. ClinePass drops DeepSeek V4.1 Flash, Mimo V2.6 Flash, Mimo V2.6 Pro, MiniMax M3, Qwen3.7 Plus and Qwen3.7 Max. Default models change for 67 other providers, mostly to Kimi K3.1 Pro, Gemini 4 Neon (including the `gemini` and `vertex` providers) or DeepSeek V4.1 Flash 1017. Qwen models now report tiered families such as `qwen-plus` and `qwen-max`

## 0.2.0

- Starting a session that already has a run in progress now reattaches to the live session instead of replacing its runtime. Before, the original run kept going but couldn't be reached, and its transcript writes landed on a stale snapshot. A start that includes a prompt while a run is in progress is rejected
- The hub records every client that registered a capability for a session, including clients that join a task that's already running, and sends each request to the first one still connected. If none is left, the request fails quickly with a message the user can act on, instead of waiting forever
- A turn whose connection drops after the model has streamed only reasoning is now retried, and the partial reasoning is discarded. Turns with text, media or tool calls are still never retried
- Model requests retry at most 3 times after the first attempt (down from 5). Failed attempts are recorded in Langfuse traces, and cancelled requests are no longer reported as Langfuse errors
- AI SDK updated to `ai` 7.0.136 / `@ai-sdk/provider-utils` 5.0.58. `max` reasoning now reaches the provider: the gateway no longer turns it into `xhigh`, and Kimi K3 gets `max` for Extra High and Max. Empty Anthropic turns are still retried despite the new `anthropic.*` custom stream parts
- The `gemini` provider no longer sends native Google Search. On Gemini 3+, free-tier keys failed every turn with a 429 quota error, and on Gemini 2.x it dropped every Cline tool. Vertex keeps native search
- Auto-compaction no longer runs when the model's input limit is unknown. Manual and overflow-recovery compaction still work
- After the first compaction, the size estimate now uses the messages as they are actually sent, with tool results truncated. Before, it overestimated about 7x and compaction ran again every few tool calls
- Checkpoint diffs read file contents with a single `git cat-file --batch` process instead of up to two `git show` processes per file. Workspaces with many untracked files used to spawn thousands of git processes
- SSH remotes work behind a ProxyJump alias. The connect budget goes from 10s to 30s, the per-command limit to 60s, and tunnel readiness to 40s. When ssh exits mid-upload, its real error is reported instead of `EPIPE`, and a `LocalForward` on the alias no longer collides with the tunnel
- `ask_question` answers are framed so the model keeps going after a bare choice. Empty answers are rejected, and an answer with only an attachment counts as answered
- `run_commands` rejects an empty `commands` list with a tool error, and its schema now advertises `minItems: 1`
- On PowerShell, the `run_commands` description explains backtick escaping, single-quoting literal paths, preferring cmdlets over `cmd /c`, and confirming recursive deletes first
- Plugin commands run in the active session runtime and the hub. Plugin watches start working again when discovery directories appear
- Compiled binaries load embedded plugin and dashboard resources straight from the binary, and every declared SDK runtime export is packaged
- A configured `CLINE_PLUGIN_RUNTIME_DIR` is resolved to an absolute path
- When OpenRouter has no match for a Cline recommended model, its capabilities are filled in from the Vercel catalog
- Desktop cloud session orchestration moved into the hub. `session.list` reports `activeCloudCommands`, and the hub isn't replaced while cloud commands are still running
- Core adds conversation summaries and cloud continuation support
- Run stall telemetry: `agent.run-finished` and `agent.run-failed` carry stall signals from a new `RunHealthObserver`
- `@cline/ui` now ships with the SDK packages on the shared version. It adds a `Kbd` component and token chips for slash commands and file mentions in `AgentComposer`
- Refreshed the model catalog (7,041 → 6,457 models). Adds the Liquid Inference, Munito AI and Munito AI (EU) providers and drops CrofAI, iFlow and Llama. The Cline free list adds Reflection Beam, Nemotron 3.5 Lightning and Laguna S 2.1 and drops Mimo V2.6 Flash and Muse Spark 1.3 Contributor. ClinePass adds Kimi K3.1 Pro (now its default), MiniMax M3.1 Flash and DeepSeek V4.1 Flash 1017, and drops Mimo V2.5 and V2.5 Pro. Default models change for 56 other providers, mostly to Kimi K3.1 Pro, MiniMax M3.1 Flash or DeepSeek V4.1 Flash 1017

- Ending a session (VS Code task switch or New Task, hub session delete, host dispose) no longer lets its queued prompts run. Teardown aborts the in-flight turn, and the abort settling reset `aborting` and scheduled a queue drain while shutdown was still awaiting I/O, so a slow shutdown let a queued prompt start a new run in the dying session, whose events nobody received any more, and the persisted status ended `running`. Teardown now empties the queue, reports the removed entries in the `pending_prompts` event (`discarded`) and a `session.pending_prompts_discarded` telemetry event, rejects prompts sent while it is in progress, and persists its terminal status last (status writes are now serialized per session). A turn still preparing when teardown starts settles as aborted before reaching the model, a stopped one-shot session is no longer torn down a second time, and a turn that fails on its own during teardown still rejects to its caller. The Stop/Cancel button is `abort()` and is unchanged: the session stays alive and idle, its queue is kept and drained once the abort settles, and a steer wakes it. Teardown now also treats a turn that is still preparing its prompt as active: a session ended in that window is recorded `cancelled` (previously it kept the earlier turn's status, or left no row at all), a prompt sent in that window is queued instead of starting a second run, a prompt queued behind a session's initial turn now runs once that turn completes, and a `startSession` for an id whose teardown is still in progress waits for it. The session row's `prompt` is now the first user prompt as typed rather than the mention-enriched turn prompt
## 0.0.95

- OpenAI-compatible requests for GPT-6 models (`gpt-6-sol`, `gpt-6.1-sol`, `gpt-6-1-sol`, and later gpt-5 through gpt-9 ids) send `max_completion_tokens` instead of `max_tokens`, so OpenAI and Azure no longer reject them. Azure's `gpt-35-turbo` keeps `max_tokens`
- The hub daemon records which client started it (`CLINE_HUB_LAUNCHER_CLIENT`, `CLINE_HUB_LAUNCHER_VERSION`, `CLINE_HUB_LAUNCHER_TRANSPORT`) and publishes that as OTel resource attributes. SSH remote hubs report the local client with transport `ssh`. `@cline/shared` adds `withHubLauncherIdentity`, `claimHubLauncherIdentity` and `readHubLauncherIdentity`
- The telemetry self-check report includes `traces_exporter`
- Refreshed the model catalog (6,952 → 7,041 models). Adds the CommandCode and Reflection providers. The Cline recommended list leads with Claude Sonnet 5.5 again, so the `cline` provider's bundled default goes back to Claude Sonnet 5.5 from Gemini 4 Argon. Default models change for 302.AI (Gemini 4 Argon), Eden AI and Prime Inference (Muse Spark Open), CoreWeave (Reflection Beam 1.0), NanoGPT, Pioneer (Nemotron 3.5 Super VL), and Scaleway (DeepSeek V4.1 Flash). OpenCode Go keeps its `https://opencode.ai/inference/go/v1` base URL, now pinned, because models.dev moved its provider-level URL to an OpenAI-only path

## 0.0.94

- Plugins now run only in worker threads (the default, `CLINE_PLUGIN_MODE=worker`) or in the subprocess sandbox (`sandbox`). The `in_process` mode is removed, along with its silent fallback. A host that ships no `plugin-sandbox-bootstrap.js` fails every plugin load with `PluginBootstrapMissingError`, which names `CLINE_PLUGIN_BOOTSTRAP_PATH`, instead of quietly running plugins inside the hub. The hub daemon's uncaught error handlers are fatal again. The SSH remote hub ships no bootstrap yet, so it reports plugin tools as missing
- Provider errors that arrive after a model stream has started are retried up to 3 times, and the final failure is reported as an error in logs and Langfuse traces. Exhausted retries no longer also trigger the agent's whole-turn retry, so retry budgets don't multiply
- Model request failure logs include the provider's request id
- `setHubDaemonLauncher` lets an embedding host start the hub daemon through a bundled Cline CLI, and `ensureDetachedHubServer` gains a `beforeSpawn` hook that runs only when a new daemon actually starts. The standalone SSH remote helper entrypoint is removed: SSH remotes run the hub through the uploaded Cline CLI
- `NodeHubClient` accepts `resolveConnectionHeaders`, so a remote proxy's WebSocket upgrade can be authenticated with HTTP headers refreshed on every reconnect. It is threaded through `HubRuntimeHost` and `RemoteRuntimeHost`
- `AskQuestionExecutor` may return text and image blocks, so attachments sent with an answer reach the model
- New `buildTelemetrySelfcheckReport` export in `@cline/shared`
- The `cline` provider's bundled default (the first Cline recommended model) is now Gemini 4 Argon instead of Claude Sonnet 5.5, because the recommended list now leads with it
- Refreshed the model catalog (6,862 → 6,952 models). Adds the Boundless and Standard Compute providers, and SambaNova now comes from the catalog with MiniMax M3 as its default. The Cline recommended list adds Gemini 4 Argon and drops Grok 4.7, and the Cline free list replaces Step 5 Preview with Nemotron 3.5 Super VL. OpenCode Go no longer lists MiniMax M2.7. Default models change for Cortecs, CrossModel, Eden AI, Google Gemini, GitHub Copilot, Google Vertex AI, LLM Gateway, Ofox, OpenCode Go, and Prime Inference (Gemini 4 Argon), Fireworks AI, Nebius Token Factory, and Requesty (Muse Spark Open), CoreWeave, DigitalOcean, NanoGPT, and Nvidia (Nemotron 3.5 Super VL), Aixy and Neon (Claude Haiku 5.5), Agnes AI, Ambient, IteraCompute, Poe, Scaleway, and SenseNova

## 0.0.93

- Plugins load in-process through one registry per process instead of a node/bun subprocess, so the compiled CLI and its hub no longer need a runtime on PATH, and plugins can use the Bun global under the Bun-built hub. `CLINE_PLUGIN_MODE=sandbox` keeps the subprocess sandbox. The registry wraps import, setup, hooks, tools and commands with timeouts and error capture, and tracks each plugin's state (loading/ready/degraded/failed/disabled) with its last error. A failing plugin no longer silently drops its tools: `session.create` accepts a `plugins` policy and returns `pluginIssues`, later failures reach affected sessions as status notices, the hub answers `plugins.list`/`plugins.status`/`plugins.reload` and broadcasts `plugin.status_changed`, and the daemon marks a plugin failed instead of shutting down when an uncaught error comes from it. Each session gets its own copy of every plugin module, so plugins that keep per-session state at module level keep working
- Turning reasoning off now works on every provider, not just a fixed list. Models whose catalog entry has no off option are sent nothing and keep their default, and models without a `reasoning` capability are skipped. Gemini and Vertex send exact `thinkingBudget` values only to models that advertise a budget; level-only Gemini models get a thinking level instead (they rejected `thinkingBudget`). A request never carries both the portable reasoning option and a native provider control (`effort`, `thinking`, `thinkingConfig`, …); the native one wins
- The `cline` provider's default model is the first entry of the Cline recommended-models list, falling back to `anthropic/claude-sonnet-5.5`. `CLINE_DEFAULT_MODEL_ID` moves from Claude Sonnet 5 to Claude Sonnet 5.5, and the `openrouter` provider default is now `anthropic/claude-sonnet-5.5` too
- `estimateRequestInputTokens` and `createTokenEstimator` no longer bill base64 image payloads at the text rate. A ~90 KB screenshot counted as ~30k tokens, so a few images triggered auto compaction long before the transcript was near budget. Each image now adds a flat `ESTIMATED_TOKENS_PER_IMAGE` (1600). New `createImageAwareReplacer` export in `@cline/shared`
- Auto compaction uses the resolved model's context window. When the discovered catalog entry had no limit but the selected-model override did, compaction was handed the bare catalog entry and ran against the wrong budget
- Scheduled runs: queued runs are claimed correctly under `bun:sqlite`, which bound the store's named parameters as NULL so the desktop hub never claimed a queued run and it stayed pending with no error. Runs whose agent turn ends with a provider error (such as a retired model id) are now recorded as failed with the error message instead of succeeding silently, and the run report keeps usage and tool calls. Queued cron occurrences superseded by a newer occurrence of the same schedule are cancelled, so a backlog no longer replays every missed slot back to back
- Rule files that are symlinks are now loaded from config directories instead of skipped. Edits to a link's target are picked up on the next refresh or new session
- `resolveSkillsConfigSearchPaths` scans `.claude/skills`, so skills authored for Claude Code are visible to Cline
- The editor tool advertises `old_text` as a plain string. When the schema allowed null, some models sent null instead of the replacement text. Null is still accepted at runtime and treated as omitted
- Composio connectors: signed-in sessions register Composio's meta tools (search, manage connections, wait for connections, multi-execute), so the agent can find connector tools across toolkits, hand the user a Connect Link for an app that is not connected yet, and run what it found. Connector tools are discovered through meta search; saved desktop connection state no longer supplies model tools. Hosts can supply their own authentication through the new `connectorsRequest` option (`ConnectorsRequest` exported from `@cline/core`), which is also forwarded to scheduled sessions. `resolveComposioToolsStatePath` is renamed to `resolveComposioConnectionStatePath`
- The Cline cloud sign-in helpers in `@cline/core` accept an `AbortSignal`, so hosts can cancel a pending sign-in while it is polling
- Cloud session refreshes update open sessions with titles renamed on the web, and keep renames made locally while a refresh is in flight
- Refreshed the model catalog (6,572 → 6,862 models). Adds the AI/ML API, LowRouter, and Prime Inference providers. models.dev no longer lists v0, so the `v0` provider ships with only its default model, `v0-1.5-md`. OpenCode Go's base URL moves from `https://opencode.ai/zen/go/v1` to `https://opencode.ai/inference/go/v1`. The Cline free list adds Step 5 Preview. Default models change for 302.AI, CrossModel, Cortecs, DigitalOcean, NEAR AI Cloud, and Ofox (Claude Haiku 5.5), DevPass (LLM Gateway), LLM Gateway, and Meta (Muse Wonder 1.0), Aixy (GPT-6.1 Sol), CloudFerro Sherlock and Moark (GLM 5.3), Ambient, NanoGPT, Neuralwatt, and Novita AI

## 0.0.92

- The AI SDK moves together to one release line: `ai` 7.0.120 and every `@ai-sdk/*` package on `@ai-sdk/provider-utils` 5.0.50 (previously `ai` 7.0.79 with packages bumped one by one). Turning reasoning off no longer sends `reasoning.effort: "none"` to OpenAI models that can't turn it off, such as GPT-6 Astra and GPT-6.1 Sol (GPT-6 Astra answered with a 400, for example from commit message generation); GPT-5.x and GPT-6 Sol/Luna still get `"none"`. Turning reasoning off also no longer sends `thinking: {type: "disabled"}` to Claude models that can't turn thinking off, such as Claude Fable 5 and Opus 5.5 (they answered with `"thinking.type.disabled" is not supported for this model`); other Claude models still get `disabled`
- Stdio MCP clients handle EPIPE when a server exits before reading all of its input. Previously that raised an uncaught exception on the host process. The SAP AI Core provider also no longer installs winston's process-wide `uncaughtException` handler, which called `process.exit(1)` three seconds after any uncaught error
- The legacy provider-settings migration no longer adds an empty `sapaicore` entry to `providers.json`. It used to do this for every migrated user, because the extension writes `sapAiCoreUseOrchestrationMode` as a default
- `@cline/core` exports `parseMcpHeaders`, used by the CLI's `mcp add` wizard to keep `--header` values
- Refreshed the model catalog. Adds Claude Haiku 5.5. Default models change for Google Vertex AI (Claude Sonnet 5.5 → Claude Haiku 5.5), Cortecs, DevPass (LLM Gateway), Eden AI, GitHub Copilot, LLM Gateway, NanoGPT, OpenCode Go, Requesty, and Vivgrid (most now Claude Haiku 5.5)

## 0.0.91

- Responses that end with a missing or unrecognized finish reason are no longer treated as successful completions. `AgentModelFinishReason` gains `unknown` (the AI SDK adapter maps unified `other` and missing reasons to it instead of `stop`). Without tool activity, the agent keeps the partial response and continues once with a hidden user message; a second unknown finish fails the run. Queued user messages are now consumed at every request boundary, including the first iteration
- Stdio MCP servers get a 10s default initialize budget (was 3s). `npx`/`uvx` launchers through cmd.exe on Windows routinely took 3-6s and were silently dropped from the session. An explicit `timeout` still overrides it
- The Anthropic provider sends the server-side refusal `fallbacks` option only to `api.anthropic.com`. Custom endpoints such as Azure AI Foundry rejected it with a 400. New `isOfficialAnthropicEndpoint` helper
- The portable reasoning level for the `cline` and `openai-compatible` adapters snaps to the model's advertised effort levels. Kimi K3 (low/high/max) was sent `medium` and `minimal`, which it rejects
- OpenAI-compatible providers (generic, `vercel-ai-gateway`, user-defined ids) write `providerOptions` under the camelCase alias only, which stops the per-chunk `providerOptions key 'openai-compatible'` deprecation warning from `@ai-sdk/openai-compatible`
- New `apiKeyOptional` provider fact (`GatewayProviderMetadata.apiKeyOptional`, `resolveProviderApiKeyOptional`, `ProviderListItem.auth.apiKeyOptional`), declared on openai-compatible, ollama, lmstudio, litellm, vertex, bedrock, and user-added endpoints from `providers.json`/`models.json`
- Rules: new `listEnabledRulesFromRecords` / `loadRulesForSystemPromptFromRecords` exports. The combined user-instruction service now orders rules by name, matching the single-workspace path
- Opt-in Langfuse tracing for BYOK providers (`CLINE_LANGFUSE_ALL_PROVIDERS`), plus operator tags, metadata and environment via `CLINE_LANGFUSE_TAGS`, `CLINE_LANGFUSE_METADATA`, `LANGFUSE_TRACING_ENVIRONMENT`
- Hook discovery telemetry handles Windows path separators
- Refreshed the model catalog. The Cline free list adds Solar Mini 4 and drops DeepSeek V4.1 Flash and space-bunny-alpha. Adds the Engy provider. Default models change for AKI.IO, Blue Claw, CoralBricks, CrossModel (GPT-6.1 Sol), DevPass, LLM Gateway, Mistral, NanoGPT, Requesty (Mistral Large 4), Neon (Claude Opus 5.5), Subconscious, and The Grid AI

## 0.0.90

- Agent teams no longer slow down as a session runs or while a teammate is streaming. Every streamed chunk and 2-second heartbeat used to re-save the whole team state, including every finished teammate's full transcript (one local `teams.db` reached 1.66 GB, with a single run row rewritten ~339k times). Stream chunks and heartbeats now go to live UIs only and are never persisted, only changed entities are written (batched into one transaction every ~300 ms), run records keep a summary instead of the transcript, and `team_events` is capped per team (2000 rows, 30 days). SQLite team storage moves to schema v2 with a one-time migration that compacts existing data; `SqliteTeamStore.vacuum()` returns the freed space when called explicitly. Failed team writes are retried instead of dropped
- Standalone provider requests made outside a session (such as commit message generation) can now resolve Cline surface headers. `sessionId` is optional in `resolveProviderRequestHeaders`, and `X-Task-ID` is omitted rather than sent empty
- Refreshed the model catalog. Default models change for DigitalOcean (GPT-6.1 Sol), GMI Cloud (Qwen 3.8 Flash), NanoGPT (Pareto 26.10 Preview), Nvidia (DeepSeek V4.1 Flash), and Ofox (GPT-6.1 Sol)

## 0.0.89

- Oversized MCP and Composio tool results can now be recovered in full. Core caches the oversized output in a per-session in-memory cache and sends the model a bounded preview plus a `cline://cache/...` URI that `read_files` can page through by line range. Custom tools can opt in with `resultPolicy: "cache-oversized"` on `createTool`. Entries expire after five model iterations without a read, the cache is capped at 16 MiB per session, and original output stays in history and tool events
- Custom providers from `providers.json`/`models.json` now run on the agent path. They appeared in pickers but failed with `Unknown or disabled provider "<id>"`, because `createAgentModelFromConfig` only registered builtin providers with the gateway. `@cline/llms` now exports `resolveGatewayProviderRegistration(Sync)`
- Provider settings saves are more robust. Settings still save when model discovery fails, mutations are serialized, a failed catalog write restores the previous settings, and persistence errors propagate to the caller (`saveLocalProviderSettings` is now async). Model source requests are authenticated, and source catalogs refresh when credentials or endpoints change
- Refreshed the model catalog. The Cline recommended list adds GPT-6.1 Sol and drops the Pixel Canary stealth model. Default models change for 302.AI (Claude Sonnet 5.5), NanoGPT (Ling 3.1 Flash), Vivgrid (GPT-6.1 Sol), and Vultr (MiMo V2.6 Flash RL). Vultr's model ids were renamed upstream (for example `zai-org/GLM-5.2-FP8` is now `glm-5.2`), so a pinned Vultr model may need to be re-selected

## 0.0.88

- Direct Anthropic requests now ask the Claude API for its recommended server-side refusal fallback (`anthropic.fallbacks: "default"`), and OpenRouter and Cline requests for Anthropic models set `provider.allow_fallbacks` so a request can fail over to another upstream provider instead of failing outright
- A Stop issued while a turn is still being prepared is no longer dropped. The agent runtime ignores `abort()` with no run in flight, so a Stop that landed between `runTurn()` entry and the run start (session persistence, the git metadata refresh, credential sync) was lost and the turn kept running while the host showed it as stopped. `LocalRuntimeHost` now re-sends the abort once the run exists, and clears a leftover between-turns abort flag when a new turn starts so it can't cancel the next prompt
- Content-filtered turns are no longer reported as empty responses. `content-filter` is a new `AgentModelFinishReason`, mapped by both the AI SDK and ApiHandler adapters (including the compat round trip); the run fails with a message saying the response was blocked by a content filter and suggesting a rephrase, and the run-failed `sdk.error` event carries the turn's finish reason
- Resuming an existing session works again. 0.0.87 added a duplicate-start guard that rejected starting an existing session ID with "session already exists", which blocked desktop and TUI resume; the guard is reverted, and the cloud controller keeps initial thinking and reasoning-effort preferences in session metadata instead
- `NodeHubClient` registers `{ version, pid }` metadata (version defaults to the `@cline/core` version, overridable with `clientVersion`). `hub.client.registered` includes it, and the Cline Hub web app shows it for connected clients and in join/leave events
- `@ai-sdk/amazon-bedrock` moves to `^5.0.98`, so Nova 2 Lite with high reasoning effort no longer returns a 400
- Refreshed the model catalog. GPT-6.1 Sol becomes the default model for OpenAI, OpenRouter, GitHub Copilot, Cortecs, Eden AI, Kilo Gateway, both LLM Gateway providers, NanoGPT, OpenCode Zen, and Requesty. Vercel AI Gateway moves to Ling 3.1 Flash, Tempr Gateway to MiMo V2.6 Flash, CrossModel and Ofox to Claude Sonnet 5.5, Pioneer to GLiNER 2.5 Decide, and Scaleway to Qwen 3.8 27B. New models include Grok 4.7 on Bedrock, DeepSeek V4.1 Flash on Nebius, and Qwen 3.8 27B on Cerebras and Groq; the Claude Opus 4 variants are dropped

## 0.0.87

- The hub now starts reliably on Windows machines with a system proxy. Bun's fetch sends loopback requests through `HTTP(S)_PROXY` with no localhost bypass, so on machines that export those variables (Clash, v2ray, corporate proxies) every hub discovery probe went to the proxy, the healthy daemon looked unreachable, and startup failed with "No compatible hub runtime is available". New `ensureLoopbackProxyBypass()` adds the loopback addresses to `NO_PROXY`/`no_proxy` whenever a proxy variable is set, and the hub client calls it before every probe, drain, and shutdown request. Compiled Bun entry detection also recognizes the Windows `B:\~BUN\` embedded path, so Windows daemons are spawned with the `--cline-hub-daemon` marker instead of a dead entry path
- The hub daemon log now records one line per socket close with the close code and reason, whether the heartbeat sweep dropped it for a missed pong, and whether the server was already shutting down. When the daemon dies with `EADDRINUSE`, `hub.daemon.startup` telemetry and the daemon log now say what holds the port (PID, command line, whether the instance lock was held, and whether the occupant answers the hub health probe)
- Token usage no longer counts reasoning tokens twice. Providers report reasoning tokens as a subset of `outputTokens`, but `normalizeUsage()` returned the raw total alongside `reasoningTokenCount`, so session totals and telemetry counted them in both. `outputTokens` now excludes reasoning tokens, including for the AI SDK v4 `outputTokens.reasoning` shape. Cost is still computed from the full total, since reasoning is billed at the output rate
- Gateway models on providers that mix endpoints keep their per-model `apiProtocol` (responses, messages, gemini, or chat/completions). Configured models replace catalog entries and dropped the field, so those models fell back to the provider-wide default API
- Bedrock fixes. Bare OpenAI GPT-6 and GPT-5.6 ids now route through inference profiles like Claude, Nova, and DeepSeek already did, since Bedrock only serves them that way; `gpt-oss` stays on-demand, and India regions (`ap-south-1`, `ap-south-2`) now resolve the `in.` geo profile. `@ai-sdk/amazon-bedrock` moves to `^5.0.96`: OpenAI models behind inference profiles get `reasoning.effort` instead of the rejected `reasoningConfig`, and models the adapter can't classify (application inference-profile ARNs, Nova Micro) no longer receive a reasoning config that Bedrock rejects with "Extra inputs are not permitted"
- Provider-settings migration now treats a bare legacy `awsProfile` (set with neither `awsAuthentication: "profile"` nor `awsUseProfile`) as Bedrock profile auth, instead of writing a Bedrock entry with no profile
- The yolo-mode system prompt no longer includes the plan/act mode instructions, since yolo sessions don't use that workflow. Plan and act prompts are unchanged
- Cron (`.cline/cron/*.md`) and task (`*.task.md`) specs saved as UTF-8 with BOM, as Windows Notepad does, now parse. Before, the BOM hid the opening frontmatter fence and the spec was rejected
- The fallback code search now includes PHP sources and templates (`php`, `phtml`, `inc`, `twig`), so Laravel and other PHP projects show up in `search_codebase`. Composer's `vendor` directory is excluded from search and the workspace file index, matching `node_modules`
- `LocalRuntimeHost.updateSession` returns the persisted metadata and refreshes the active session's in-memory metadata after an update, including a title change, so hosts no longer read stale metadata until the session is reloaded
- The `./cloud` export gains shared cloud handoff support (moving a local session to a cloud agent and back) and persistent cloud workspaces that can be suspended and resumed. Saved reasoning settings survive a runtime restart and a resume, and automatic Git backups only run for ephemeral sandboxes
- Refreshed the model catalog: 209 to 211 providers and 6,386 to 6,447 models. New providers are `bee` (Bee by HEOSSI) and `pareto` (Pareto Inference, reads `PARETO_API_KEY`). The Cline recommended list adds Claude Sonnet 5.5, Claude Opus 5.5, and the `stealth/pixel-canary` stealth model, and drops Claude Opus 5

## 0.0.86

- A text-only turn truncated at the output-token limit now gets one compact-and-retry attempt per run before the existing nudge-and-retry recovery. Local OpenAI-compatible servers (llama.cpp, Ollama, LM Studio) cap generation at whatever context remains regardless of the requested output budget, so long sessions died mid-answer even with sensible limits. The runtime now routes that finish through the same forced-compaction path `prepareTurn` uses for context-window overflow; if compaction has nothing to remove or the retry truncates again, the loop's nudge-and-retry takes over and the original max-tokens error still surfaces with the partial answer persisted. Turns that produced tool calls, or provider-executed tool activity, are never replayed. A new `task.max_tokens_recovery` lifecycle event (`started`, `retried`, `failed`) measures how often it helps
- Hub startup failures now say why. `ensureCompatibleLocalHubUrl` swallowed the error from `ensureDetachedHubServer`, so every failure read as "No compatible hub runtime is available"; the cause is now appended to that message and attached as `cause`, and the daemon reports its own startup failure (`hub.daemon.startup`) before flushing telemetry. The wait for a freshly spawned hub also goes from 8 to 15 seconds for every client, because the first launch after an install or update regularly takes 8 to 13 seconds on Windows while the new binary is scanned
- Session renames made through the hub now persist. `HubRuntimeHost.updateSession` folded the new title into `metadata.title`, but the persistence layer only treats an explicit `title` as a rename, so the name reverted on relaunch, and wholesale metadata replacement dropped other keys such as pinned state. `session.update` now carries `prompt` and `title` as their own fields and leaves untouched metadata alone
- Errors shown in a session now survive navigation and resume. Terminal failures, including those recorded after retries are exhausted, are persisted as display-only history entries that hosts render when a session is reopened, and those entries are excluded from compaction and from what the model sees
- Plugin slash commands are now a shared core service. `createPluginCommandService` in `@cline/core` owns plugin command discovery, loading, name and result normalization, and execution, and both the CLI and the desktop sidecar consume it. A plugin that fails to load (an invalid manifest, a sandbox startup timeout) no longer rejects the service: the failure is logged, the empty command set is cached for the current plugin set, and the load is retried after 30 seconds instead of spawning a sandbox on every prompt. Handler exceptions still propagate
- Model lists for endpoint-owned providers now report failures instead of returning an empty list. For private-catalog providers (LiteLLM, Baseten, Hicap, Poolside) and providers backed by a `modelsSourceUrl` (Ollama, LM Studio), an unreachable host, TLS rejection, or bad key now propagates from `getLocalProviderModels` when the caller asks for errors, so hosts can show the cause rather than "no models". The hub guards its initial model load so a failing default provider no longer aborts peer setup
- Aborting a request now takes effect during the empty-response backoff. The retry middleware slept through its backoff without watching the `AbortSignal` and then re-dialed with an already-aborted signal, so cancellation surfaced up to one backoff late. `createGatewayApiHandlerAsync` also ignored `setAbortSignal()` because it captured the signal at construction; it now reads the live one like the sync handler
- The yolo-mode system prompt replaces the vague "always show your planning process" rule with concrete output guidance: keep plans to one short paragraph, act once the next step is clear, put code and edit payloads in tool arguments rather than drafting them in text, skip preambles for routine tool calls, and resolve repeated uncertainty with a focused check instead of more speculation
- New built-in provider `aiand` (ai&), an OpenAI-compatible endpoint serving open-weight models from Japan. It reads `AIAND_API_KEY` and defaults to `zai-org/glm-5.3`
- Streaming transcription in `@cline/llms` now covers native OpenAI (`gpt-realtime-whisper` with a transcription-bound client secret), Vercel AI Gateway, and ElevenLabs, exposed through the new `getBuiltinStreamingTranscriptionModels`. Gateway and OpenAI-compatible batch transcription use AI SDK transcription with retries, cancellation, and `providerOptions`, detect the audio format from the bytes, and return `segments` and `warnings` alongside the text. Voice model discovery validates audio-to-text capability and keeps realtime-only models separate
- `@cline/core` has a new `./cloud` subpath export with the shared cloud session runtime (API client, controller, snapshots, state) that hosts previously each implemented. The cron spec watcher also resolves its directory with `realpathSync.native` before watching, avoiding a fatal libuv assertion on Windows when the path contains a short-name segment like `RUNNER~1`
- `@cline/shared` exports `toPosixSeparators`, replacing four copies of the same helper across core and the VS Code extension. No behavior change
- Refreshed the model catalog: still 209 providers, 6,237 to 6,386 models. The bundled Cline catalog drops `z-ai/glm-5.3-flash`, `cline-free/solar-pro4`, and `poolside/laguna-s-2.1:free`, and adds `cline-free/mimo-v2.6-flash`. The resolved default model changes for 19 providers that do not pin one in `builtins.ts`: 11 land on Claude Opus 5.5 (Cortecs, CrossModel, DigitalOcean, Eden AI, GitHub Copilot, both LLM Gateway providers, Ofox, Requesty, Vertex, Vivgrid), both StepFun providers move to Step 5 Preview, Above to MiMo V2.6 Flash, Fireworks to Ember-1, Kenari to DeepSeek V4.1 Flash, NanoGPT to Aion 3.5, OpenCode Go to Space Bunny Free, and Pioneer to GLiNER 2.5 Multi. If you use one of those providers without pinning a model, expect a different default
- The executor returned by `createShellExecutor` rejects with `CommandSpawnError` when the shell process itself cannot be started, carrying the operating system error code (`ENOENT` when the shell is not on PATH); the message is unchanged, so hosts can tell a missing shell from a failed command without parsing it. Signal/no-code termination rejects with `CommandTerminationError` instead of inventing exit code 1. These are not the only possible executor rejections. The public `run_commands` tool catches executor failures and returns `success: false`, retaining captured output for exit and termination errors

## 0.0.85

- A turn that hits the model's output-token limit without producing a usable tool call is now retried instead of failing the run. Reasoning or a large response could consume the whole output allowance before the agent acted, and a single `max-tokens` finish ended the run with the output-token-limit error. The runtime now retries up to three consecutive times, appending a reminder to respond concisely and split large work across tool calls; the counter resets on tool-call progress and at the start of each run, and exhaustion still fails with the existing error. Empty max-tokens responses — turns that spent the allowance with no visible output — take the same recovery path, and `turn-finished` is emitted before each recovery iteration so iteration events stay paired
- The default output allowance now scales with the model. When neither a request limit nor a caller default is supplied and the model advertises an output limit, the gateway uses `max(32000, floor(maxOutputTokens * 0.3))` instead of a flat 32,000. The fraction can only raise the default, never lower it, so it changes nothing below roughly a 106,667-token model limit (a 128,000-token model goes from 32,000 to 38,400); the model-output and remaining-context clamps and the reasoning-budget floor still apply, and explicit request limits and caller defaults are handled as before. Longer permitted responses can raise per-turn cost and latency on large-output models
- Refreshed the model catalog: still 209 providers, 6,188 to 6,237 models. The Cline Pass tier gains `cline-pass/mimo-v2.6-flash` and `cline-pass/mimo-v2.6-pro`. The resolved default model changes for 10 providers that do not pin one in `builtins.ts` — six land on MiMo V2.6 Flash (Xiaomi and its three token plans, Empirio Labs, NanoGPT), Eden AI moves to Grok 4.7, CoreWeave to DeepSeek V4.1 Flash, CoralBricks to DeepSeek V4.1 Flash Fast, and Tempr from Claude Fable 5.1 to Gemini 3.8 Flash. If you use one of those providers without pinning a model, expect a different default
- A nested PowerShell wrapper that names a bare executable of the configured shell's edition now runs the host's configured shell path instead of the bare name from the command text. Hosts resolve pwsh by probing its install locations because it is often not on PATH, so the bare name could fail as not found on zip and portable installs, or run a different pwsh than the one the tool description names. An explicit path in the wrapper is honored as written and a cross-edition wrapper still takes the requested name

## 0.0.84

- The compaction summarizer now uses the session's current credentials and model. `createContextCompactionPrepareTurn` captured `config.providerConfig` once at session creation, and that object carried the OAuth access token resolved at session start; `syncOAuthCredentials` and `updateConnection` later refreshed `session.config`, but the compaction closure kept the original reference. The main agent loop rebuilds its model per turn and always had a fresh token, while the summarizer kept sending the expired one — and compaction fires deep into a session, exactly when that token is most likely to have rotated. The resulting 401 was swallowed by the basic-compaction fallback, so users silently got truncation instead of a summary, and a mid-session model switch left the summarizer on the original model. The summarizer's provider config is now resolved per turn with the same precedence as `createAgentModelFromConfig`, so hosts passing their live `session.config` pick up refreshes with no changes; callers that pass no `apiKey` fall back to `providerConfig.apiKey` as before
- Concurrent feature-flag polls for the same account now share one in-flight request. The cache was marked fresh before its network request finished, so a caller that raced the initial poll returned immediately with the default value — a flag that was actually enabled read as disabled until something triggered a later refresh. Failures now propagate so a subsequent call can retry, and switching accounts does not wait on the previous account's request
- Run-start hooks can now inject context. `beforeRun` returns a new `AgentRunStartResult` carrying an `appendContext` channel alongside `stop`/`reason` — `AgentStopControl` stays assignable, so existing implementors compile unchanged — and the runtime injects what it collects as a single `<hook_context source="RunStart">` message placed after the run's input messages, so the model sees it on the run's first request. A resumed session seeded with a trailing unresolved `tool_use` gets the block immediately before that call instead, keeping the `tool_use`/`tool_result` pair adjacent, and a stopping hook's context is never injected. At the hook-file and subprocess layers, `agent_start` and `agent_resume` had always spawned detached with stdio ignored, discarding both `contextModification` and `cancel` outright; honoring them is now available behind a new `blockingRunStartHooks` option that defaults to today's fire-and-forget, since blocking by default would silently stall every run start for hosts whose existing scripts linger. With the flag on, a blocking run-start hook that backgrounds a child settles after a post-exit grace period and drops its stdio pipes, so a lingering grandchild can no longer hang the run — hook authors should give backgrounded children their own stdio. A new `hooks.detached_runtime` event reports each detached hook once, including a censored sample for hooks still running after a 30-second observation window
- On Windows, a program planted in the workspace can no longer run in place of the real one. libuv resolves a bare program name (`rg`, `git`, `powershell`, anything the model names) by searching the child's working directory before PATH, and Cline spawns those with the user's repo as cwd, so opening a repo containing an `rg.exe` executed it during file indexing, before any approval. New `disableCurrentDirectoryExecutableSearch()` in `@cline/shared` sets Windows' documented `NoDefaultCurrentDirectoryInExePath` opt-out, which libuv, Bun 1.4+, cmd.exe and the C runtime all honor, so one call at process startup covers every spawn and every child. Embedders hosting `@cline/core` in their own Windows process should call it before anything spawns; the Cline CLI, desktop sidecar, VS Code extension and JetBrains core do
- Compaction now triggers on the provider's reported input-token count, not just a character estimate. The trigger compared a ~3 chars/token estimate against the model's input budget, so dense content — disassembly, image dumps, minified sources — could reach the real context ceiling while the estimate stayed under the threshold and compaction never fired; affected runs filled the window and had their turns squeezed down to a handful of output tokens. The runtime now records the provider-reported input-token count for each request and threads it to the prepare-turn pipeline as `previousRequestInputTokens`, and the trigger uses `max(estimate, actual)`, keeping the estimate as a floor so the very first oversized turn is still caught before any usage has been reported. The default summarizer output budget also goes from 4096 to 8192, since a model that reasons by default can spend a tight budget on thinking and return no summary text at all
- Subagent tool calls now run concurrently by default. `spawn_agent` and configured `subagent_<name>` tools opt into a new `executionMode` that `createTool` preserves and the agent runtime honors, so adjacent parallel calls execute together while sequential tools remain ordering boundaries; unmarked tools keep using the parent's execution setting. Preparation, hooks, and approvals still run sequentially and complete before execution begins, and the parent still waits for every tool result before its next model turn
- Configured subagents no longer inherit the parent session's tool approval policies and approval callback for their own tool calls, which aligns them with generic `spawn_agent` children and teammates. With manual approvals enabled, a configured child prompted for its own tool calls after the parent had already approved the delegation — and once siblings could run concurrently, multiple children reaching the one-shot terminal approval handler on the same stdin meant a single `y` could approve several pending operations. The parent's approval policy still governs the `subagent_<name>` delegation call itself, and configured tool allowlists and disabled-tool filtering are preserved
- Deleting a session that exists only as an on-disk manifest now actually removes it. History listing can recover a session from its manifest when the session index row is missing, but deletion checked only the index, so the request completed while the manifest survived and the next history refresh showed the session again. Shared session persistence — the path VS Code, JetBrains, and the CLI all use — now deletes valid manifest-backed sessions without rebuilding their missing index rows first, accepting only matching, path-safe session IDs and removing only the canonical session directory under the current Cline data root
- `@cline/shared` now exposes rules-path resolvers so hosts stop hardcoding one layout. `resolveWorkspaceRulesConfigPaths()` returns both supported workspace rule layouts (`.clinerules` and `.cline/rules`), and `resolveGlobalRulesConfigPaths()` returns every global rules location — now including OneDrive Known-Folder-Move Documents candidates, so global rules the VS Code extension created in a redirected Documents folder are finally found by the resolver the desktop app and CLI use
- A queued prompt can now be steered to the head of the queue atomically. Core gained a pending-prompt steering path wired through the runtime host and the hub's session handlers, so a client promoting the current queue head cannot race a turn that is already draining, and stale replies are rejected rather than applied late
- Requests to the Cline recommended-models endpoint now carry the client type, so recommendations can differ by client. `@cline/shared` exports a client-identity helper and `@cline/llms` a matching header builder
- Composio connectors, gated behind the account-scoped `CLINE_COMPOSIO_BETA` feature flag. A new core tools extension registers and executes connector tools through the authenticated Cline API, with the backend owning the Composio project key and scoping connections to the signed-in Cline account. Missing identity or flag configuration denies access, internal email domains do not bypass the gate, and disconnect stays available for cleanup after access is removed. The runtime OAuth token manager also gained a cross-process refresh lock
- `afterModel` hooks now receive the `requestId` of the model call that produced the turn, and core can emit a conversation-linked Git snapshot telemetry event, so a model request can be correlated with the repository state it ran against
- Traces no longer lose Langfuse user and session attribution. A dedicated span processor preserves those attributes through the OTLP pipeline
- Login-shell PATH probing gets a larger budget, from 2 seconds to 5 seconds per shell. nvm-style profiles regularly need more than 2 seconds on older machines, and a failed probe cascades into missing runtimes for everything the host spawns afterwards
- The hub client and run handlers now keep cloud-run state coherent across delayed snapshots and teardown: a settled run is not reopened by late-arriving running metadata regardless of publication order, while genuine queued submissions still restore live running state after prompt deduplication
- `agent-ask-question` in `@cline/ui` submits a single-choice question as soon as an option is picked, instead of requiring a separate Submit step, and gains a free-text input for answers the model did not offer. Multiple-choice questions keep the explicit Submit flow
- CoreWeave replaces the Weights & Biases branding, description, and docs link on the `wandb` provider. The persisted provider ID and stored credentials are unchanged, so existing configurations keep working
- Refreshed the model catalog, from 203 to 209 providers and 6,079 to 6,188 models. Kimi For Coding splits into separate kimi.com and kimi.ai providers, replacing the single `kimi-for-coding` entry; `standardcompute` is gone; and AI21 Labs, ainetcafe, Inco, OCI Generative AI, Tempr, and Vispark are new. The resolved default model also changes for 29 providers that do not pin one in `builtins.ts` — eight land on DeepSeek V4.1 Flash (Alibaba CN and its token plan, Nebius, Neuralwatt, SCNet, Synthetic, TensorX, Vancine) and six on GLM 5.3 Flash or FlashX (iteracompute, Privatemode AI, SiliconFlow, Volcengine, ZenMux, Zhipu AI), while GitHub Copilot moves from GPT-6 Astra to Grok 4.7 and StepFun to Step 5 Preview. If you use one of those providers without pinning a model, expect a different default

## 0.0.83

- Hub-managed Agent Plugins. Packages under `~/.agents/plugins/*` on the hub host are discovered and validated from their root `plugin.json`; valid skills under `skills/` are exposed through the skills tool as `plugin-name:skill-name`, and stdio, Streamable HTTP, and legacy SSE servers from `mcp.json` are started without touching `cline_mcp_settings.json`. Workspace `.agents/plugins` directories are deliberately not scanned, so opening a repo cannot implicitly start repo-controlled MCP servers; extra roots require an explicit `agentPluginPaths`. Enablement lives in hub settings keyed by manifest name and publishes `settings.changed`, so clients no longer need their own loader or enablement store. Two bugs fixed along the way: `settings.toggle({type: "skills"})` wrote a `disabled` key into a plugin skill's SKILL.md frontmatter, which the strict Agent Skills parser then rejected so the skill silently vanished until hand-edited; and `InMemoryMcpManager.dispose()` aborted on the first `disconnect()` rejection, leaking every remaining server's process
- A model turn that dies mid-stream with a transient provider error is now retried up to 3 times with exponential backoff instead of failing the whole run — a single forwarded 429 previously aborted the run outright. Retryability is read from the AI SDK's typed signals, and a turn is never retried once it has streamed any text, reasoning, media, or tool call, so nothing is duplicated. Model calls also now allow 5 SDK-level retries for request-start 429/5xx/network failures, up from 2
- Streaming is no longer throttled by hook forwarding. The hub proxied every runtime event to client-contributed `onEvent` hooks as a capability round trip carrying the full session snapshot, with the agent loop awaiting it — so each streamed token cost a few hundred KB of serialization, a persisted row, and a blocking IPC hop. Per-chunk text, reasoning, and tool-update deltas are no longer forwarded to remote `onEvent` hooks; every other event still reaches hooks unchanged. The hub event log also moved to `synchronous = NORMAL`, dropping one fsync per appended delta
- Checkpoints no longer re-hash unchanged untracked files on every turn. Each turn built a throwaway git index, so git re-read every untracked file before each model call — with multi-GB untracked data in the workspace this blocked every message for seconds to minutes. A persistent per-session snapshot index lets git's stat cache skip unchanged files, so from the second turn a snapshot costs about one git process. Snapshot contents are byte-identical to before. A corrupt index now heals with one rebuild-and-retry that also clears a stale `index.lock`, where previously a git process killed mid-add degraded that session to HEAD-only checkpoints permanently
- `run_commands` no longer hangs when a command backgrounds a child. The executor settled on the child's `close` event, which waits for the stdio pipes to drain; a backgrounded process (`cmd &`, `nohup`) holds the inherited write-ends open, so a finished command hung until the timeout killed the whole process tree. It now also settles on `exit` after a one-second grace period, reporting the exit code and the output collected so far
- `apply_patch` "Add File" against a path that already exists is now rejected instead of silently overwriting it. Only UPDATE and DELETE targets were pre-loaded, so the parser's "File already exists" guard never saw ADD targets and the patch destroyed the file's contents with no error and no diff of what was lost
- Nested PowerShell invocations are now unwrapped instead of being double-parsed. Command text is fed to PowerShell through a stdin bootstrap that the outer shell parses as PowerShell source, so a command written as `powershell -Command "... $_ ..."` had its argument interpolated before the nested shell ran — pipelines using `$_` emitted one error per enumerated item, an error flood that looked like a hang, while the child still exited 0. Unwrapping is applied only when it is semantics-preserving: same PowerShell edition, `-NoProfile`, and an entirely quoted `-Command` tail; everything else passes through byte-identical
- The `run_commands` tool description now names the actual PowerShell edition in use — `Windows PowerShell (powershell.exe)` versus `PowerShell (pwsh.exe)` or `PowerShell (pwsh)` — quotes its guidance against the resolved executable, and tells the model to write commands directly rather than wrapping them in another `-Command` or `/c` invocation. It also no longer claims "in Windows environment" when `pwsh` is the configured shell on macOS or Linux
- No file index is built when the workspace root is the home directory or a filesystem root. Running from `$HOME` and typing an `@` mention listed every file under home and re-ranked the whole index on each keystroke, driving the process to many GB of RSS until it was OOM-killed. Paths are canonicalized first so symlinked or differently-cased spellings still hit the guard
- Credential fields are now stripped of Unicode control and format characters and surrounding whitespace before being saved. A key pasted with an invisible character (BOM, zero-width space, bidi mark) was stored corrupted and the provider returned a 401 indistinguishable from a genuinely wrong key, while masked rendering hid the corruption
- The `editor` tool's error for a null `old_text` now names the file, says whether the parameter was null or omitted, and spells out the recovery. Models that fill optional parameters with null hit a terse "required" message and re-sent the identical call until the loop detector hard-stopped the run
- Provider-native web search is now enabled by default in non-yolo sessions on supported provider/model combinations, instead of requiring `tools.web_search.enabled = true`. An explicit `false` still opts out, and the settings loader fails closed: web search stays disabled when a global settings file exists but cannot be read or parsed
- Session history no longer hides root sessions behind their children. The list over-fetched a fixed window of rows and filtered out subagent and team-task children client-side; since children sort after the root that spawned them, one session with more children than the window hid itself and every older root. Listing now widens until the requested page fills, and the backends filter child rows in SQL
- Schedules no longer stall each other. The cron runner awaited the whole claimed batch, so one long agent turn blocked dispatch of every other schedule; dispatch is now decoupled from execution, and per-schedule and global parallelism are enforced inside the SQLite claim transaction so multiple connections cannot exceed a schedule's limit. Locally active claims are renewed each tick, so work resumed after system sleep is not reclaimed and started twice, and terminal status is written before the markdown report so a failed report write cannot replay a completed turn
- Recurring schedules created without a timezone now persist the host's local IANA timezone rather than an implicit default, and the scheduling tool prompts tell the model to omit the timezone instead of guessing
- Automation event acceptance is now atomic. The event log row was committed before specs were matched and runs materialized, so a failure mid-fan-out left the event permanently deduplicated and impossible to redeliver, and other connections could observe partially materialized runs. Acceptance now runs in one write transaction, and failures roll back and propagate to the caller for redelivery
- New `RemoteEnvironmentService` runs sessions on an SSH host while the client stays local. `connect()` inspects the remote host, uploads a self-contained helper binary to `~/.cline/remote/`, starts a loopback-bound Hub there, and opens an SSH tunnel to it; the returned endpoint and token are passed to `ClineCore.create({ backendMode: "remote" })`, after which tools, sessions, and persistence all execute remotely. SSH runs with `BatchMode=yes` and `StrictHostKeyChecking=yes`, so the host key must already be known and password authentication is not supported; profiles are stored at mode 0600 and hold identity-file paths only, never secrets. Remote targets are Linux and macOS on x64/arm64, and embedders must supply a helper binary cross-compiled for the target. This is an SDK building block — no CLI command or desktop UI is wired to it yet, and it is inert unless an embedder constructs the service
- A session started without an explicit `systemPrompt` now gets a default Cline prompt built on the execution host, rather than running with none. Callers that pass their own prompt are unaffected
- Hub daemons can now be started with connector management disabled, so an SSH-spawned Hub does not adopt or restart the account's Slack and Telegram connectors. Locally started hubs are unaffected
- Hub clients can now authenticate a remote connection with HTTP headers via a `resolveConnectionHeaders()` resolver, re-resolved on every reconnect so short-lived credentials can refresh. It is mutually exclusive with the local hub-token subprotocol. `NodeHubClient.connect()` was also reworked so concurrent calls share one in-flight promise and a stale registration or connect timeout can no longer clobber a newer attempt
- A hub running the same core version as the client no longer prompts to update. Two artifacts of the same release cut from different commits never share a build fingerprint, so anyone with both the desktop app and the CLI installed got a "Cline Hub was updated" dialog on every launch whose "Update and restart" looped on "no app update available". Genuinely different core releases still prompt
- Sessions seeded with history (forks, checkpoint restores) now persist their live idle status instead of defaulting to "running", which left a restored session showing as busy forever
- Sessions imported from Claude Code, Codex, or opencode now summarize the foreign history on first resume rather than replaying tool calls the current agent cannot make. The summary is persisted so it runs once, the canonical transcript is left intact, and a failed attempt falls back to the raw history. Imported sessions also record an import origin that is stamped on their telemetry, and resuming a session no longer overwrites stored import or automation provenance with a default "user" origin
- Session import source directories now resolve correctly on Windows profiles where `USERPROFILE` disagrees with what Node reports, and honor `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, and `XDG_DATA_HOME`
- Cline Pass and free models now report zero cost. The backend reports upstream market cost on those responses and it was passed straight through, so subscription and free usage showed dollar figures for requests that are not billed per token
- Offline clients now fall back to generated Recommended, Free, and Subscribed model lists built at release time. The fallback was a hand-maintained literal of six models with an empty Cline Pass tier, so when the recommended-models endpoint was unreachable, subscribers got no subscribed tier at all
- Langfuse tracing is now limited to the Cline and Cline Pass providers. The provider argument was ignored, so in Langfuse-configured environments prompts and responses from third-party and BYOK providers were exported too
- OpenCode Go models are now routed to the right wire protocol. One base URL serves several protocols, but every model was sent over the OpenAI chat-completions adapter, so Anthropic-protocol and OpenAI Responses models on that endpoint failed or misbehaved. Requests also now carry the sticky session header and a Cline user agent
- Claude Code and OpenCode are now declared local-auth providers with a named local CLI, so hosts route them to a local-CLI readiness screen instead of demanding an API key they never read — previously the workaround was storing a dummy key, and the desktop app rendered an OAuth button for OpenCode that did nothing
- The OpenAI Codex (ChatGPT subscription) model list no longer gets overwritten with the full OpenAI API catalog by hosts that query provider models, which also lost the Codex context caps. The Codex backend's 400K/272K/128K budget is now clamped onto every Codex model rather than just one, so newer models no longer inherit the API catalog's 1M limits and produce over-long requests and wrong context math. Retired ChatGPT-account models were dropped from eligibility and the default moved to `gpt-5.6-terra`
- Live model catalogs now refresh for every shared-catalog provider, not just Cline and Cline Pass — other providers' lists were whatever was bundled at build time, so newly published models never appeared without a package update. The catalog fetch and the model-source fetch are both bounded by timeouts, so a hung models endpoint can no longer stall the provider list indefinitely
- Providers are now reported as configured based on the provider their credentials are stored under. Cline Pass signs in as Cline and never writes its own entry, so a new Cline Pass user saw only one configured provider despite one sign-in configuring both. The "(free)" suffix now also applies to free-tier models whose ids come from upstream rather than Cline's own namespace
- `@cline/ui` gains a shared `Switch` built on a native checkbox, and `SearchCombobox` keeps section headers visible while searching and can refresh its options each time it opens. Migrators should note the `Switch` has no `data-state`/`asChild` hooks and tests must read the native `checked` property rather than `aria-checked`
- Cline Pass now defaults to a subscribed-tier model. Its provider list mixes subscribed (`cline-pass/*`) and free models, and the default was simply the first entry in a release-date-ordered list, so it drifted onto whichever free model had shipped most recently — a subscriber who never picked a model was put on the free tier rather than the one they pay for. The default is now restricted to `cline-pass/*` ids
- Refreshed the model catalog. Adds four providers (Infer by Flow7, Melious, NaN, and Wallaby) and takes the bundled catalog from 5,788 to 6,079 models. This is a wide refresh: the resolved default model changes for 44 providers, most of them landing on DeepSeek V4.1 Flash — among them Hugging Face, Fireworks, Requesty, Nebius, Cortecs, CrossModel, DigitalOcean, Eden AI, and OpenCode Go. Gemini and Vertex now resolve to Gemini 3.8 Flash, GitHub Copilot and Vivgrid to GPT-6 Astra, and NVIDIA to GLM 5.3 Flash. If you use any provider without pinning a model, expect a different default

## 0.0.82

- Fixed tool calling being silently disabled for gateway models whose catalog entry declares no capabilities. Three separate producers built gateway model definitions with their own hand-written capability translations and had drifted; the builtin-provider path emitted `["text"]` where the others emitted `undefined`, and that list read as an authoritative denial that stripped every tool definition from requests to Dify, SAP AI Core, opencode, and the Codex CLI. One shared translator now serves every producer
- Fixed an empty capability list stripping image input. Two readers bypassed `modelHasCapability` and tested `capabilities` directly, where an empty list is not nullish but matches nothing: the file-read tool silently dropped every image from the request, and model pickers reported models as definitively lacking vision, attachments, and reasoning when nothing had been declared
- Langfuse tracing now works in minified release builds. `initializeLangfuseTelemetry` identified the OpenTelemetry provider by constructor name, which minification renames, so every production build silently initialized with `readiness=false` while unminified dev runs worked. Detection is now structural, and a foreign provider already holding the global slot gets the Langfuse span processor attached rather than being silently bailed on. Langfuse also moved to AI SDK 7 telemetry
- New `SessionImportService` discovers and imports conversation history from Claude Code (`~/.claude/projects`), Codex (`~/.codex/sessions`), and opencode (`opencode.db`), translating each into Cline's native message format and persisting it as a completed, listable, resumable session. Imports are transactional, idempotent per source, and sanitized so the transcript is valid to resume against any provider
- The hub is never retired out from under running work. `upgradeManagedHub` and `retireIncompatibleHub` now establish the drain barrier before any activity check, and refuse to replace a hub that does not accept the drain — previously an idle snapshot could authorize a shutdown that killed a session admitted moments later
- Restoring a checkpoint now refuses to run when HEAD has moved past the commit the checkpoint was taken on. The restore's `git reset --hard` silently knocked any later commits off the branch, leaving them reachable only through the reflog; the branch move is now a compare-and-swap so a commit landing mid-restore cannot be lost either
- Remote (SSE/streamable HTTP) MCP servers now get a 10s connect budget. An unreachable but enabled server previously spent the full 60s request timeout inside `session.create`, blowing past the hub's 30s cap and tearing down the whole session
- `apply_patch` now preserves a file's own CRLF line endings across updates
- Global rules are now also discovered at `~/Cline/Rules`. The VS Code Rules tab resolves the Documents folder with `xdg-user-dir DOCUMENTS`, which prints bare `$HOME` on WSL and headless installs, so rules written there never reached the system prompt
- OpenAI Codex (ChatGPT subscription) sign-in now fails fast with an actionable error when callback port 1455 is already in use, instead of opening a browser to a flow whose callback can never arrive. OAuth redirect errors such as `access_denied` are surfaced rather than collapsed into "Missing authorization code"
- A transient token-refresh failure no longer logs out Codex and OpenAI-compatible-account users. Only a rejected refresh token now forces re-authentication; network errors, timeouts, and server 5xx rethrow instead
- Aborting a session now propagates to the work it spawned — delegated subagents and teammates are cancelled with it, and aborted teammate tasks persist as cancelled instead of staying open
- Agent-created schedules are now anchored in `~/.cline/schedules` rather than inheriting whichever chat workspace they happened to be created in, where they were invisible to workspace-scoped listings and tied to folders that may be cleaned up. Schedules created with an explicit workspace are unchanged
- Fixed hub-managed schedules being wiped by cron reconciliation on hub restart
- Scheduled sessions now carry their schedule's identity — id, name, cron run id, and a stable 1-based run number that a later cancellation never shifts — so clients can group runs under the schedule that produced them
- Token-authenticated hub connections can now request cross-workspace schedule access, so a host can list schedules that live outside the workspace it registered. Workspace-bound clients stay scoped
- Session history is now searchable through a server-side full-text index, exposed as a hub command, instead of clients loading every session to filter locally
- Cline provider models now load from the live catalog rather than only the bundled one, so newly published models appear without a package update. Explicit runtime and `models.json` overrides still take precedence
- The message the model receives when a user rejects a tool call now names the rejected tool and reads as a user decision rather than an error
- Provider 401/403 responses are now classified as an `auth` error class on the existing `errorClass` plumbing, so hosts can render credential rejections as actionable guidance instead of a raw provider body
- The provider catalog now exposes a computed `configured` flag, so a settings entry seeded with only a default model and no credentials no longer reads as a connected provider
- Tool results can now carry media: images returned by a tool are extracted and exposed as attachments instead of raw base64 text
- The hub no longer creates filesystem watchers on agenda spec directories while the todo tool is disabled, and `updateTask` reconciles external spec edits itself, so a spec edited on disk no longer fails every subsequent update with a signature mismatch
- Refreshed the model catalog. Adds ten providers (Bothub, OpenReason, SenseNova (China), TokenGo, TokenRouter, Vancine, Volcengine Ark, Volcengine Ark Coding Plan, above.dev, and klokintegration.se) and updates model lists and pricing across providers. This is an unusually wide refresh: the resolved default model changes for 57 providers. Most consequentially, Anthropic now resolves to Claude Fable 5.1 instead of Claude Opus 5, and Amazon Bedrock, Vertex, OpenRouter, Vercel AI Gateway, Kilo Gateway, LLM Gateway, DevPass, DigitalOcean, CrossModel, Eden AI, and NanoGPT follow it to Fable 5.1. If you use any provider without pinning a model, expect a different default

## 0.0.81

- Agent Plugins v1 packages are now discovered, enabled, and loaded by the Cline Hub execution host. The hub validates `plugin.json`, enforces resolved package boundaries, exposes valid Agent Skills through the namespaced skills tool, and starts independently valid stdio, Streamable HTTP, and legacy SSE MCP servers from `mcp.json`. User packages are automatically discovered under `~/.agents/plugins`, while workspace `.agents/plugins` directories are intentionally ignored; callers can still add explicitly trusted host-resolved roots with `agentPluginPaths`. Clients no longer need their own Agent Plugins loader or enablement store. Hub settings persist disabled plugins by manifest name, publish `settings.changed`, and exclude disabled contributions from newly built session runtimes
- Session snapshot events no longer carry the full conversation transcript. Every `session.updated` (and `session.created` / `session.detached` / `run.started`) event embedded the session's entire message history, so on a multi-megabyte task each status flip shipped megabytes to every subscriber, flooded the durable event log, and could grow the hub process by one transcript copy per event — reported as a 25 GB `cline` process on a 16 GB machine. Snapshots are now state-only (status, usage, model, workspace, checkpoint); transcripts are fetched with the `session.messages` command. Checkpoint-restore replies, which carry messages in their own field, are unaffected

## 0.0.80

- New files created by the file-writing tools now use the platform's native line endings
- Fixed `search_codebase` crashing the process on files that contain a single enormous line
- Credentials embedded in git remote URLs are now redacted from the workspace information included in the system prompt
- Claude Code is now marked as a subscription-billed provider, so hosts suppress its per-token prices and API-rate cost estimates. Its models reuse Anthropic API pricing metadata, which produced dollar figures for usage that is covered by a Claude Pro/Max subscription
- `installMcpServer` no longer treats a `--` separator in the install arguments as part of the stdio command
- The `tasks` tool can now be configured to offer only scheduled work, disabling the Todo kind while leaving the Agenda backend intact
- Refreshed the model catalog. Adds seven providers (Agnes AI, Aixy, IteraCompute, LLM Tech, NeoSmith, Pendra, and Standard Compute) and updates model lists and pricing across providers. The resolved default model changes for ClinePass (now GLM 5.3), Z.ai, Hugging Face, evroc, LLM Gateway, NanoGPT, and Weights & Biases, so if you use one of those without pinning a model you will get a different default

## 0.0.79

- The hub's durable event log is now capped at 64 MiB on disk. Event envelopes carrying full session snapshots could previously accumulate to tens of gigabytes, since row and time retention alone did not bound file size and deletes never shrink a SQLite file. Oldest events are dropped first and the file is vacuumed to return the space, and pruning now also runs after every 16 MiB appended instead of waiting for the hourly sweep
- Fixed `task.completed` telemetry being dropped for most interactive sessions. The event is now emitted from every session teardown path, exactly once per session
- Refreshed the model catalog. Adds two providers (AgentRouter and Opper) and updates model lists and pricing across providers. The resolved default model changes for Aki.io and NanoGPT, so if you use one of those without pinning a model you will get a different default

## 0.0.78

- The hub can now be drained and upgraded without losing work. A draining hub refuses new mutating work while it finishes what it is running, a durable event log lets a reconnecting client replay everything it missed, and durable runs are queued rather than dropped. Replayed events are deduped by event id, so an event that arrives on both the replay and the live stream is delivered once
- Fixed tool calling being silently disabled for custom OpenAI-Compatible models whose capability list was synthesized from convenience flags like `supportsReasoning`. An inferred list read as an authoritative denial and stripped every tool from the request; explicitly authored capability lists still decide
- Langfuse traces now carry session and client identity for hub-backed and delegated-agent runs. Hub sessions rebuild client name and version from request headers, and delegated agents group under their parent session instead of appearing as unattributed traces
- Refreshed the model catalog, which updates model lists and pricing across providers and changes the resolved default model for several of them (DeepSeek, Crof, CrossModel, Eden AI, Kilo, and NanoGPT). If you use one of those providers without pinning a model, you will get a different default

## 0.0.77

- The `tasks` tool (durable todos and one-time or recurring agent schedules) is now scoped to the clients that can service it. Hosts declare their client type and the core tool catalog resolves availability centrally, so CLI and VS Code sessions no longer register a tool they cannot act on; hub sessions resolve the same way from the requesting client's metadata

## 0.0.76

- Added model-driven image generation. Models that support it can generate images during a turn, and generated images are persisted in session history and exports
- Agents can now create and manage scheduled tasks and a durable todo agenda. Schedules are scoped to the workspace that registered them
- Skill slash commands now load through the skills tool instead of being pasted into the user message. The persisted transcript records what you typed (`/my-skill ...`) rather than the whole SKILL.md body, and skill instructions arrive once instead of twice. Workflows keep textual expansion
- Fixed provider-executed tool activity being dropped entirely — every tool the Claude Code provider ran inside its own session modified the workspace with no tool activity in runtime events, transcripts, or the UI. These now surface as observational tool events
- Fixed `PreToolUse` hook `contextModification` never reaching the model on the next engine; it is delivered again as a `<hook_context>` block stamped with the tool name and call id, hidden from user-facing transcripts
- Fixed `PostToolUse` hooks running fire-and-forget with their output discarded. They are awaited now (120s bound) and their `contextModification` and `cancel` controls are honored, matching legacy
- Fixed `run_commands` failing with ENOENT for the structured `{ command }` form when the command contained a space; it routes through the shell when no `args` key is present
- PowerShell commands now run fail-fast (`$ErrorActionPreference='Stop'`). A pipeline erroring per item no longer emits tens of thousands of stderr records and then reports success
- Fixed Gemini custom base URLs configured as a host root
- Image and voice models no longer appear in chat model pickers
- Provider model lists now carry featured tiers (Recommended/Free, and Subscribed/Free for ClinePass) plus model descriptions, served from the SDK with a cached recommended-models feed and a bundled offline fallback, so clients no longer join the feed themselves
- Fixed sessions reporting a bogus "running" status — interactive sessions that were never prompted, and snapshot-only session updates — which left clients that gate on turn activity (desktop checkpoint restore) stuck busy forever
- Detached command output now streams live and survives hub restarts instead of being reaped
- Gateway usage now displays the billed cost
- Fixed Windows crashes from the agenda spec watcher when the specs directory resolved through an 8.3 short path
- AI SDK telemetry spans now carry user, session, conversation, run, provider, and model context under a stable `cline-sdk` service name
- Refreshed the model catalog, which adds AMD, Arcee, Echo, Jalapeno, Kosmik, LLM Gateway, RunInfra, and SCNet as providers, renames `scx` to `scx-ai`, and updates model lists and per-provider default models across the board

## 0.0.75

- Added provider-executed web search. Models that support it can search the web during a turn, and the search calls and their results are persisted in session history so they replay on reload. Off by default; enable the `web_search` model tool in settings
- Added a dedicated Cline provider for the Cline gateway, replacing the generic OpenAI-compatible path. Extended thinking budgets and other gateway options now reach the wire for both `cline` and `cline-pass`, which had silently stopped applying to `cline-pass`
- Fixed two Cline installations on different builds shutting each other's Hub daemon down in a loop, killing every live session with an abnormal socket close. Build identity is now compared through a total order, so at most one side of a pair can ever decide to retire the other
- A newer build no longer replaces a Hub that is serving live sessions — it attaches over the compatible wire protocol and the swap happens once the Hub is idle, instead of the sessions dying mid-handshake
- Development builds now run their own Hub daemon per build id instead of contending for a single record; production keeps its singleton
- Idle plugin sandbox processes are now reclaimed instead of lingering for the life of the session
- `cline doctor fix` now reports honestly: processes that survived a kill are separated from ones that appeared while the fix ran, a live parent respawning a daemon is named, and a startup lock held by a running process is reported as held rather than leaked
- Refreshed the model catalog, which adds Crusoe as a provider and updates model lists and per-provider default models across the board

## 0.0.74

- Fixed the Claude Code provider being unusable for agentic work: the provider now declares its own native tools instead of receiving Cline's unbridgeable tool definitions, the session is anchored on the workspace directory instead of inheriting the host's cwd, and `~/.claude` plus project settings are loaded so user-configured permission rules apply. File edits under the workspace are auto-approved; command execution stays gated by your own Claude settings
- Fixed truncated tool-call JSON being silently "repaired" into wrong arguments — a payload with an unterminated string is now rejected rather than getting an invented terminator
- Fixed strict providers rejecting a turn with "user message must have content" when a message's content held only empty text parts
- Fixed a mid-turn crash on streamed tool calls with non-zero or non-contiguous indexes, hit through LiteLLM's Anthropic passthrough, by updating the AI SDK packages
- Managed Hub daemons now upgrade directionally: when another install ships a newer Hub build, hosts attach to the newer daemon and prompt to update and restart instead of the two installs repeatedly retiring each other's daemons. Older or unordered Hubs are still retired and replaced
- Fixed the Hub daemon logging an unhandled `hub server close failed` rejection and exiting non-zero whenever a client was connected at shutdown; shutdown is now clean
- `run.started` is now emitted only after the target session resolves and carries the originating `requestId` and `clientId`, so multi-client hosts can correlate delivery acknowledgments
- Token telemetry now reports disjoint per-request buckets — uncached input, cache reads, cache writes — instead of re-counting the whole cached conversation on every event, which inflated per-task sums roughly 5x on cache-heavy sessions
- Involuntary Cline logouts (a rejected refresh token) are now reported instead of credentials being cleared silently; a transient network failure refreshing the stored session on startup no longer books as a logout
- Per-token stream deltas are no longer mirrored into telemetry — they accounted for ~97% of all agent event volume with no analytical value

## 0.0.73

- Fixed hosts reconnecting to stale managed Hub daemons: daemons now carry a runtime build fingerprint, so upgrading retires and respawns a daemon still running older code instead of attaching to it
- Fixed compaction being silently skipped on reasoning models. The summarizer no longer hardcodes a 1024-token output cap — it honors an explicit max-output-tokens setting, defaults to 4096 (lowered when the model reports less), and logs a diagnostic when a summary comes back empty
- Added Fable 5 (`claude-fable-5`) to the Vertex model catalog. Pricing is intentionally omitted because Vertex bills region-dependently, so cost shows as unknown rather than wrong
- Custom Vertex model IDs are now passed through unchanged, routing Claude-style IDs to the Anthropic-on-Vertex path

## 0.0.72

- Prompts queued during a turn now survive being interrupted: they are preserved across user-initiated aborts, drained after a turn aborts itself, and edits made to the queue inside the abort window are applied rather than lost. Stopping a session now has consistent full-stop semantics across hosts
- Session context stays durable across aborts and hub restarts, so an interrupted session resumes with the state it had rather than a reset one
- Queued turns that fail are now reported as `run.failed` instead of completing silently
- A hung MCP server no longer takes down session creation, and stdio servers that were never configured get a 30-second initialize budget instead of blocking indefinitely
- Remote SSE MCP servers now surface an OAuth authorization prompt on a 401 instead of failing outright, and remote MCP supports pre-registered OAuth clients for setups where dynamic client registration isn't available
- LiteLLM requests route through Chat Completions instead of the Responses API, fixing calls against LiteLLM proxies
- Network interruptions that happen mid-stream but before any model output are retried instead of failing the turn
- Vertex ADC token refreshes use the configured fetch, so they work behind proxies and custom transports
- Checkpoint diffs now include files that were untracked when the snapshot was taken, and checkpoints are picked up when git is initialized part-way through a session
- Plugin settings and contributions are centralized in the hub, with host-aware snapshots and atomic host plugin toggles; a source host no longer runs a foreign compiled plugin-sandbox bootstrap
- Scheduled run reports carry execution context — readable headers, schedule metadata, durations, and lifecycle error details

## 0.0.71

- Reasoning settings now resolve portably across AI SDK providers — effort levels and enable/disable flags map to the AI SDK's native reasoning setting (including Ollama), replacing the per-provider thinking overrides, and an explicit request to disable reasoning now takes priority
- `sdk.error` telemetry from agent runs is attributed to the model actually in use, and undefined values are stripped from the event properties
- Refreshed the model catalog from models.dev, and surfaced `meta/muse-spark-1.2-contributor` for the Cline provider

## 0.0.70

- Plan mode now hard-blocks file-editing shell commands instead of relying on prompting alone — `run_commands` stays available for read-only investigation, but file-manipulation commands, in-place editors (`sed -i`, `perl -i`), redirection to files, mutating git subcommands, package installs, and nested command strings (`sh -c`, `eval`, `sudo`, `xargs`) are rejected with a tool error, on Windows and PowerShell too
- Context-window overflow errors are now detected and recovered from instead of surfacing as raw unclassified provider errors: the runtime force-compacts with a deterministic strategy that needs no extra LLM call and retries the run once, and terminal cases (nothing left to compact, a retry that still overflows) fail with an actionable message
- Sessions now record how they began — a new `mode` on `StartSessionInput` (`user`, `automation`, `subagent`, `team`) alongside `source` — and root-session persistence is lazy: starting a runtime allocates the session id in memory without writing a database row, so closing it before any user turn no longer leaves an empty history entry
- Turns that come back completely empty are now retried on every provider, not just Ollama — hosted backends (OpenRouter, Cline, OpenAI-compatible endpoints) previously failed the task outright with "Model returned empty response". Tool-call-only turns are never retried, and turns that error or hit the token limit pass through unchanged
- Adaptive-era Claude models (4.6+ and 5.x) are no longer sent the manual thinking wire shape and rejected with "thinking.type.enabled is not supported" — the baked model catalog now carries reasoning metadata, and unlisted or user-typed adaptive ids are inferred correctly when that metadata is missing
- Bedrock prompt caching works again: the provider now emits Converse `cachePoint` markers instead of Anthropic `cache_control`, which the Bedrock converter silently dropped, so cache reads and writes are no longer always 0 and no stray `cache_control` field leaks into the request body
- Bedrock foundation models are now routed through geo inference profiles
- Reasoning models on OpenAI-compatible endpoints now receive `max_completion_tokens` instead of the rejected `max_tokens`
- Requests to models without image support now substitute image content instead of failing
- MiniMax now inherits its default model from models.dev
- Upgraded the model layer to AI SDK 7, switched Ollama to the native AI SDK provider (with wire-contract fixes for empty `think` settings, mid-stream errors, and attachment-only turns), and emitted the canonical AI SDK 7 file parts for images so image-bearing requests no longer log deprecation warnings
- `sdk.error` telemetry is no longer emitted twice for the same provider failure, and repeated failures from unattended retry loops are rate-limited

## 0.0.69

- Ollama's response-start timeout now defaults to 5 minutes instead of 30 seconds, so large models that cold-load no longer fail before they finish loading — unreachable servers still fail immediately, requests are still cancelable, and an explicit `requestTimeoutMs` is still honored
- Ollama turns that come back completely empty (no text, reasoning, or tool call) are now retried at the model boundary instead of failing the task with "Model returned empty response"; non-empty turns stream through with no added latency, and turns that error or hit the token limit pass through unchanged
- Checkpoints are created again in VS Code and the CLI — run-boundary detection assumed the run's prompt arrives as run input, but both hosts seed it into the initial messages, so no checkpoints were ever recorded. Detection now also survives process restarts and compaction
- Checkpoint restore is now a true workspace rewind: files Cline created during a task are captured in the snapshot and restored to their checkpoint-time content, and files created after the checkpoint are removed. `.gitignore`d paths (build output, `node_modules`, `.env`) are left untouched, and a pre-restore recovery snapshot can roll the whole operation back. Checkpoints taken before this change keep the old conservative behavior of never touching untracked files
- Migrated users whose stored Cline model id isn't in the runtime catalog now fall back to the default Cline model instead of carrying an unknown id into every inference request
- Tool-use mistake notices are no longer reported as provider API errors, provider errors are no longer double-counted, and provider error details are preserved

## 0.0.68

- Provider errors forwarded through the Vercel AI Gateway now surface the real upstream message (e.g. "This model's maximum context length is 40960 tokens...") instead of a raw Zod issue dump, and opaque object errors no longer render as `[object Object]`
- `fetchClineRecommendedModels` now returns display-ready model names, resolved through the model catalog (including Vercel and OpenRouter id aliases) under a single shared timeout budget, so hosts no longer have to map ids to names themselves
- Cline free models now resolve their OpenRouter display names in the catalog
- The live catalog no longer drops the video input capability
- On Windows, PowerShell commands now travel over UTF-8 stdin instead of the command line, so non-ASCII commands survive the active code page and long commands are not capped by the Windows command-line limit — `getShellInvocation()` replaces the now-deprecated `getShellArgs()`, and a stdin write failure surfaces as a command error instead of hanging
- Fixed sessions rooted at the filesystem root (`/`) failing to run any command: `basename("/")` produced an empty workspace hint that schema validation rejected, so every command threw
- Exported the finish-reason and auth-error helpers used to describe agent errors

## 0.0.67

- Reasoning controls (effort, budget, on/off) are now driven by the models.dev catalog and normalized once before provider encoding, so requests match what each provider actually advertises; Anthropic's mandatory and impossible thinking modes are handled explicitly, and out-of-range budgets are clamped
- OpenRouter now defaults to `anthropic/claude-sonnet-5`
- The per-server `timeout` in `cline_mcp_settings.json` is now honored by the SDK's MCP clients for `initialize`, `tools/list`, and `tools/call` instead of hardcoded 1.5s and 5s limits — it defaults to 60 seconds and is clamped to 1–3600 seconds
- Fixed the China and international endpoint toggles being ignored for Qwen, Moonshot, and Z AI
- Legacy API keys are now migrated for every secret-backed provider instead of a subset
- Legacy OpenAI Compatible model-info overrides are now carried into the seeded `models.json` instead of being dropped
- Removed the "Enable R1 messages format" option from the OpenAI Compatible provider
- Fixed checkpoint restores across session resumes
- Added session forking and user-run message APIs so a host can edit an earlier prompt: fork the session before a selected user run, trim checkpoint history, and restore the prior messages
- Fixed auto-compaction state being rejected as stale on every save, which forced a full re-compaction — an extra summarizer call — on every turn past the trigger, and could leave a dead sidecar permanently blocking replacements after a resume
- Added `ClineCore.readLiveMessages` for reading a resident session's in-memory transcript, so a plan/act rebuild during an in-flight turn no longer starts from an empty history
- `insert_line` and the `read_files` line bounds now accept numbers emitted as JSON strings instead of failing the whole tool call
- Plugins can now emit telemetry through `ctx.telemetry`, from both the subprocess sandbox and in-process execution
- A legacy single-file `.clinerules` no longer aborts the config scan
- Telemetry events now carry `device_id`
- A malformed OTEL header entry no longer discards the valid ones

## 0.0.66

- Support for free Cline models (`cline-free`): free models are labeled "(free)", priced at zero, and hitting the free tier now raises a dedicated limit error that includes the reset time
- Agentic compaction is now the default context-compaction strategy
- Fixed agentic compaction silently falling back to basic compaction on OpenAI Compatible providers (the summarizer built its handler without a base URL and hit api.openai.com), and manual compaction budgeting against a 64k fallback instead of the model's real context window
- Fixed agentic compaction never finding a cut point in tool-heavy transcripts, which produced endless "auto-compaction skipped" while context kept growing — assistant messages are now valid cut boundaries
- Connector sessions now persist and automatically reconnect after a daemon or hub restart
- Plan/act mode, tool auto-approve, and compaction mode are now persisted in global settings, with cross-process-safe writes so two hosts no longer clobber each other's changes
- The built-in provider list is now generated from models.dev, broadening out-of-the-box provider coverage
- The editor tool preserves a file's existing line endings — CRLF files no longer end up with mixed endings and failing exact-match edits
- SAP AI Core now sets the metering header and uses the fetch adapter
- Headless scheduled routines default to auto-approve and no longer ask questions no one can answer
- Telemetry: task lifecycle events, auth event metadata and request IDs, and correct host identity (`host_plugin_version`, platform) on SDK-pipeline events
- Removed the never-invoked `onRetryAttempt` callback from `ApiHandlerOptions` and provider config
- `@cline/ui`: host-safe theme contract and Markdown exports
- Updated the bundled model catalog

## 0.0.65

- Claude Code and Codex provider SDKs are now optional peer dependencies loaded on demand, dramatically cutting install size
- Added Kimi K3 to the bundled ClinePass model fallback
- Runs now retry once after refreshing expired OAuth credentials
- Team runs: the spawn tool is no longer exposed to teammate agents
- Team runs: errored teammate runs now report as failed instead of completed
- Improved shell-command parsing to fix a Windows shell mismatch
- New `@cline/ui` agent chat components with Storybook and npm packaging
- Updated the bundled model catalog

## 0.0.64

- Improved max output token handling across providers (gateway routing, OpenAI vendor, and reasoning models)
- Frontmatter and user-instruction files that start with a UTF-8 byte order mark (e.g. saved by Windows editors) now parse correctly

## 0.0.63

- The session runtime now emits `task.mistake_limit_reached` telemetry when the consecutive-mistake limit is hit, so every host (CLI, VS Code extension, hub daemon) captures it — including auto-stops when no host prompt is configured

## 0.0.62

- Fixed Ollama native API routing so context window and timeout settings work again
- Telemetry is no longer attached to hub tool contexts

## 0.0.61

- Context compaction now reports progress status while it runs
- Workspace git info (branch/remote) is now persisted and refreshed across sessions
- Fixed benign git states being reported as workspace initialization errors
- Plan/Act mode guidance added to the system prompt, with nudges when switching modes
- Editor diff view restored for SDK edit tools
- Model IDs are now suggested from OpenAI-compatible endpoints
- VS Code terminal reliability improvements (OSC 633 parsing, exit codes, timeout handling)
- Provider-specific request headers are now centralized in the LLM layer
- Telemetry now attaches organization context when identifying with cached credentials
- Added a shared `@cline/ui` theme package

## 0.0.60

- Fixed an issue where a transient network or server error during token refresh could log you out — transient failures no longer clear your credentials
- Added the ClinePass usage-limit error so limit-reached responses are surfaced clearly
- Session id is now preserved when continuing within the same session
- Fixed infinite loading when initializing a task with an image
- Hardened compaction budget handling
- Added telemetry for auth-refresh outcomes and Cline credential lifecycle debug logging

## 0.0.59

- You can now select Cline free models on the ClinePass provider
- The SDK now recognizes ClinePass rate-limit responses and surfaces them as a typed `ClinePassLimitError` (with `isClinePassLimitMessage` / `extractClinePassLimitMessage` helpers)
- Removed references to the retired ClinePass GLM 5.1 model
- Fixed OpenAI Codex model metadata under the GPT Subscription provider
- The detached hub daemon process now emits telemetry
- SDK/CLI telemetry identity attributes now include `user_id`
- Cline provider requests now send versioned Cline client-identity headers
- Fixed context compaction so canonical session history is preserved
- `str_replace` edits now report accurate diffs
- Fixed a performance issue where listing sessions could hang the extension host

## 0.0.58

- `read_files` now tolerates malformed input from weaker models: line-range entries (`start_line`/`end_line`) sent as separate array items are coalesced back onto the preceding file path instead of being rejected

## 0.0.57

- Models in the live catalog that don't report a context window now default to a 128K input-token limit (up from 4,096), so under-specified models get a usable context budget
- The default max input-token budget used for context compaction is now 128K
- Added a shared prompt-format helper in `@cline/shared` and simplified runtime host support

## 0.0.56

- Tool calls from weaker models that use slightly-off argument shapes (e.g. a bare string where an array is expected) or malformed/truncated JSON are now coerced or repaired and executed, instead of being rejected before the tools can handle them
- Fixed plan/act mode notices being stripped from outbound prompts
- Added support for surfacing plan/act mode switches to the model

## 0.0.55

- Add Tencent TokenHub as a provider
- Add a compaction strategy setting so you can choose how context compaction works
- Fix first-prompt truncation on high-output models (e.g. MiniMax M3), where a shallow session could auto-compact immediately and reduce the initial task to just the input wrapper
- Use a curated default when migrating legacy provider settings
- Advertise run commands as shell strings
- Refresh the bundled model catalog with the latest provider models

## 0.0.54

- Improve basic compaction token budgeting so context compaction is more accurate
- Preserve error detail and fetch error cause information so failures surface clearer messages
- Preserve failed run error messages instead of dropping them
- Derive model info in the provider/model runtime path for more reliable provider/model handling
- Add ClinePass subscription support to the account service

## 0.0.53

- Show when request cost is covered by the user's Cline subscription
- List ClinePass features in the not-subscribed message
- Added shared marketplace uninstall support
- Shared marketplace install logic through core
- Surfaced plugin-bundled skills
- Capped MCP tool names at 64 characters for OpenAI-compatible providers
- Updated coupon code

## 0.0.52

- Added checkpoints support to the agent runtime
- Added SAP AI Core provider support: stabilized provider setup, bundled provider auth, forwarded provider options to the gateway, aligned provider config, kept model filtering in clients, and added OCA legacy reasoning-effort handling
- Routed LiteLLM model fetches through the SDK and stopped unrelated models from being injected into the LiteLLM model list
- Preserved OpenRouter reasoning-disable semantics and included the session id for OpenRouter prompt caching
- Updated the ClinePass model list live, restored ClinePass models in onboarding, fixed ClinePass error mapping, and scoped the ClinePass URL to the CLI
- Threaded proxy/CA-aware fetch into the SDK inference path
- Persisted Bedrock settings to providers.json
- Repaired exposed provider auth routing and restored provider-request capture wiring lost in the SDK migration
- Added a connector configure path and moved the shared connector catalog into the shared package
- Normalized JSON-like tool inputs by schema and avoided a nullable editor `old_text` schema
- Batched outdated-read rewrites in `MessageBuilder` to preserve provider prefix caches
- Prevented an "ERROR: EMPTY CONTENT" message from appearing when an error occurs
- Added non-interactive command guidance to the agent
- Published SDK sourcemaps
- Refreshed the generated model catalog

## 0.0.51

- Fixed Z.ai model metadata not resolving correctly when using Z.ai models through the Cline provider; aliases now map to the right model metadata and user overrides are preserved

## 0.0.50

- Truncate every tool result by default (including MCP and custom tool output), with tightened `MessageBuilder` limits and tunable `CLINE_MESSAGE_BUILDER_*` env overrides, to keep provider requests within budget
- Cap assistant text in provider messages and count `tool_use` input toward the request budget; protect binary carrier blocks (not just images) from truncation
- Resolve tool names from `tool_result` when the paired `tool_use` is gone
- Add ClinePass provider support (built-in provider, error handling, format compatibility)
- Apply auto-approve toggles immediately in the agent runtime
- Harden parallel tool-call guidance in the system prompt and tool definitions
- Refresh the generated model catalog

## 0.0.49

- Reverted ClinePass recommended-models support, removing the `clinePass` field from the recommended models data

## 0.0.48

- Added ClinePass support and ClinePass models
- Added MCP server support to plugins
- Updated the recommended/fixed model list
- Encouraged parallel tool calls for faster task execution
- Capped tool output ingestion for bash commands and file reads to keep large output within context limits
- Added a bounded media budget for provider requests, plus generic provider-request capture
- Allowed ranged reads on large files
- Fixed apply_patch to fail when a hunk is skipped instead of silently dropping it
- Fixed run_commands to return captured stdout on failure and to coalesce split heredocs
- Fixed search tools to treat zero results as a successful result
- Fixed search output cap and bash executor follow-up issues
- Fixed disabled-reasoning handling for StepFun flash
- Fixed the Hugging Face URL
- Fixed Cline OAuth token formatting in provider config

## 0.0.47

- Added support for overriding the API base URL
- Enforced a production singleton Cline Hub so only one hub daemon runs, and a stale hub is respawned after an upgrade
- Allowed plugin chat commands to submit prompts to the agent
- Fixed truncation of structured tool operation result strings so oversized tool output stays within limits
- Stopped echoing the full command text in run_commands tool results

## 0.0.46

- Added support for configured agents as subagent tools
- Centralized OAuth management into the SDK
- Added Vertex GCP settings configuration
- Fixed the Azure Foundry API version for the CLI
- Fixed an error caused by disabled reasoning on Fable 5

## 0.0.45

- Added support for the Claude Fable 5 model
- Fixed MiniMax M3 thinking controls so they route correctly across gateways

## 0.0.44

- Added support for Vertex AI Application Default Credentials (ADC) with tool use
- Added a global auto-update setting for CLI startup updates
- Fixed empty message content replay for Bedrock
- Cleaned up the OpenAI Codex model list

## 0.0.43

- Added the Cline Hub web app for managing and monitoring agent sessions
- Added plugin uninstall support
- Added skills bundled with plugins, including grouping plugin skills in settings and rule contributions from sandboxed plugins
- Added support for global AGENTS rules
- Added Slack socket mode support and bound Discord sessions to individual message authors
- Synced the Fireworks AI model registry and updated the model catalog to current platform offerings
- Routed custom registered handlers through the agent runtime
- Added a CLINE_PLUGIN_IMPORT_TIMEOUT_MS environment override for plugin import timeouts
- Allowed a baseUrl field for Anthropic vendor-type providers
- Fixed SAP AI Core to use the AI SDK community provider
- Fixed the hub daemon to stay alive on runtime abort
- Fixed read-files tool input validation to use a union schema
- Fixed discovery of symlinked SDK skill directories
- Improved Cline provider migration
- Fixed OTEL variable bundling
- Added telemetry for run_commands timeouts

## 0.0.42

- Supports Bedrock bearer API keys, direct IAM credentials, AWS profiles, and the default AWS SDK credential chain
- Routes Z.AI GLM thinking through provider metadata while preserving generic thinking suppression for non-GLM Z.AI custom models
