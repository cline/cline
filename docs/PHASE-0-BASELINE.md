# BF2B DEV AI — Phase 0 Baseline

**Branch:** `bf2b-development`  
**Status:** Static repository inspection completed; executable validation pending.  
**Scope:** Establish a reproducible baseline before changing application code.

## 1. Verified repository configuration

The following values were read from the repository files on `bf2b-development`:

| Item | Observed value |
|---|---|
| Root package manager | Bun |
| Bun version | 1.4.2 |
| Node.js engine | >= 22 |
| VS Code extension package | `apps/vscode` |
| VS Code extension version | 4.1.30 |
| VS Code engine | ^1.101.0 |
| CLI package | `apps/cli` |
| CLI version | 3.0.77 |
| Lockfile | `bun.lock` |

The root scripts expose build, type-check, lint, formatting, and test commands. The VS Code extension has its own compile, type-check, lint, and test scripts.

## 2. Validation status

| Validation | Status | Evidence |
|---|---|---|
| Repository configuration inspected | Complete | Root and app package manifests |
| Lockfile presence inspected | Complete | `bun.lock` exists |
| Dependency installation | Not run | Requires a build environment |
| SDK build | Not run | Requires dependency installation |
| CLI build | Not run | Requires dependency installation |
| VS Code extension compile | Not run | Requires dependency installation |
| Type checks | Not run | Requires dependency installation |
| Unit/integration tests | Not run | Requires dependency installation |
| GitHub Actions baseline | No runs found | No workflow runs returned for this branch at inspection time |

**Important:** this is a static baseline, not a passing build report, test report, security audit, or release approval.

## 3. Local validation sequence

Run these commands from the repository root on a machine with Node.js 22+ and Bun 1.4.2:

```bash
node --version
bun --version
bun install --frozen-lockfile
```

Then validate in increasing scope:

```bash
bun run types
bun run lint
bun run build:sdk
bun -F @cline/cli build
```

For the VS Code extension:

```bash
cd apps/vscode
bun run compile
```

Run tests only after installation and the relevant build/type checks complete:

```bash
# From repository root
bun run test:unit
```

The full test suite may take substantially longer and may require platform-specific dependencies or services. Record the exact command, environment, exit code, and first actionable error for every failed check.

## 4. Baseline rules

1. Do not modify `main`; all BF2B development remains on `bf2b-development`.
2. Do not change dependencies or regenerate the lockfile during baseline validation.
3. Do not run publishing or release workflows as part of validation.
4. Preserve upstream behavior until the baseline is measured.
5. Separate pre-existing upstream failures from regressions introduced by BF2B changes.
6. Do not report a check as passing unless its command actually completed successfully.

## 5. Next gate

Phase 0 is complete only when dependency installation, SDK build, CLI build, VS Code compile, type checks, and the agreed test subset have recorded results.

After these results are available, create a small, isolated BF2B change with focused tests. Do not start broad refactoring before the baseline is established.
