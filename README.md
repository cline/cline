<p align="center">
  <img src="assets/icons/icon.png" width="80" alt="BF2B-DEV-AI" />
</p>

<h1 align="center">BF2B-DEV-AI</h1>

<p align="center">
The open source coding agent in your IDE, terminal, & desktop!
</p>

<div align="center">

<div align="center">
<table>
<tbody>
<td align="center">
<a href="https://github.com/bf2btrading-gif/BF2B-DEV-AI/tree/bf2b-development/docs" target="_blank"><strong>Docs</strong></a>
</td>
<td align="center">
<a href="https://github.com/bf2btrading-gif/BF2B-DEV-AI/issues" target="_blank"><strong>Discord</strong></a>
</td>
<td align="center">
<a href="https://github.com/bf2btrading-gif/BF2B-DEV-AI/discussions" target="_blank"><strong>Community</strong></a>
</td>
<td align="center">
<a href="https://github.com/bf2btrading-gif/BF2B-DEV-AI/discussions/categories/feature-requests?discussions_q=is%3Aopen+category%3A%22Feature+Requests%22+sort%3Atop" target="_blank"><strong>Feature Requests</strong></a>
</td>
<td align="center">
<a href="https://github.com/bf2btrading-gif/BF2B-DEV-AI" target="_blank"><strong>Join us!</strong></a>
</td>
</tbody>
</table>
</div>

</div>

<br>

<div align="center">
<table>
<tr>
<td align="center" width="50%">

### CLI

Run BF2B-DEV-AI in your terminal.
Interactive chat or fully headless 
for CI/CD and scripting.

```
bun install && bun run cli
```

<a href="./apps/cli/README.md">Learn more</a>
<br><br>

</td>
<td align="center" width="50%">

### Desktop App

BF2B-DEV-AI as a native app for macOS and Windows.
Run agent sessions in any folder, schedule
routines, and manage models, plugins, and MCP servers.

<a href="./apps/examples/desktop-app/README.md">Download for macOS and Windows</a>
<br><br>

</td>
</tr>
<tr>
<td align="center" width="50%">

### VS Code Extension

AI coding assistant in your editor.
Create files, run commands, browse the web,
and use tools with human-in-the-loop approval.

<a href="https://marketplace.visualstudio.com/items?itemName=saoudrizwan.claude-dev">Install from VS Marketplace</a>
<br><br>

</td>
<td align="center" width="50%">

### JetBrains Plugin

The BF2B-DEV-AI experience in IntelliJ IDEA,
PyCharm, WebStorm, GoLand, and the rest of
the JetBrains family.

<a href="https://github.com/bf2btrading-gif/BF2B-DEV-AI/tree/bf2b-development/apps/examples">See integration examples</a>
<br><br>

</td>
</tr>
</table>
</div>

<div align="center">
<table>
<tr>
<td align="center">

### SDK

Build your own AI agents and integrations powered by the same engine that runs the CLI, desktop app, VS Code extension, and JetBrains plugin. Custom tools, multi-agent teams, connectors, scheduled automations, and more.

```
npm install @cline/sdk
```

<a href="https://github.com/bf2btrading-gif/BF2B-DEV-AI/tree/bf2b-development/sdk">Documentation</a>
<br><br>

</td>
</tr>
</table>
</div>

---

## Index

| Product | Description | Location | CHANGELOG |
|---------|------------|--------------|--------------|
| **SDK** | Node.js programmatic agent API and extension exports. | [`sdk/`](https://github.com/bf2btrading-gif/BF2B-DEV-AI/tree/main/sdk) | [CHANGELOG.md](https://github.com/bf2btrading-gif/BF2B-DEV-AI/blob/main/sdk/CHANGELOG.md) |
| **CLI** | Terminal UI, headless mode, shell commands, and CLI-specific flows. | [`apps/cli/`](https://github.com/bf2btrading-gif/BF2B-DEV-AI/tree/main/apps/cli) | [CHANGELOG.md](https://github.com/bf2btrading-gif/BF2B-DEV-AI/blob/main/apps/cli/CHANGELOG.md) |
| **VS Code Extension** | The Marketplace extension and extension host integration. | [`apps/vscode/`](https://github.com/bf2btrading-gif/BF2B-DEV-AI/tree/main/apps/vscode) | [CHANGELOG.md](https://github.com/bf2btrading-gif/BF2B-DEV-AI/blob/main/CHANGELOG.md) |
| **Desktop App** | Native macOS and Windows app (Tauri shell, Bun sidecar, Next.js UI). | [`apps/examples/desktop-app/`](https://github.com/bf2btrading-gif/BF2B-DEV-AI/tree/main/apps/examples/desktop-app) | [CHANGELOG.md](https://github.com/bf2btrading-gif/BF2B-DEV-AI/blob/main/apps/examples/desktop-app/CHANGELOG.md) |
| **JetBrains Plugin** | JetBrains-hosted client that talks to the shared agent core. | Currently we are not open-sourcing JetBrains plugins | - |
| **Docs site** | Public documentation pages. | [`docs/`](https://github.com/bf2btrading-gif/BF2B-DEV-AI/tree/bf2b-development/docs/) | - |

## Edits Code Across Your Project

BF2B-DEV-AI reads your project structure, understands the relationships between files, and makes coordinated changes across your codebase. It monitors linter and compiler errors as it works, fixing issues like missing imports, type mismatches, and syntax errors before you even see them. In VS Code and JetBrains, every edit shows up as a diff you can review, modify, or revert. All changes are tracked with checkpoints, so you can easily undo the agent's work.

## Runs Bash Commands

BF2B-DEV-AI executes commands directly in your terminal and watches the output in real time. Install packages, run build scripts, execute tests, deploy applications, manage databases. For long-running processes like dev servers, BF2B-DEV-AI continues working in the background and reacts to new output as it appears, catching compile errors, test failures, and server crashes as they happen.

## Plan and Act

Toggle between Plan mode and Act mode. In Plan mode, BF2B-DEV-AI explores your codebase, asks clarifying questions, and lays out a strategy. Once you're aligned, switch to Act mode and BF2B-DEV-AI executes the plan. Every file edit and terminal command requires your approval, so you stay in control of what actually changes. Or toggle auto-approve and let BF2B-DEV-AI run autonomously.

## Rules and Skills

Define project-specific rules in legacy `.clinerules` files that guide how BF2B-DEV-AI works in your codebase: coding standards, architecture conventions, deployment procedures, testing requirements. Rules are picked up automatically by the CLI, VS Code extension, and JetBrains plugin. Use skills to let the model load specific rules when needed.

## Works With Every Model

BF2B-DEV-AI is not locked to a single AI provider. Use whichever model fits your workflow:

| Provider | Models |
|----------|--------|
| Anthropic | Claude Opus, Sonnet, Haiku |
| OpenAI | GPT series models |
| Google | Gemini series models |
| OpenRouter | 200+ models from any provider |
| Vercel AI Gateway | Route to many providers through one gateway |
| AWS Bedrock | Claude, Llama, and more |
| Azure / GCP Vertex | All hosted models |
| Cerebras / Groq | Fast inference models |
| Ollama / LM Studio | Run local models on your machine |
| Any OpenAI-compatible API | Self-hosted or third-party endpoints |

## Extend With Plugins or MCP Servers

Extend BF2B-DEV-AI's capabilities with plugins. Using the SDK, register tools and lifecycle hooks programmatically through the plugin system for logging, auditing, policy enforcement, or adding domain-specific capabilities. Simple plugin example below.

```typescript
import { Agent, createTool } from "@cline/sdk"

const deployTool = createTool({
  name: "deploy",
  description: "Deploy the current branch to staging.",
  inputSchema: { type: "object", properties: { env: { type: "string" } }, required: ["env"] },
  execute: async (input) => {
    // your deployment logic
  },
})

const agent = new Agent({ tools: [deployTool], /* ... */ })
```
...or use [MCPs](https://github.com/modelcontextprotocol) to connect to databases, query APIs, manage cloud infrastructure, and interact with external systems. Use [community-built servers](https://github.com/modelcontextprotocol/servers) or ask BF2B-DEV-AI to create custom tools on the fly. In the CLI, manage servers with `bf2b-dev-ai mcp`.

## Multi-Agent Teams

Coordinate multiple agents working together on complex tasks. A coordinator agent breaks the work into subtasks and delegates to specialist agents, each with their own tools and context. Team state persists across sessions so you can pick up where you left off.

```bash
bf2b-dev-ai --team-name auth-sprint "Plan and implement user authentication with tests"
```

## Scheduled Agents

Run agents on cron schedules for recurring automations. Daily PR summaries, weekly dependency checks, codebase health reports. Schedules persist across restarts and run independently of any terminal session.

```bash
bf2b-dev-ai schedule create "PR summary" \
  --cron "0 9 * * MON-FRI" \
  --prompt "List all open PRs and their review status" \
  --workspace /path/to/repo
```

## Connect to Slack, Telegram, Discord, and More

Chat with your agent from any messaging platform: Telegram, Slack, Discord, Google Chat, WhatsApp, and Linear. Each conversation thread maps to an agent session with full context. Set up access control to restrict who can interact with your agent.

```bash
# Connect to Telegram
bf2b-dev-ai connect telegram -k $BOT_TOKEN
# Connect to Slack through webhook
bf2b-dev-ai connect slack --bot-token $SLACK_TOKEN --signing-secret $SECRET --base-url $URL
# Connect to Slack using socket mode
bf2b-dev-ai connect slack --bot-token $SLACK_TOKEN --app-token $SLACK_APP_TOKEN
```

## Headless CLI for CI/CD

Run BF2B-DEV-AI with zero interaction for scripting and automation. Pipe input, get JSON output, chain commands, integrate into CI/CD pipelines.

```bash
bf2b-dev-ai "Run tests and fix any failures"
git diff origin/main | bf2b-dev-ai "Review these changes for issues"
bf2b-dev-ai --json "List all TODO comments" | jq -r 'select(.type == "agent_event" and .event.text) | .event.text'
```

## Contributing

Start with the [Contributing Guide](CONTRIBUTING.md). Join our [Discord](https://github.com/bf2btrading-gif/BF2B-DEV-AI/issues) and head to the `#contributors` channel to connect with other contributors. Check our [careers page](https://github.com/bf2btrading-gif/BF2B-DEV-AI) for full-time roles.

## License

[Apache 2.0 © 2026 Cline Bot Inc.](./LICENSE)
