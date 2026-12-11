/**
 * Plan-mode command blacklist for run_commands.
 *
 * Plan mode keeps run_commands available for read-only investigation, but
 * models (especially weaker ones) use it to edit files anyway. When the plan
 * preset sets `blockFileEditingCommands`, createShellTool checks each command
 * against this blacklist before executing and returns a tool error instead of
 * running anything that looks like a file modification.
 *
 * This is a simple blacklist, not a shell interpreter. Commands are lightly
 * preprocessed (quoted text, heredoc bodies, escapes, and comments are masked
 * so they cannot false-positive), split on shell separators, and the leading
 * command word of each part is compared against the lists below; output
 * redirection to files and file-writing options (`find -fprint`, `sed w`,
 * `git diff --output`, `git config` writes) are also rejected. A command word
 * that a backslash escapes is unescaped before the comparison, and one that
 * comes from a variable or a command substitution fails closed because its
 * value cannot be checked. GNU long options are matched through the
 * abbreviations the tools accept (`sed --in-pla`), the command line that
 * `env -S` runs is scanned like any other command, and subcommands that only
 * write for some arguments (`git branch`, `git tag`, `tar`, `uniq`) are
 * checked against those arguments. It will not catch every possible mutation
 * (e.g. `python -c "open(..., 'w')"` or commands hidden inside a quoted
 * `bash -c` string) — it exists to stop the common ways models edit files
 * from the shell, and entries are easy to add.
 */

import type { StructuredCommandInput } from "./schemas";

/** Commands that create, modify, or delete files. */
const BLOCKED_COMMANDS = new Set([
	// POSIX
	"rm",
	"rmdir",
	"unlink",
	"mv",
	"cp",
	"dd",
	"touch",
	"mkdir",
	"ln",
	"link",
	"chmod",
	"chown",
	"chgrp",
	"truncate",
	"shred",
	"install",
	"patch",
	"rsync",
	"mkfifo",
	"mknod",
	// Coreutils that write without an output option: `split` emits `xaa`,
	// `xab`, ... and `csplit` emits `xx00`, `xx01`, ... next to the input.
	"split",
	"csplit",
	// Shell builtins that run their arguments as commands.
	"eval",
	// Windows / PowerShell
	"del",
	"erase",
	"move",
	"ren",
	"rename",
	"md",
	"rd",
	"mklink",
	"copy",
	"xcopy",
	"robocopy",
	"new-item",
	"ni",
	"remove-item",
	"move-item",
	"copy-item",
	"rename-item",
	"set-content",
	"add-content",
	"clear-content",
	"out-file",
	// Unambiguous PowerShell aliases of the cmdlets above
	"mi",
	"ri",
	"cpi",
	"rni",
	"ac",
	"clc",
]);

/** Subcommands that mutate state, keyed by the command they belong to. */
const GIT_SUBCOMMANDS = new Set([
	"add",
	"am",
	"apply",
	"checkout",
	"cherry-pick",
	"clean",
	"clone",
	"commit",
	"init",
	"merge",
	"mv",
	"pull",
	"push",
	"rebase",
	"reset",
	"restore",
	"revert",
	"rm",
	"stash",
	"submodule",
	"switch",
	"update-ref",
	"worktree",
]);
const NODE_PM_SUBCOMMANDS = new Set([
	"install",
	"i",
	"ci",
	"add",
	"remove",
	"rm",
	"uninstall",
	"unlink",
	"link",
	"update",
	"up",
	"upgrade",
	"dedupe",
	"prune",
	"publish",
]);
const PIP_SUBCOMMANDS = new Set(["install", "uninstall", "add", "remove"]);
const CARGO_SUBCOMMANDS = new Set([
	"add",
	"remove",
	"rm",
	"install",
	"uninstall",
	"update",
	"new",
	"init",
	"publish",
]);
const GEM_SUBCOMMANDS = new Set(["install", "uninstall", "update", "cleanup"]);
const COMPOSER_SUBCOMMANDS = new Set([
	"install",
	"require",
	"remove",
	"update",
]);
const GO_SUBCOMMANDS = new Set(["install", "get"]);
const DOTNET_SUBCOMMANDS = new Set(["add", "remove"]);
const WINGET_SUBCOMMANDS = new Set(["install", "uninstall", "upgrade"]);
const NUGET_SUBCOMMANDS = new Set(["install", "update", "delete", "push"]);
const SYSTEM_PM_SUBCOMMANDS = new Set([
	"install",
	"reinstall",
	"remove",
	"purge",
	"uninstall",
	"upgrade",
	"autoremove",
	"add",
	"del",
]);
const BLOCKED_SUBCOMMANDS: Record<string, Set<string>> = {
	git: GIT_SUBCOMMANDS,
	npm: NODE_PM_SUBCOMMANDS,
	pnpm: NODE_PM_SUBCOMMANDS,
	yarn: NODE_PM_SUBCOMMANDS,
	bun: NODE_PM_SUBCOMMANDS,
	pip: PIP_SUBCOMMANDS,
	pip3: PIP_SUBCOMMANDS,
	pipx: PIP_SUBCOMMANDS,
	uv: PIP_SUBCOMMANDS,
	cargo: CARGO_SUBCOMMANDS,
	apt: SYSTEM_PM_SUBCOMMANDS,
	"apt-get": SYSTEM_PM_SUBCOMMANDS,
	dnf: SYSTEM_PM_SUBCOMMANDS,
	yum: SYSTEM_PM_SUBCOMMANDS,
	apk: SYSTEM_PM_SUBCOMMANDS,
	brew: SYSTEM_PM_SUBCOMMANDS,
	snap: SYSTEM_PM_SUBCOMMANDS,
	gem: GEM_SUBCOMMANDS,
	composer: COMPOSER_SUBCOMMANDS,
	go: GO_SUBCOMMANDS,
	dotnet: DOTNET_SUBCOMMANDS,
	winget: WINGET_SUBCOMMANDS,
	nuget: NUGET_SUBCOMMANDS,
};

/**
 * Read-only forms of otherwise-mutating git subcommands, keyed by
 * subcommand: `git stash list` inspects, `git stash` mutates.
 */
const READ_ONLY_GIT_FORMS: Record<string, Set<string>> = {
	stash: new Set(["list", "show"]),
	worktree: new Set(["list"]),
	submodule: new Set(["status", "summary"]),
};

/** `git config` options that only read. */
const GIT_CONFIG_READ_OPTIONS = new Set([
	"--get",
	"--get-all",
	"--get-regexp",
	"--get-urlmatch",
	"--list",
	"-l",
	"--show-origin",
	"--show-scope",
	"--name-only",
	"--null",
	"-z",
]);

/** `git config` options that write. */
const GIT_CONFIG_WRITE_OPTIONS = new Set([
	"--add",
	"--unset",
	"--unset-all",
	"--replace-all",
	"--rename-section",
	"--remove-section",
	"--edit",
	"-e",
]);

/** `git config` options that consume the following argument as a value. */
const GIT_CONFIG_VALUE_OPTIONS = new Set([
	"--file",
	"-f",
	"--blob",
	"--type",
	"--default",
	"--comment",
]);

/**
 * `git config key value` writes the config file while `git config key` reads
 * it, so count positionals unless an explicit read or write option decides.
 */
function gitConfigWrites(args: string[]): boolean {
	let positional = 0;
	let reads = false;
	let writes = false;
	for (let index = 0; index < args.length; index += 1) {
		const arg = args[index];
		if (arg === "--") {
			positional += args.length - index - 1;
			break;
		}
		if (arg.startsWith("-")) {
			const option = arg.split("=")[0];
			if (GIT_CONFIG_WRITE_OPTIONS.has(option)) {
				writes = true;
			}
			if (GIT_CONFIG_READ_OPTIONS.has(option)) {
				reads = true;
			}
			if (GIT_CONFIG_VALUE_OPTIONS.has(option) && !arg.includes("=")) {
				index += 1;
			}
			continue;
		}
		positional += 1;
	}
	if (writes) {
		return true;
	}
	if (reads) {
		return false;
	}
	return positional >= 2;
}

/**
 * `git branch` / `git tag` options that list or verify refs instead of
 * writing them.
 */
const GIT_REF_LIST_OPTIONS = new Set([
	"-l",
	"--list",
	"-n",
	"-v",
	"--verify",
	"--contains",
	"--no-contains",
	"--merged",
	"--no-merged",
	"--points-at",
	"--sort",
	"--format",
	"--column",
]);

/**
 * Options that write a ref or `.git/config` without leaving a ref argument to
 * expose them (`git branch --set-upstream-to=origin/main`). Every other write
 * form of these subcommands (`git branch topic`, `git tag -d v1`,
 * `git tag -a v1 -m msg`) names a ref as a positional argument.
 */
const GIT_REF_WRITE_OPTIONS = new Set([
	"-u",
	"--set-upstream-to",
	"--unset-upstream",
	"--edit-description",
]);

/** `git branch` / `git tag` options that consume the following argument. */
const GIT_REF_VALUE_OPTIONS = new Set([
	"-m",
	"--message",
	"-F",
	"--file",
	"-u",
	"--local-user",
	"--cleanup",
	"--trailer",
]);

/**
 * True when `git branch` / `git tag` rewrites `.git` instead of listing refs.
 * Both are read-only with no bare word (`git branch`, `git branch -a`,
 * `git tag -n5`) and when a listing option consumes the words
 * (`git tag -l 'v*'`, `git tag -v v1`), while a remaining bare word is a ref
 * to create, rename, or delete (`git branch topic`, `git tag -d v1`).
 */
function gitRefsWrite(args: string[]): boolean {
	if (args.some((arg) => GIT_REF_WRITE_OPTIONS.has(arg.split("=")[0]))) {
		return true;
	}
	if (args.some((arg) => GIT_REF_LIST_OPTIONS.has(arg.split("=")[0]))) {
		return false;
	}
	return positionalArguments(args, GIT_REF_VALUE_OPTIONS).length > 0;
}

/**
 * Reason string for git subcommands that write files or refs without being
 * mutating in every form: `git format-patch` writes patch files unless it
 * streams to stdout, `git archive` writes only with `-o`, `git bundle` writes
 * unless it verifies an existing bundle.
 */
function gitFileWriter(subcommand: string, args: string[]): string | undefined {
	if (subcommand === "branch" || subcommand === "tag") {
		return gitRefsWrite(args)
			? `\`git ${subcommand}\` (writes a ref)`
			: undefined;
	}
	if (subcommand === "format-patch") {
		// `--stdout` keeps the patches out of the working tree.
		return args.some((arg) => matchesLongOption(arg, "--stdout", ["--stdout"]))
			? undefined
			: "`git format-patch` (writes patch files)";
	}
	if (subcommand === "archive") {
		// `git archive HEAD` streams a tarball to stdout; `-o` writes a file.
		return args.some((arg) => /^-o/.test(arg))
			? "`git archive -o` (writes a file)"
			: undefined;
	}
	if (subcommand === "bundle") {
		const action = args.find((arg) => !arg.startsWith("-"))?.toLowerCase();
		return action === "verify" || action === "list-heads"
			? undefined
			: "`git bundle` (writes a bundle file)";
	}
	return undefined;
}

/** Prefix commands to skip over to reach the command that actually runs. */
const WRAPPERS = new Set([
	"sudo",
	"doas",
	"env",
	"command",
	"builtin",
	"nohup",
	"time",
	"nice",
	"stdbuf",
	"timeout",
	"xargs",
	"exec",
]);

/**
 * Wrapper options that consume the following argument as a value. Without
 * this, `env -u FOO touch x` would mistake `FOO` for the command to run and
 * let the real command through. Only separate-value forms are listed;
 * `--opt=value` and attached short-option values already look like options.
 */
const WRAPPER_VALUE_OPTIONS: Record<string, Set<string>> = {
	sudo: new Set([
		"-u",
		"--user",
		"-g",
		"--group",
		"-p",
		"--prompt",
		"-C",
		"--close-from",
		"-T",
		"--command-timeout",
		"-D",
		"--chdir",
		"-R",
		"--chroot",
	]),
	doas: new Set(["-u", "--user"]),
	// `env -S` / `--split-string` is deliberately absent: its value is the
	// command line to run, so splitStringCommand scans it instead of skipping.
	env: new Set(["-u", "--unset", "-C", "--chdir"]),
	nice: new Set(["-n", "--adjustment"]),
	stdbuf: new Set(["-i", "--input", "-o", "--output", "-e", "--error"]),
	timeout: new Set(["-s", "--signal", "-k", "--kill-after"]),
	xargs: new Set([
		"-I",
		"-J",
		"-n",
		"--max-args",
		"-L",
		"--max-lines",
		"-P",
		"--max-procs",
		"-s",
		"--max-chars",
		"-d",
		"--delimiter",
		"-E",
		"--eof",
		"-a",
		"--arg-file",
	]),
	exec: new Set(["-a"]),
};

/** Shell reserved words that can precede the command word. */
const RESERVED_WORDS = new Set([
	"if",
	"then",
	"else",
	"elif",
	"fi",
	"while",
	"until",
	"do",
	"done",
	"for",
	"case",
	"esac",
	"!",
	"{",
	"}",
]);

const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*\+?=/;

/** `find` primaries that write their output to a file argument. */
const FIND_WRITE_PRIMITIVES = new Set([
	"-fprint",
	"-fprint0",
	"-fprintf",
	"-fls",
]);

/**
 * Redirect targets that never persist data to a file. Temp locations are
 * also allowed: the run_commands description tells models to capture
 * long-running output in a tmp file, and that never touches the workspace.
 * `..` segments are rejected so a temp prefix cannot smuggle a path back
 * into the workspace (`/tmp/../home/user/project/x`).
 */
function isAllowedRedirectTarget(rawTarget: string): boolean {
	const target = rawTarget.replace(/["']/g, "");
	if (/^(\/dev\/(null|stdout|stderr|tty)|nul:?)$/i.test(target)) {
		return true;
	}
	if (target.includes("..")) {
		return false;
	}
	return (
		target.startsWith("/tmp/") ||
		target.startsWith("/var/tmp/") ||
		target.startsWith("$TMPDIR") ||
		target.startsWith("${TMPDIR") ||
		// Windows temp locations (cmd and PowerShell forms)
		/^%te?mp%/i.test(target) ||
		/^\$env:te?mp/i.test(target)
	);
}

/** Basename, lowercased, quotes and a trailing .exe stripped. */
function normalizeCommandName(word: string): string {
	const base = word.replace(/["']/g, "").split(/[/\\]/).pop() ?? word;
	return base.toLowerCase().replace(/\.exe$/, "");
}

/**
 * True when `arg` names `option`, honoring getopt_long's abbreviation rule:
 * `--in-pla` is `--in-place` because it is an unambiguous prefix (`--inp` is
 * not a prefix at all). `family` lists every long option of the tool that
 * shares a prefix with `option`, so an ambiguous prefix (`sed --f` names both
 * `--file` and `--follow-symlinks`) stays unresolved and the tool itself
 * rejects it.
 */
function matchesLongOption(
	arg: string,
	option: string,
	family: readonly string[],
): boolean {
	if (!arg.startsWith("--")) {
		return false;
	}
	const name = arg.split("=")[0];
	if (name === option) {
		return true;
	}
	if (name.length < 3 || !option.startsWith(name)) {
		return false;
	}
	return family.filter((candidate) => candidate.startsWith(name)).length === 1;
}

/**
 * Letters of a short-option cluster (`-ni`, `-rf`), stopping at an option that
 * takes a value: the rest of the cluster is that value (`-t,`), or the next
 * argument when the cluster ends there (`uniq -f 2`).
 */
function shortOptionCluster(
	arg: string,
	valueOptions: ReadonlySet<string>,
): { letters: string; consumesNext: boolean } | undefined {
	if (!arg.startsWith("-") || arg.startsWith("--") || arg.length < 2) {
		return undefined;
	}
	let letters = "";
	for (let index = 1; index < arg.length; index += 1) {
		const letter = arg[index];
		if (valueOptions.has(`-${letter}`)) {
			return { letters, consumesNext: index === arg.length - 1 };
		}
		letters += letter;
	}
	return { letters, consumesNext: false };
}

/**
 * Positional (non-option) arguments, skipping the values of `valueOptions`
 * (`-f 2`, `-f2`, `--skip-fields=2`) so `uniq -f 2 in` has one input file and
 * no output file.
 */
function positionalArguments(
	args: string[],
	valueOptions: ReadonlySet<string>,
): string[] {
	const positionals: string[] = [];
	for (let index = 0; index < args.length; index += 1) {
		const arg = args[index];
		if (arg === "--") {
			positionals.push(...args.slice(index + 1));
			break;
		}
		if (arg.startsWith("--")) {
			if (valueOptions.has(arg.split("=")[0]) && !arg.includes("=")) {
				index += 1;
			}
			continue;
		}
		const cluster = shortOptionCluster(arg, valueOptions);
		if (cluster) {
			if (cluster.consumesNext) {
				index += 1;
			}
			continue;
		}
		if (arg.startsWith("-") && arg.length > 1) {
			continue;
		}
		positionals.push(arg);
	}
	return positionals;
}

/** Index of the next unescaped `delimiter` at or after `start`. */
function findDelimiter(text: string, start: number, delimiter: string): number {
	let index = start;
	while (index < text.length) {
		if (text[index] === "\\") {
			index += 2;
			continue;
		}
		if (text[index] === delimiter) {
			return index;
		}
		index += 1;
	}
	return text.length;
}

/** sed options whose following argument is a value, not a script. */
const SED_VALUE_OPTIONS = new Set(["-f", "--file", "-l", "--line-length"]);

/**
 * sed long options that share a prefix with a write option, so an abbreviation
 * resolves only when getopt_long would resolve it (`--in-pla`, but not `--f`,
 * which names both `--file` and `--follow-symlinks`).
 */
const SED_LONG_OPTIONS = [
	"--expression",
	"--file",
	"--follow-symlinks",
	"--in-place",
	"--line-length",
];

/** The script fragments sed will execute for these arguments. */
function sedScripts(args: string[]): string[] {
	const scripts: string[] = [];
	let scriptArgumentSeen = false;
	for (let index = 0; index < args.length; index += 1) {
		const arg = args[index];
		const expression = matchesLongOption(arg, "--expression", SED_LONG_OPTIONS);
		if (
			arg === "-e" ||
			/^-[A-Za-z]*e[A-Za-z]*$/.test(arg) ||
			(expression && !arg.includes("="))
		) {
			const script = args[index + 1];
			if (script !== undefined) {
				scripts.push(script);
				index += 1;
			}
			continue;
		}
		if (expression) {
			scripts.push(arg.slice(arg.indexOf("=") + 1));
			continue;
		}
		// `-e'w out.txt'` and `-ne'...'` attach the script to the option.
		const attachedExpression = arg.match(/^-[A-Za-z]*e(.+)$/);
		if (attachedExpression) {
			scripts.push(attachedExpression[1]);
			continue;
		}
		if (
			SED_VALUE_OPTIONS.has(arg) ||
			matchesLongOption(arg, "--file", SED_LONG_OPTIONS) ||
			matchesLongOption(arg, "--line-length", SED_LONG_OPTIONS)
		) {
			if (!arg.includes("=")) {
				index += 1;
			}
			continue;
		}
		if (arg.startsWith("-") && arg.length > 1) {
			continue;
		}
		if (!scriptArgumentSeen) {
			scripts.push(arg);
			scriptArgumentSeen = true;
		}
	}
	return scripts;
}

/**
 * Reason string when a sed script modifies a file or executes a shell command:
 * the `w`/`W` command (`w out.txt`, `/pat/w out.txt`), the `w` flag of a
 * substitution (`s/a/b/w out.txt`), the `e` command, or the `s///e` flag.
 * Addresses, delimiters and command text are skipped so a literal `w` or `e`
 * in a regex or replacement (`s/w/x/`, `s/foo/www/`, `y/w/x/`) is not flagged.
 * GNU sed accepts a filename attached to `w` with no whitespace (`wout.txt`,
 * `s/a/b/wout.txt`), so the filename check allows zero separators.
 */
function sedScriptWritesFile(script: string): string | undefined {
	let index = 0;
	while (index < script.length) {
		const character = script[index];
		if (/[\s;{}\n]/.test(character)) {
			index += 1;
			continue;
		}
		// Addresses: line numbers, $, /regex/, \cREGEXc, ~/+ steps and !.
		if (character === "/") {
			index = findDelimiter(script, index + 1, "/") + 1;
			continue;
		}
		if (character === "\\") {
			const delimiter = script[index + 1];
			if (delimiter === undefined) {
				return undefined;
			}
			index = findDelimiter(script, index + 2, delimiter) + 1;
			continue;
		}
		if (/[0-9$~+,!]/.test(character)) {
			index += 1;
			continue;
		}
		if (character === "s" || character === "y") {
			const delimiter = script[index + 1];
			if (delimiter === undefined) {
				return undefined;
			}
			const patternEnd = findDelimiter(script, index + 2, delimiter);
			const replacementEnd = findDelimiter(script, patternEnd + 1, delimiter);
			let cursor = replacementEnd + 1;
			while (cursor < script.length && /[A-Za-z0-9]/.test(script[cursor])) {
				cursor += 1;
			}
			if (character === "s") {
				const flags = script.slice(replacementEnd + 1, cursor);
				// `w` writes to the filename that follows it, attached (`wc10`)
				// or separated by a masked space (`w c10`).
				if (/[wW](?:_|\s)*\S/.test(script.slice(replacementEnd + 1))) {
					return "`sed w` (writes a file)";
				}
				// `s///e` executes the replacement as a shell command.
				if (/[eE]/.test(flags)) {
					return "`sed e` (executes a shell command)";
				}
			}
			index = cursor;
			continue;
		}
		if (character === "w" || character === "W") {
			// The quotation that keeps the filename in the script is masked to
			// "_" before tokens are split, so accept that as a separator too.
			return /^(?:_|\s)*\S/.test(script.slice(index + 1))
				? "`sed w` (writes a file)"
				: undefined;
		}
		if (character === "e") {
			// `e` runs the pattern space (or its argument) as a shell command.
			return "`sed e` (executes a shell command)";
		}
		if (character === "a" || character === "i" || character === "c") {
			// These take the rest of the line as literal text.
			const newline = script.indexOf("\n", index);
			index = newline === -1 ? script.length : newline;
			continue;
		}
		if (
			character === "b" ||
			character === "t" ||
			character === ":" ||
			character === "r" ||
			character === "R"
		) {
			// Label or filename argument: skip to the next command.
			const separator = script.slice(index).search(/[;\n]/);
			index = separator === -1 ? script.length : index + separator;
			continue;
		}
		index += 1;
	}
	return undefined;
}

/**
 * Replacement for a command substitution's text. A substitution can produce
 * any command word, so its placeholder is not on any allow list and fails
 * closed when it ends up in command position, while an `echo $(ls)` argument
 * stays harmless.
 */
const COMMAND_SUBSTITUTION_MARKER = "__cline_command_substitution__";

/** Shell syntax (not data) when it appears inside quotes. */
const QUOTED_SPECIAL = /[\s<>|;&$()`#\\]/;

/** Drop heredoc bodies (everything between `<<DELIM` and the DELIM line). */
function stripHeredocBodies(command: string): string {
	const lines = command.split("\n");
	const kept: string[] = [];
	let heredocDelimiter: string | undefined;
	for (const line of lines) {
		if (heredocDelimiter !== undefined) {
			if (line.replace(/^\t+/, "") === heredocDelimiter) {
				heredocDelimiter = undefined;
			}
			continue;
		}
		kept.push(line);
		const heredoc = line.match(
			/(?<![<])<<-?\s*(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_./-]+))/,
		);
		if (heredoc) {
			heredocDelimiter = heredoc[1] ?? heredoc[2] ?? heredoc[3];
		}
	}
	return kept.join("\n");
}

/**
 * Index of the closing quote for the span opened at `start`, or the end of the
 * text when it is unterminated. A backslash escapes the quote only inside
 * double quotes, as in the shell.
 */
function closeQuotedSpan(text: string, start: number): number {
	const quote = text[start];
	let index = start + 1;
	while (index < text.length) {
		if (quote === '"' && text[index] === "\\") {
			index += 2;
			continue;
		}
		if (text[index] === quote) {
			return index;
		}
		index += 1;
	}
	return text.length;
}

/**
 * Read the command substitution that starts at `start` (`$(...)` or a
 * backticked span) and return the text the shell would execute. Arithmetic
 * expansion (`$((...))`) and anything that is not a substitution return
 * undefined.
 */
function readCommandSubstitution(
	text: string,
	start: number,
): { end: number; inner: string } | undefined {
	if (text[start] === "`") {
		for (let index = start + 1; index < text.length; index += 1) {
			if (text[index] === "\\") {
				index += 1;
				continue;
			}
			if (text[index] === "`") {
				return { end: index + 1, inner: text.slice(start + 1, index) };
			}
		}
		return undefined;
	}
	if (
		text[start] !== "$" ||
		text[start + 1] !== "(" ||
		text[start + 2] === "("
	) {
		return undefined;
	}
	let depth = 1;
	let index = start + 2;
	while (index < text.length) {
		const character = text[index];
		if (character === "\\") {
			index += 2;
			continue;
		}
		if (character === "'" || character === '"') {
			index = closeQuotedSpan(text, index) + 1;
			continue;
		}
		if (character === "(") {
			depth += 1;
		} else if (character === ")") {
			depth -= 1;
			if (depth === 0) {
				return { end: index + 1, inner: text.slice(start + 2, index) };
			}
		}
		index += 1;
	}
	return undefined;
}

/**
 * Mask the parts of a command string that are data rather than commands, so
 * the blacklist scan below cannot false-positive on them: heredoc bodies are
 * dropped, special characters inside quotes / behind backslash escapes / after
 * a comment marker are replaced with "_", and a backslash before an ordinary
 * character is dropped so `\touch` still reads as `touch`.
 *
 * Command substitutions are run for real even when they are only an argument,
 * so each one is checked with the same rules and replaced by a marker that
 * fails closed if it becomes the command word.
 */
function maskNonCommandText(command: string): {
	masked: string;
	blocked?: string;
} {
	const text = stripHeredocBodies(command);
	const masked: string[] = [];
	let blocked: string | undefined;
	let quote: "'" | '"' | undefined;
	let index = 0;

	while (index < text.length) {
		const character = text[index];

		if (quote === "'") {
			// Single quotes are literal: no escapes and no expansions.
			if (character === "'") {
				quote = undefined;
				masked.push("'");
			} else {
				masked.push(QUOTED_SPECIAL.test(character) ? "_" : character);
			}
			index += 1;
			continue;
		}

		if (quote === '"') {
			if (character === '"') {
				quote = undefined;
				masked.push('"');
				index += 1;
				continue;
			}
			if (character === "$" || character === "`") {
				const substitution = readCommandSubstitution(text, index);
				if (substitution) {
					if (blocked === undefined) {
						blocked = findFileEditingCommand(substitution.inner);
					}
					masked.push(COMMAND_SUBSTITUTION_MARKER);
					index = substitution.end;
					continue;
				}
			}
			if (character === "\\") {
				masked.push("_");
				index += 2;
				continue;
			}
			// `$` is kept so a quoted command word that is a variable
			// (`"$CMD"`) stays visible; the rest is literal text here.
			masked.push(
				character === "$"
					? "$"
					: QUOTED_SPECIAL.test(character)
						? "_"
						: character,
			);
			index += 1;
			continue;
		}

		if (character === "'" || character === '"') {
			quote = character;
			masked.push(character);
			index += 1;
			continue;
		}

		if (character === "\\") {
			const escaped = text[index + 1];
			if (escaped === "\n" || (escaped === "\r" && text[index + 2] === "\n")) {
				// A backslash-newline is a line continuation: the shell removes
				// both characters, so `tou\<newline>ch` runs `touch`.
				index += escaped === "\n" ? 2 : 3;
				continue;
			}
			if (escaped !== undefined) {
				// `\touch` and `tou\ch` name the same command as `touch`, so drop
				// the escape; escaping an operator makes it literal, so mask it.
				masked.push(/[A-Za-z0-9_./-]/.test(escaped) ? escaped : "_");
				index += 2;
				continue;
			}
			masked.push("_");
			index += 1;
			continue;
		}

		if (
			character === "#" &&
			(index === 0 || /[\s;|&(]/.test(text[index - 1]))
		) {
			while (index < text.length && text[index] !== "\n") {
				index += 1;
			}
			continue;
		}

		if (character === "$" || character === "`") {
			if (text.startsWith("$((", index)) {
				// Arithmetic expansion holds comparisons, not commands.
				const end = text.indexOf("))", index + 3);
				masked.push("_");
				index = end === -1 ? text.length : end + 2;
				continue;
			}
			const substitution = readCommandSubstitution(text, index);
			if (substitution) {
				if (blocked === undefined) {
					blocked = findFileEditingCommand(substitution.inner);
				}
				masked.push(COMMAND_SUBSTITUTION_MARKER);
				index = substitution.end;
				continue;
			}
		}

		masked.push(character);
		index += 1;
	}

	return { masked: masked.join(""), blocked };
}

/**
 * Index after leading variable assignments and shell reserved words.
 */
function skipAssignmentsAndReserved(tokens: string[], start: number): number {
	let index = start;
	while (
		index < tokens.length &&
		(ENV_ASSIGNMENT.test(tokens[index]) || RESERVED_WORDS.has(tokens[index]))
	) {
		index += 1;
	}
	return index;
}

/**
 * Index after a wrapper's options, skipping the next token where an option
 * takes a separate value (`env -u FOO`, `timeout -s KILL`, `xargs -n 1`).
 */
function skipWrapperOptions(
	tokens: string[],
	start: number,
	valueOptions: ReadonlySet<string> | undefined,
): number {
	let index = start;
	while (index < tokens.length) {
		const token = tokens[index];
		if (valueOptions?.has(token) && index + 1 < tokens.length) {
			index += 2;
			continue;
		}
		if (
			token.startsWith("-") ||
			token === "{}" ||
			ENV_ASSIGNMENT.test(token) ||
			/^\d+[smhd]?$/.test(token)
		) {
			index += 1;
			continue;
		}
		break;
	}
	return index;
}

/**
 * Index of the command word, past wrappers (`sudo rm`, `env FOO=1 mv`,
 * `timeout 30 rm`) and their options.
 */
function commandWordIndex(tokens: string[]): number {
	let index = skipAssignmentsAndReserved(tokens, 0);
	while (index < tokens.length) {
		const wrapper = normalizeCommandName(tokens[index]);
		if (!WRAPPERS.has(wrapper)) {
			break;
		}
		index = skipWrapperOptions(
			tokens,
			index + 1,
			WRAPPER_VALUE_OPTIONS[wrapper],
		);
	}
	return index;
}

/**
 * Words of a raw command line, grouped by simple command. Quotes and
 * backslash escapes are resolved the way the shell resolves them, and an
 * unquoted `;`, `|`, `&`, newline, `(` or `)` starts a new group. Unlike the
 * masked text this keeps the word boundaries inside a quoted string, which is
 * what `env -S 'touch x'` needs to see.
 */
function commandWordGroups(command: string): string[][] {
	const groups: string[][] = [];
	let words: string[] = [];
	let current = "";
	let started = false;
	let quote: "'" | '"' | undefined;
	const flushWord = () => {
		if (started) {
			words.push(current);
			current = "";
			started = false;
		}
	};
	const flushGroup = () => {
		flushWord();
		if (words.length > 0) {
			groups.push(words);
			words = [];
		}
	};
	for (let index = 0; index < command.length; index += 1) {
		const character = command[index];
		if (quote === "'") {
			if (character === "'") {
				quote = undefined;
			} else {
				current += character;
			}
			started = true;
			continue;
		}
		if (quote === '"') {
			if (character === '"') {
				quote = undefined;
				continue;
			}
			if (character === "\\" && index + 1 < command.length) {
				index += 1;
				current += command[index];
			} else {
				current += character;
			}
			started = true;
			continue;
		}
		if (character === "'" || character === '"') {
			quote = character;
			started = true;
			continue;
		}
		if (character === "\\" && index + 1 < command.length) {
			index += 1;
			current += command[index];
			started = true;
			continue;
		}
		if (/\s/.test(character)) {
			flushWord();
			continue;
		}
		if (/[;|&()]/.test(character)) {
			flushGroup();
			continue;
		}
		current += character;
		started = true;
	}
	flushGroup();
	return groups;
}

/** Long options of `env` that run their value as a command line. */
const ENV_SPLIT_STRING_OPTIONS = ["--split-string"];

/** Value of `-S` (also `-iS 'cmd'` and `-S'cmd'`) in an `env` argument list. */
function envShortSplitStringValue(
	arg: string,
	next: string | undefined,
): string | undefined {
	if (!arg.startsWith("-") || arg.startsWith("--")) {
		return undefined;
	}
	for (let index = 1; index < arg.length; index += 1) {
		const letter = arg[index];
		// `-uNAME` and `-Cdir` take the rest of the cluster as their value.
		if (letter === "u" || letter === "C") {
			return undefined;
		}
		if (letter === "S") {
			const attached = arg.slice(index + 1);
			return attached.length > 0 ? attached : next;
		}
	}
	return undefined;
}

/** The command line an `env` invocation runs via `-S` / `--split-string`. */
function envSplitStringValue(args: string[]): string | undefined {
	for (let index = 0; index < args.length; index += 1) {
		const arg = args[index];
		if (arg === "--") {
			return undefined;
		}
		if (matchesLongOption(arg, "--split-string", ENV_SPLIT_STRING_OPTIONS)) {
			return arg.includes("=")
				? arg.slice(arg.indexOf("=") + 1)
				: args[index + 1];
		}
		const short = envShortSplitStringValue(arg, args[index + 1]);
		if (short !== undefined) {
			return short;
		}
	}
	return undefined;
}

/**
 * The command line `env -S` / `env --split-string` runs, if the segment runs
 * one. The value is a command line rather than a plain argument, so it is
 * scanned with the same rules; `env` may sit behind other wrappers.
 */
function splitStringCommand(words: string[]): string | undefined {
	let index = skipAssignmentsAndReserved(words, 0);
	while (index < words.length) {
		const wrapper = normalizeCommandName(words[index]);
		if (!WRAPPERS.has(wrapper)) {
			return undefined;
		}
		if (wrapper === "env") {
			return envSplitStringValue(words.slice(index + 1));
		}
		index = skipWrapperOptions(
			words,
			index + 1,
			WRAPPER_VALUE_OPTIONS[wrapper],
		);
	}
	return undefined;
}

/** sort short options that take a value, so the rest of a cluster is data. */
const SORT_VALUE_OPTIONS = new Set(["-k", "-t", "-S", "-T"]);

/** sort long options that share a prefix with `--output`. */
const SORT_LONG_OPTIONS = ["--output"];

/** uniq options that take a value; the rest of the argv is INPUT and OUTPUT. */
const UNIQ_VALUE_OPTIONS = new Set([
	"-f",
	"--skip-fields",
	"-s",
	"--skip-chars",
	"-w",
	"--check-chars",
]);

/** tar short options that take a value, so the rest of a cluster is data. */
const TAR_VALUE_OPTIONS = new Set([
	"-b",
	"-C",
	"-f",
	"-F",
	"-g",
	"-H",
	"-I",
	"-K",
	"-L",
	"-N",
	"-T",
	"-V",
	"-X",
]);

/** tar short operation letters that write (`-c`, `-x`, ...). */
const TAR_WRITE_LETTERS = new Set(["c", "r", "u", "x", "A"]);

/** tar long options that write, including every prefix of them. */
const TAR_WRITE_OPTIONS = [
	"--append",
	"--catenate",
	"--concatenate",
	"--create",
	"--delete",
	"--extract",
	"--get",
	"--update",
];

/**
 * True when tar writes files. Listing (`-t`), comparing (`-d`), and streaming
 * to stdout (`-O`, `--to-stdout`) stay read-only; create, append, update,
 * concatenate, extract, and delete write. tar accepts a letter cluster with
 * or without the leading dash (`tar cf x.tar a`), and an abbreviated long
 * option (`--cre` is `--create`), so every prefix of a write option counts.
 */
function tarWrites(args: string[]): boolean {
	let writes = false;
	let toStdout = false;
	for (const arg of args) {
		if (arg.startsWith("--")) {
			const name = arg.split("=")[0];
			if (TAR_WRITE_OPTIONS.some((option) => option.startsWith(name))) {
				writes = true;
			}
			if ("--to-stdout".startsWith(name)) {
				toStdout = true;
			}
			continue;
		}
		// Without a dash, tar reads the first argument as an option cluster.
		const cluster = arg.startsWith("-")
			? shortOptionCluster(arg, TAR_VALUE_OPTIONS)
			: args[0] === arg && /^[A-Za-z]+$/.test(arg)
				? shortOptionCluster(`-${arg}`, TAR_VALUE_OPTIONS)
				: undefined;
		if (cluster === undefined) {
			continue;
		}
		for (const letter of cluster.letters) {
			if (letter === "O") {
				toStdout = true;
			} else if (TAR_WRITE_LETTERS.has(letter)) {
				writes = true;
			}
		}
	}
	return writes && !toStdout;
}

/** Check one command's tokens (command word + args) against the blacklist. */
function checkTokens(tokens: string[]): string | undefined {
	const index = commandWordIndex(tokens);
	if (index >= tokens.length) {
		return undefined;
	}

	// A command word that comes from a variable or a substitution cannot be
	// checked before it runs, so it fails closed like a blocked command.
	const rawName = tokens[index];
	if (rawName.replace(/^["']+/, "").startsWith("$")) {
		return `\`${rawName}\` (command from a variable)`;
	}
	// Likewise for any word the shell would rewrite before running: brace,
	// glob and ANSI-C quoting can respell a blocked name (`t$'ouch'`,
	// `{touch,x}`, `/usr/bin/tou?h`) without an escape or a leading `$`.
	if (/[$*?{[]/.test(rawName)) {
		return `\`${rawName}\` (unresolved shell expansion in command word)`;
	}
	const name = normalizeCommandName(rawName);
	if (name === COMMAND_SUBSTITUTION_MARKER) {
		return "`$(...)` (command substitution)";
	}
	const args = tokens.slice(index + 1);

	// `| tee /tmp/log` is the documented way to capture output; only file
	// arguments outside tmp are a mutation.
	if (name === "tee") {
		const fileArgs = args.filter((arg) => !arg.startsWith("-"));
		return fileArgs.some((arg) => !isAllowedRedirectTarget(arg))
			? "`tee`"
			: undefined;
	}

	if (BLOCKED_COMMANDS.has(name)) {
		return `\`${name}\``;
	}

	const subcommands = BLOCKED_SUBCOMMANDS[name];
	if (subcommands) {
		// First non-option arg is the subcommand; `git -c k=v` / `git -C dir`
		// take a value, so skip that too.
		let cursor = 0;
		let configOverride = false;
		while (cursor < args.length && args[cursor].startsWith("-")) {
			const option = args[cursor];
			if (name === "git" && /^-[cC]$/.test(option)) {
				configOverride ||= option === "-c";
				cursor += 2;
				continue;
			}
			// `--config-env=name=ENVVAR` is the long form of `-c`, with the
			// value read from the environment.
			if (
				name === "git" &&
				(option === "--config-env" || option.startsWith("--config-env="))
			) {
				configOverride = true;
				cursor += option.includes("=") ? 1 : 2;
				continue;
			}
			cursor += 1;
		}
		// `git -c key=value` values run commands without going through a
		// subcommand: `alias.zz=!touch x`, `core.fsmonitor`, `core.pager`.
		if (configOverride) {
			return "`git -c` (config override)";
		}
		// Help output never mutates (`git switch --help`).
		if (
			name === "git" &&
			args.some((arg) => arg === "--help" || arg === "-h")
		) {
			return undefined;
		}
		const subcommand = args[cursor]?.toLowerCase();
		if (subcommand && subcommands.has(subcommand)) {
			const next = args[cursor + 1]?.toLowerCase();
			if (
				name === "git" &&
				next !== undefined &&
				READ_ONLY_GIT_FORMS[subcommand]?.has(next)
			) {
				return undefined;
			}
			return `\`${name} ${subcommand}\``;
		}
		// Classic yarn with no subcommand runs an install.
		if (name === "yarn" && args.length === 0) {
			return "`yarn` (install)";
		}
		if (name === "git") {
			const fileWriter = gitFileWriter(
				subcommand ?? "",
				args.slice(cursor + 1),
			);
			if (fileWriter) {
				return fileWriter;
			}
			if (subcommand === "config" && gitConfigWrites(args.slice(cursor + 1))) {
				return "`git config` (writes a config file)";
			}
			// `git diff --output=<file>` (and the other diff-generating
			// subcommands) writes that file instead of stdout.
			const outputIndex = args.findIndex((arg) => /^--output(=|$)/.test(arg));
			if (outputIndex !== -1) {
				const option = args[outputIndex];
				const target = option.includes("=")
					? option.slice(option.indexOf("=") + 1)
					: args[outputIndex + 1];
				if (target === undefined || !isAllowedRedirectTarget(target)) {
					const label = subcommand
						? `git ${subcommand} --output`
						: "git --output";
					return `\`${label}\` (writes a file)`;
				}
			}
		}
		return undefined;
	}

	// `python -m pip install ...` is pip.
	if (/^python[\d.]*$/.test(name)) {
		const moduleIndex = args.indexOf("-m");
		const module =
			moduleIndex === -1 ? undefined : args[moduleIndex + 1]?.toLowerCase();
		if (module === "pip" || module === "pip3") {
			const subcommand = args
				.slice(moduleIndex + 2)
				.find((arg) => !arg.startsWith("-"))
				?.toLowerCase();
			if (subcommand && PIP_SUBCOMMANDS.has(subcommand)) {
				return `\`pip ${subcommand}\``;
			}
		}
		return undefined;
	}

	// In-place edit flags on otherwise read-only text tools. The flag cluster
	// must end at the lowercase `i` (optionally followed by a `.suffix`), so
	// value-taking uppercase flags like `perl -Ilib` do not match.
	const IN_PLACE_FLAG = /^-[A-Za-z]*i(\..*)?$/;
	if (name === "sed" || name === "gsed") {
		if (
			args.some(
				(arg) =>
					IN_PLACE_FLAG.test(arg) ||
					matchesLongOption(arg, "--in-place", SED_LONG_OPTIONS),
			)
		) {
			return "`sed -i` (in-place edit)";
		}
		// A script file cannot be inspected here, so fail closed: it may contain
		// `w` or `e` commands that write files or run shell commands.
		if (
			args.some(
				(arg) =>
					arg === "-f" ||
					/^-[A-Za-z]*f/.test(arg) ||
					matchesLongOption(arg, "--file", SED_LONG_OPTIONS),
			)
		) {
			return "`sed -f` (uninspected script file)";
		}
		for (const script of sedScripts(args)) {
			const reason = sedScriptWritesFile(script);
			if (reason) {
				return reason;
			}
		}
		return undefined;
	}
	if (name === "perl" && args.some((arg) => IN_PLACE_FLAG.test(arg))) {
		return "`perl -i` (in-place edit)";
	}
	if (/^[gnm]?awk$/.test(name)) {
		const usesInplace = args.some(
			(arg, argIndex) =>
				((arg === "-i" || arg === "--include") &&
					args[argIndex + 1]?.startsWith("inplace")) ||
				(arg.startsWith("-i") && arg.slice(2).startsWith("inplace")) ||
				arg.startsWith("--include=inplace"),
		);
		if (usesInplace) {
			return "`awk -i inplace` (in-place edit)";
		}
		return undefined;
	}
	if (
		name === "sort" &&
		args.some((arg) => {
			const cluster = shortOptionCluster(arg, SORT_VALUE_OPTIONS);
			return (
				matchesLongOption(arg, "--output", SORT_LONG_OPTIONS) ||
				cluster?.letters.includes("o") === true
			);
		})
	) {
		return "`sort -o` (writes a file)";
	}
	// `uniq in out` and `uniq -f 2 in out` write the second positional.
	if (
		name === "uniq" &&
		positionalArguments(args, UNIQ_VALUE_OPTIONS).length >= 2
	) {
		return "`uniq` (writes a file)";
	}
	if (name === "tar" && tarWrites(args)) {
		return "`tar` (writes files)";
	}
	if (name === "curl") {
		const writesFile = args.some(
			(arg) =>
				(!arg.startsWith("--") && /^-[A-Za-z]*[oO]/.test(arg)) ||
				arg.startsWith("--output") ||
				arg.startsWith("--remote-name"),
		);
		return writesFile ? "`curl -o` (writes a file)" : undefined;
	}
	if (name === "wget") {
		const readOnly = args.some(
			(arg, argIndex) =>
				arg === "--spider" ||
				/^-[A-Za-z]*O-$/.test(arg) ||
				arg === "--output-document=-" ||
				(arg === "-O" && args[argIndex + 1] === "-"),
		);
		return readOnly ? undefined : "`wget` (downloads files)";
	}
	if (name === "find") {
		if (args.includes("-delete")) {
			return "`find -delete`";
		}
		for (let argIndex = 0; argIndex < args.length; argIndex += 1) {
			const primitive = args[argIndex];
			if (!FIND_WRITE_PRIMITIVES.has(primitive)) {
				continue;
			}
			const target = args[argIndex + 1];
			if (target === undefined || !isAllowedRedirectTarget(target)) {
				return `\`find ${primitive}\` (writes a file)`;
			}
		}
		for (let argIndex = 0; argIndex < args.length; argIndex += 1) {
			if (!["-exec", "-execdir", "-ok", "-okdir"].includes(args[argIndex])) {
				continue;
			}
			const tail: string[] = [];
			for (
				let cursor = argIndex + 1;
				cursor < args.length && args[cursor] !== ";" && args[cursor] !== "+";
				cursor += 1
			) {
				tail.push(args[cursor]);
			}
			const nested = checkTokens(tail);
			if (nested) {
				return nested;
			}
		}
		return undefined;
	}

	return undefined;
}

/**
 * Inspect a run_commands entry and return a short description of the first
 * file-modifying construct found, or undefined when the command looks
 * read-only.
 */
export function findFileEditingCommand(
	command: string | StructuredCommandInput,
): string | undefined {
	if (typeof command !== "string") {
		// Structured argv is executed without shell parsing, so only the
		// executable and argv matter (a ">" argument is a literal string).
		const tokens = [command.command, ...(command.args ?? [])];
		const splitString = splitStringCommand(tokens);
		if (splitString !== undefined) {
			const reason = findFileEditingCommand(splitString);
			if (reason) {
				return reason;
			}
		}
		return checkTokens(tokens);
	}

	const { masked, blocked } = maskNonCommandText(command);
	if (blocked) {
		return blocked;
	}

	// `env -S "cmd args"` / `env --split-string="cmd args"` runs its value as a
	// command line. The masking above turns the spaces inside that value into
	// "_", so scan the value from the raw text instead.
	for (const words of commandWordGroups(stripHeredocBodies(command))) {
		const splitString = splitStringCommand(words);
		if (splitString === undefined) {
			continue;
		}
		const reason = findFileEditingCommand(splitString);
		if (reason) {
			return reason;
		}
	}

	// Output redirection to a file (`>`, `>>`, `&>`, `>|` noclobber override,
	// `<>` read/write create), allowing /dev sinks, fd duplication (`2>&1`,
	// `>&2`), and /tmp output capture.
	const redirects = masked.matchAll(
		/(?:^|[^<>])(?:&?>{1,2}\|?|<>)\s*([^\s;&|<>()]+)/g,
	);
	for (const redirect of redirects) {
		if (!isAllowedRedirectTarget(redirect[1])) {
			return `output redirection (\`> ${redirect[1]}\`)`;
		}
	}
	// `>&file` sends both stdout and stderr to a file (bash treats a non-numeric
	// target as a filename); a numeric target is fd duplication and stays
	// read-only.
	for (const redirect of masked.matchAll(
		/>&[ \t]*([^\s;&|<>()0-9-][^\s;&|<>()]*)/g,
	)) {
		if (!isAllowedRedirectTarget(redirect[1])) {
			return `output redirection (\`>& ${redirect[1]}\`)`;
		}
	}

	// Check the command word of every simple command in the string.
	for (const segment of masked.split(/[\n;|&()`]+/)) {
		const blocked = checkTokens(segment.trim().split(/\s+/).filter(Boolean));
		if (blocked) {
			return blocked;
		}
	}
	return undefined;
}

/**
 * Tool error returned in place of executing a blocked command in plan mode.
 */
export function formatPlanModeBlockedCommandError(reason: string): string {
	return (
		`Command not executed: ${reason} can modify files, and file modifications are blocked in plan mode. ` +
		"You are in PLAN MODE — explore, analyze, and present a plan; do not make changes. " +
		"Use read-only commands to inspect the project (redirecting output to /tmp, or %TEMP% on Windows, is allowed), " +
		"and if this change is part of the task, put it in your plan so it can run after the user approves switching to act mode."
	);
}
