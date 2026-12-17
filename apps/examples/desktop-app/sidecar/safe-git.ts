/**
 * Builds Git global options for automated local repository commands
 * (checkpoint diffing, workspace status queries, and worktree setup).
 *
 * Disables `core.fsmonitor`, directory-based hooks (`core.hooksPath` /
 * `.git/hooks`), `submodule.recurse`, and interactive pagers (while diff
 * callers also pass `--no-ext-diff --no-textconv`). Intentionally preserves
 * repository `filter.*` drivers (such as Git LFS); note that Git 2.54+
 * config-defined `hook.<name>.*` entries cannot be cleared by one static flag.
 */
export function buildSafeLocalGitArgs(
	platform: NodeJS.Platform = process.platform,
): readonly string[] {
	const disabledHooksPath = platform === "win32" ? "NUL" : "/dev/null";
	return [
		"--no-pager",
		"-c",
		"core.fsmonitor=",
		"-c",
		`core.hooksPath=${disabledHooksPath}`,
		"-c",
		"submodule.recurse=false",
	];
}

export const SAFE_LOCAL_GIT_ARGS: readonly string[] = buildSafeLocalGitArgs();
