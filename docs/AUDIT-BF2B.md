# BF2B DEV AI — Initial Technical Audit

Audit date: 2026-12-20
Repository: https://github.com/bf2btrading-gif/BF2B-DEV-AI
Upstream: https://github.com/cline/cline
Audited ref: `bf2b-development` (created from `main`)
Scope: static source/configuration inspection through GitHub. No local build, tests, runtime execution, or dependency installation was performed.

## 1. Executive summary

BF2B-DEV-AI is a fork of Cline with the upstream multi-package workspace intact. The most maintainable path is to preserve the existing SDK layering and add BF2B-specific capabilities through existing contracts, registries, plugins/extensions, and host integration points. Avoid creating a parallel agent loop or replacing the provider system.

The inspected workspace declares Bun 1.4.2 and Node.js >=22. The VS Code extension manifest is version 4.1.30 and declares VS Code ^1.101.0. The SDK agent/core/llms packages are version 0.2.3 in the inspected manifests.

## 2. Repository architecture observed

The root `package.json` defines workspaces covering `sdk/packages/*`, `apps/*`, VS Code webview/testing packages, examples, and SDK examples/plugins.

The SDK architecture document defines this dependency layering:

```mermaid
flowchart LR
  shared["@cline/shared"]
  llms["@cline/llms"]
  agents["@cline/agents"]
  core["@cline/core"]
  apps["Host applications"]
  llms --> shared
  agents --> llms
  agents --> shared
  core --> agents
  core --> llms
  core --> shared
  apps --> core
```

### Package responsibilities (confirmed from sdk/ARCHITECTURE.md and manifests)

- `@cline/shared`: low-level types, schemas, storage/path helpers, hooks and common contracts.
- `@cline/llms`: provider configuration, model catalogs/manifests, provider registry and AI SDK-backed execution.
- `@cline/agents`: browser-safe stateless agent loop, tool orchestration, runtime events and hooks.
- `@cline/core`: stateful orchestration, sessions, persistence, settings, plugins, runtime host composition and services.
- `apps/vscode`: VS Code extension host, webview and editor-specific controllers.
- `apps/cli`: CLI host application.

Other workspace applications and examples also exist; the list above is not exhaustive.

## 3. Key source files inspected

| Area | File | Finding |
|---|---|---|
| Workspace | `package.json` | Bun workspaces, build/type/test/lint scripts; Node >=22, Bun 1.4.2 |
| SDK architecture | `sdk/ARCHITECTURE.md` | Explicit dependency layering and package ownership |
| Agent runtime | `sdk/packages/agents/src/agent-runtime.ts` | Runtime loop imports provider gateway and shared contracts; handles retries, token-limit recovery, events and tool lifecycle |
| Agent exports | `sdk/packages/agents/src/index.ts` | Public Agent/AgentRuntime factories, types and createTool exports |
| Stateful core | `sdk/packages/core/src/ClineCore.ts` | Main SDK entry point; composes session/runtime services and automation |
| Core exports | `sdk/packages/core/src/index.ts` | Public API exports shared contracts, auth, plugins, runtime and service APIs |
| Provider registry | `sdk/packages/llms/src/providers/registry.ts` | Gateway provider manifests/config/model merging |
| Handler registry | `sdk/packages/llms/src/providers/factory-registry.ts` | Sync and async custom provider handler registration |
| LLM exports | `sdk/packages/llms/src/index.ts` | Provider/model registries, handler factories, gateway and capability APIs |
| VS Code entry | `apps/vscode/src/extension.ts` | Extension activation imports WebviewProvider, host bridge, storage and command/controller modules |
| VS Code manifest | `apps/vscode/package.json` | Current display name remains Cline; extension version 4.1.30; VS Code engine ^1.101.0 |
| CLI manifest | `apps/cli/package.json` | CLI package @cline/cli, version 3.0.77, Node >=22 |

## 4. Agent lifecycle and extension strategy

The inspected `agent-runtime.ts` is the central stateless execution loop. Its imports show direct use of the LLM gateway and shared agent contracts. Its documented internal logic includes prepared model requests, bounded recovery for output-token truncation, retry classification for transient provider failures, tool lifecycle and runtime events.

Recommended BF2B approach:
1. Do not fork a second execution loop.
2. Extend behavior through existing AgentRuntime configuration, hooks, tools and events.
3. Put durable project/session memory in the stateful host/core layer, not in the stateless agents package.
4. Add project planning as a service that produces validated task plans consumed by the existing runtime.
5. Keep long-running state, persistence and host lifecycle in core or host-specific layers.

## 5. Provider architecture

The LLM package exposes model/provider catalogs, provider registration, handler factories, async handler registration and gateway abstractions. The inspected `registry.ts` uses provider manifests and merges configured model definitions; `factory-registry.ts` supports custom synchronous and asynchronous handler factories.

Recommendation: use these extension points for BF2B provider additions and provider selection. Do not hard-code provider-specific behavior in the agent loop. Reuse built-in providers and test compatibility before adding new adapters.

## 6. VS Code integration

The extension entry point is `apps/vscode/src/extension.ts`. It imports the VS Code API, `WebviewProvider`, host bridge, storage context, command handlers and controller modules. The manifest still contains Cline package/display identity and command namespace.

Recommendation: BF2B branding must be treated as a coordinated migration of extension metadata, command IDs, configuration keys, view IDs, webview assets, tests, docs and marketplace/package identity. Do not perform a simple displayName-only replacement. Preserve migration paths for existing Cline settings where appropriate.

## 7. Build and validation commands discovered

Root scripts include:
- `bun run build`
- `bun run build:sdk`
- `bun run build:apps`
- `bun run types`
- `bun run test`
- `bun run test:unit`
- `bun run test:e2e`
- `bun run lint`
- `bun run check`

These are script declarations only; they have not been executed in this remote audit.

## 8. Initial risks and controls

| Risk | Severity | Control |
|---|---|---|
| Upstream drift and merge conflicts | High | Keep BF2B changes isolated, track upstream and regularly compare |
| Duplicate agent runtime | High | Reuse @cline/agents and hooks |
| Provider regressions | High | Add contract tests and retain upstream provider tests |
| Branding breaks settings/commands | High | Inventory IDs, settings, migrations and tests before rename |
| Unsafe filesystem/terminal operations | Critical | Preserve existing approval/security boundaries; add regression tests |
| Persistent memory leaks secrets or crosses workspaces | Critical | Workspace scoping, redaction, explicit retention/deletion controls |
| Unverified build assumptions | Medium | Run baseline on a local machine/CI using pinned Bun and Node versions |

## 9. Recommended BF2B target architecture

- `@cline/shared`: continue to own shared schemas and contracts; add only genuinely cross-layer neutral contracts.
- `@cline/llms`: provider adapters/catalogs and model capability resolution.
- `@cline/agents`: stateless execution loop, tools, hooks and runtime events.
- `@cline/core`: stateful project intelligence, task planning, memory persistence and quality orchestration where host-neutral.
- `apps/vscode`: BF2B user experience, workspace integration, approvals and VS Code-specific services.
- `apps/cli`: reuse the same core for terminal-first workflows.
- Optional new packages should be introduced only after a concrete boundary and dependency direction are demonstrated.

## 10. Proposed implementation order

1. Establish a reproducible local baseline (install, typecheck, tests, build).
2. Inventory Cline settings/commands/storage and plan branding compatibility.
3. Implement BF2B identity on the isolated branch with tests.
4. Add project intelligence as a read-only, workspace-scoped service.
5. Add structured planning as a service; keep execution in the existing agent runtime.
6. Add project memory with explicit scope, retention, export and deletion.
7. Improve provider UX using existing provider registries.
8. Add quality/debugging workflows with bounded retries and human review.
9. Run regression, security and packaging tests before beta.

## 11. Audit limitations

This report is based on static inspection of selected source files and manifests from GitHub. It is not a complete line-by-line security audit, dependency vulnerability scan, test run, build verification or runtime validation. The working tree on the user's computer has not been accessed. Findings should be refined after a local baseline and deeper review of relevant implementations/tests.

## 12. Source files

- `package.json`
- `sdk/ARCHITECTURE.md`
- `sdk/packages/agents/package.json`
- `sdk/packages/agents/src/agent-runtime.ts`
- `sdk/packages/agents/src/index.ts`
- `sdk/packages/core/package.json`
- `sdk/packages/core/src/ClineCore.ts`
- `sdk/packages/core/src/index.ts`
- `sdk/packages/llms/package.json`
- `sdk/packages/llms/src/providers/registry.ts`
- `sdk/packages/llms/src/providers/factory-registry.ts`
- `sdk/packages/llms/src/index.ts`
- `apps/vscode/package.json`
- `apps/vscode/src/extension.ts`
- `apps/cli/package.json`
