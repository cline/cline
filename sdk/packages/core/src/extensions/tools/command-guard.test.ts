import { describe, expect, it } from "vitest";
import {
	findFileEditingCommand,
	formatPlanModeBlockedCommandError,
} from "./command-guard";

/** Convenience: true when the guard blocks the command. */
function blocks(command: string): boolean {
	return findFileEditingCommand(command) !== undefined;
}

describe("findFileEditingCommand - read-only commands pass", () => {
	it.each([
		"ls -la",
		"pwd",
		"cat package.json",
		"head -n 50 src/index.ts",
		"tail -f /var/log/syslog",
		"grep -rn 'createShellTool' src/",
		"rg --files-with-matches 'ToolPresets'",
		"find . -name '*.ts' -not -path '*/node_modules/*'",
		"git status --short",
		"git log --oneline -20",
		"git diff HEAD~1",
		"git show HEAD:src/index.ts",
		"git blame src/index.ts",
		"git fetch origin main",
		"git branch --list",
		"wc -l src/*.ts",
		"du -sh node_modules",
		"df -h",
		"ps aux",
		"which node",
		"node --version",
		"npm ls --depth=0",
		"npm view zod versions",
		"bun run test",
		"bun test src/extensions",
		"cargo check",
		"cargo tree",
		"pip show requests",
		"brew list",
		"sed -n '1,20p' src/index.ts",
		"sed 's/foo/bar/' input.txt",
		"sort -u names.txt",
		"awk '{print $1}' data.csv",
		"awk '$3 > 100 {print}' data.csv",
		"diff a.txt b.txt",
		"curl -s https://example.com/api",
		"echo hello world",
		"printf '%s\\n' one two",
		"env | sort",
		"xargs -n1 echo < list.txt",
		"stat src/index.ts",
		"file dist/extension.js",
		"tree -L 2 src",
	])("allows %s", (command) => {
		expect(findFileEditingCommand(command)).toBeUndefined();
	});

	it("allows redirection to /dev/null and fd duplication", () => {
		expect(blocks("ls > /dev/null")).toBe(false);
		expect(blocks("ls 2> /dev/null")).toBe(false);
		expect(blocks("make check 2>&1 | tail -n 50")).toBe(false);
		expect(blocks("echo warn >&2")).toBe(false);
		expect(blocks("cmd &> /dev/null")).toBe(false);
	});

	it("allows redirection and tee into /tmp (documented output-capture pattern)", () => {
		expect(blocks("bun run build > /tmp/build.log 2>&1")).toBe(false);
		expect(blocks("npm test >> /tmp/test-output.txt")).toBe(false);
		expect(blocks("cargo build 2>&1 | tee /tmp/cargo.log")).toBe(false);
		expect(blocks("long_cmd > $TMPDIR/out.log")).toBe(false);
	});

	it("does not flag operators inside quotes", () => {
		expect(blocks("grep '=>' src/index.ts")).toBe(false);
		expect(blocks('echo "a > b"')).toBe(false);
		expect(blocks("git log --grep='rm -rf'")).toBe(false);
		expect(blocks('rg "touch(ed)?" docs/')).toBe(false);
		expect(blocks("echo 'mkdir is a command'")).toBe(false);
	});

	it("does not flag blocked names in argument position", () => {
		expect(blocks("man rm")).toBe(false);
		expect(blocks("which mv cp rm")).toBe(false);
		expect(blocks("git log -- rm.txt")).toBe(false);
		expect(blocks("cat mv-guide.md")).toBe(false);
	});

	it("does not flag heredoc bodies fed to read-only commands", () => {
		const command = ["python3 <<'EOF'", "x = 10", "print(x > 5)", "EOF"].join(
			"\n",
		);
		expect(blocks(command)).toBe(false);
	});

	it("skips escaped characters and comments", () => {
		expect(blocks("echo a \\> b")).toBe(false);
		expect(blocks("ls # > notes.txt")).toBe(false);
	});
});

describe("findFileEditingCommand - file mutations are blocked", () => {
	it.each([
		["rm -rf build", "`rm`"],
		["rm file.txt", "`rm`"],
		["mv a.txt b.txt", "`mv`"],
		["cp src.txt dst.txt", "`cp`"],
		["touch new-file.ts", "`touch`"],
		["mkdir -p src/new-dir", "`mkdir`"],
		["chmod +x script.sh", "`chmod`"],
		["chown user file", "`chown`"],
		["ln -s a b", "`ln`"],
		["truncate -s 0 log.txt", "`truncate`"],
		["dd if=/dev/zero of=file bs=1M count=1", "`dd`"],
		["patch -p1 < fix.patch", "`patch`"],
		["rsync -a src/ dst/", "`rsync`"],
		["install -m 755 bin/tool /usr/local/bin", "`install`"],
	])("blocks %s", (command, reason) => {
		expect(findFileEditingCommand(command)).toBe(reason);
	});

	it("blocks Windows and PowerShell file mutations", () => {
		expect(findFileEditingCommand("del /f file.txt")).toBe("`del`");
		expect(findFileEditingCommand("move a.txt b.txt")).toBe("`move`");
		expect(findFileEditingCommand("Copy-Item a.txt b.txt")).toBe("`copy-item`");
		expect(findFileEditingCommand('Set-Content -Path f.txt -Value "x"')).toBe(
			"`set-content`",
		);
		expect(findFileEditingCommand('New-Item -ItemType File -Name "f"')).toBe(
			"`new-item`",
		);
		expect(findFileEditingCommand('"hi" | Out-File out.txt')).toBe(
			"`out-file`",
		);
	});

	it("blocks output redirection to workspace files", () => {
		expect(blocks("echo 'export const x = 1' > src/new.ts")).toBe(true);
		expect(blocks("cat template.txt >> config.yaml")).toBe(true);
		expect(blocks("printf 'y\\n' > answers.txt")).toBe(true);
		expect(blocks("cmd &> output.log")).toBe(true);
		expect(blocks("ls 2> errors.txt")).toBe(true);
		expect(findFileEditingCommand("echo hi > out.txt")).toBe(
			"output redirection (`> out.txt`)",
		);
	});

	it("blocks heredoc file writes (redirection carries the write)", () => {
		const command = [
			"cat > src/generated.ts <<'EOF'",
			"export const x = 1",
			"EOF",
		].join("\n");
		expect(blocks(command)).toBe(true);
	});

	it("blocks in-place editors", () => {
		expect(findFileEditingCommand("sed -i 's/a/b/' file.txt")).toBe(
			"`sed -i` (in-place edit)",
		);
		expect(blocks("sed -ri 's/a/b/g' file.txt")).toBe(true);
		expect(blocks("sed --in-place=.bak 's/a/b/' file.txt")).toBe(true);
		expect(blocks("gsed -i '' 's/a/b/' file.txt")).toBe(true);
		expect(blocks("perl -pi -e 's/a/b/' file.txt")).toBe(true);
		expect(blocks("gawk -i inplace '{gsub(/a/,\"b\")}1' file.txt")).toBe(true);
		expect(blocks("sort -o sorted.txt input.txt")).toBe(true);
	});

	it("blocks tee outside /tmp", () => {
		expect(findFileEditingCommand("ls | tee files.txt")).toBe("`tee`");
		expect(blocks("cmd | tee -a build.log")).toBe(true);
	});

	it("blocks git commands that change state", () => {
		expect(findFileEditingCommand("git add -A")).toBe("`git add`");
		expect(findFileEditingCommand("git commit -m 'msg'")).toBe("`git commit`");
		expect(blocks("git checkout main")).toBe(true);
		expect(blocks("git restore src/index.ts")).toBe(true);
		expect(blocks("git reset --hard HEAD~1")).toBe(true);
		expect(blocks("git clean -fd")).toBe(true);
		expect(blocks("git apply fix.patch")).toBe(true);
		expect(blocks("git stash")).toBe(true);
		expect(blocks("git push origin main")).toBe(true);
		expect(blocks("git pull")).toBe(true);
		expect(blocks("git rebase main")).toBe(true);
		// Global options before the subcommand are skipped.
		expect(blocks("git -C /repo -c user.name=x commit -m hi")).toBe(true);
	});

	it("blocks package-manager mutations", () => {
		expect(findFileEditingCommand("npm install lodash")).toBe("`npm install`");
		expect(blocks("npm i")).toBe(true);
		expect(blocks("pnpm add -D vitest")).toBe(true);
		expect(blocks("yarn add react")).toBe(true);
		expect(blocks("bun add zod")).toBe(true);
		expect(blocks("pip install requests")).toBe(true);
		expect(blocks("pip3 uninstall -y requests")).toBe(true);
		expect(blocks("cargo add serde")).toBe(true);
		expect(blocks("brew install jq")).toBe(true);
		expect(blocks("apt-get install -y curl")).toBe(true);
	});

	it("blocks find -delete", () => {
		expect(findFileEditingCommand("find . -name '*.log' -delete")).toBe(
			"`find -delete`",
		);
		expect(blocks("find . -type f -exec grep -l TODO {} +")).toBe(false);
	});
});

describe("findFileEditingCommand - evasion via nesting and wrappers", () => {
	it("unwraps wrapper commands", () => {
		expect(findFileEditingCommand("sudo rm -rf /data")).toBe("`rm`");
		expect(blocks("env FOO=1 mv a b")).toBe(true);
		expect(blocks("timeout 30 rm file")).toBe(true);
		expect(blocks("nohup cp a b")).toBe(true);
		expect(blocks("xargs rm < list.txt")).toBe(true);
		expect(blocks("command rm file")).toBe(true);
	});

	it("catches mutations in later pipeline/sequence segments", () => {
		expect(blocks("cd /tmp && rm -rf cache")).toBe(true);
		expect(blocks("ls; touch marker")).toBe(true);
		expect(blocks("true || rm file")).toBe(true);
		expect(blocks("ls | tee out.txt | wc -l")).toBe(true);
	});

	it("catches mutations inside unquoted command substitution", () => {
		expect(blocks("echo $(rm file)")).toBe(true);
		expect(blocks("echo `touch marker`")).toBe(true);
		expect(blocks("echo $(ls) done")).toBe(false);
	});

	it("skips leading env assignments to find the real command", () => {
		expect(blocks("FOO=bar rm file")).toBe(true);
		expect(blocks("FOO=bar ls")).toBe(false);
	});

	it("catches mutations after shell reserved words", () => {
		expect(blocks("for f in *.log; do rm $f; done")).toBe(true);
		expect(blocks("if true; then touch x; fi")).toBe(true);
		expect(blocks("for f in *.log; do echo $f; done")).toBe(false);
	});
});

describe("findFileEditingCommand - review feedback cases", () => {
	it("does not flag value-taking uppercase flags as in-place edits", () => {
		expect(blocks("perl -Ilib script.pl")).toBe(false);
		expect(blocks("perl -pi -e 's/a/b/' f.txt")).toBe(true);
		expect(blocks("perl -pi.bak -e 's/a/b/' f.txt")).toBe(true);
		expect(blocks("sed -Ei 's/a/b/' f.txt")).toBe(true);
	});

	it("ties awk inplace detection to the -i/--include flag", () => {
		expect(blocks("awk '{print $1}' inplace-notes.txt")).toBe(false);
		expect(blocks("gawk -i inplace '{gsub(/a/,\"b\")}1' f.txt")).toBe(true);
		expect(blocks("gawk --include=inplace '{print}' f.txt")).toBe(true);
	});

	it("allows read-only forms of mutating git subcommands", () => {
		expect(blocks("git stash list")).toBe(false);
		expect(blocks("git stash show -p")).toBe(false);
		expect(blocks("git worktree list")).toBe(false);
		expect(blocks("git submodule status")).toBe(false);
		expect(blocks("git switch --help")).toBe(false);
		expect(blocks("git stash")).toBe(true);
		expect(blocks("git stash pop")).toBe(true);
		expect(blocks("git worktree add ../wt")).toBe(true);
	});

	it("does not flag arithmetic expansion as redirection", () => {
		expect(blocks("echo $((3 > 2))")).toBe(false);
	});

	it("rejects temp paths that escape via ..", () => {
		expect(blocks("echo x > /tmp/../home/user/project/src/index.ts")).toBe(
			true,
		);
		expect(blocks("ls | tee /tmp/../etc/passwd")).toBe(true);
	});

	it("allows Windows temp output targets", () => {
		expect(blocks("echo x > %TEMP%\\out.log")).toBe(false);
		expect(blocks("echo x > $env:TEMP\\out.log")).toBe(false);
		expect(blocks("echo x > C:\\project\\out.log")).toBe(true);
	});

	it("blocks curl/wget file downloads but not plain fetches", () => {
		expect(findFileEditingCommand("curl -o src/out.ts https://x.test")).toBe(
			"`curl -o` (writes a file)",
		);
		expect(blocks("curl -sSLo /workspace/file https://x.test")).toBe(true);
		expect(blocks("curl --output out.bin https://x.test")).toBe(true);
		expect(blocks("curl -s https://x.test/api")).toBe(false);
		expect(findFileEditingCommand("wget https://x.test/file.zip")).toBe(
			"`wget` (downloads files)",
		);
		expect(blocks("wget --spider https://x.test")).toBe(false);
		expect(blocks("wget -qO- https://x.test | head")).toBe(false);
	});

	it("treats python -m pip as pip", () => {
		expect(findFileEditingCommand("python -m pip install requests")).toBe(
			"`pip install`",
		);
		expect(blocks("python3 -m pip uninstall -y requests")).toBe(true);
		expect(blocks("python3 -m pip show requests")).toBe(false);
		expect(blocks("python3 -m json.tool data.json")).toBe(false);
	});

	it("blocks PowerShell cmdlet aliases and case variants", () => {
		expect(findFileEditingCommand("mi a.txt b.txt")).toBe("`mi`");
		expect(blocks("ri -Force file.txt")).toBe(true);
		expect(blocks("REMOVE-ITEM file.txt")).toBe(true);
		expect(blocks("Set-Content f.txt 'x'")).toBe(true);
	});

	it("covers more package managers", () => {
		expect(blocks("winget install Some.App")).toBe(true);
		expect(blocks("nuget install Newtonsoft.Json")).toBe(true);
		expect(blocks("gem install rails")).toBe(true);
		expect(blocks("composer require vendor/pkg")).toBe(true);
		expect(blocks("go install ./cmd/tool")).toBe(true);
		expect(blocks("go get example.com/mod")).toBe(true);
		expect(blocks("dotnet add package Serilog")).toBe(true);
		expect(blocks("go build ./...")).toBe(false);
		expect(blocks("go test ./...")).toBe(false);
		expect(blocks("dotnet build")).toBe(false);
		expect(blocks("winget list")).toBe(false);
	});

	it("blocks bare classic yarn (implicit install)", () => {
		expect(findFileEditingCommand("yarn")).toBe("`yarn` (install)");
		expect(blocks("yarn --version")).toBe(false);
	});

	it("blocks mutating find -exec and xargs placeholder commands", () => {
		expect(blocks("find . -name '*.tmp' -exec rm {} \\;")).toBe(true);
		expect(blocks("find . -type f -execdir chmod +x {} +")).toBe(true);
		expect(blocks("find . -type f -exec grep -l TODO {} +")).toBe(false);
		expect(blocks("find . -name '*.ts' | xargs -I {} rm {}")).toBe(true);
	});
});

describe("findFileEditingCommand - plan-mode spelling bypasses (#15900)", () => {
	it("resolves an escaped command word to the command it names", () => {
		expect(findFileEditingCommand("\\touch /work/canary/b.txt")).toBe(
			"`touch`",
		);
		expect(findFileEditingCommand("tou\\ch /work/canary/b.txt")).toBe(
			"`touch`",
		);
		expect(blocks("\\rm -rf build")).toBe(true);
		expect(blocks("\\curl -o out.txt https://x.test")).toBe(true);
	});

	it("refuses a command word that comes from a variable", () => {
		expect(findFileEditingCommand("X=touch; $X /work/canary/d.txt")).toBe(
			"`$X` (command from a variable)",
		);
		expect(blocks("FOO=rm; $FOO -rf build")).toBe(true);
		expect(blocks('"$EDITOR" notes.txt')).toBe(true);
		expect(blocks("$TOOL --version")).toBe(true);
	});

	it("refuses a command word that comes from a substitution", () => {
		expect(findFileEditingCommand("$(echo touch) /work/canary/c.txt")).toBe(
			"`$(...)` (command substitution)",
		);
		expect(blocks('"$(echo touch)" /work/canary/c.txt')).toBe(true);
		expect(blocks("`echo touch` /work/canary/c.txt")).toBe(true);
	});

	it("checks substitutions that are only arguments", () => {
		expect(blocks("echo $(touch marker)")).toBe(true);
		expect(blocks('echo "$(rm -rf build)"')).toBe(true);
		expect(blocks("echo $(ls) done")).toBe(false);
		expect(blocks('git diff "$(git rev-parse HEAD)"')).toBe(false);
	});

	it("does not execute substitutions that are quoted literally", () => {
		expect(blocks("grep '$(rm -rf build)' docs.md")).toBe(false);
		expect(blocks("rg '`touch`' .")).toBe(false);
		expect(blocks("ls # $(rm -rf build)")).toBe(false);
	});
});

describe("findFileEditingCommand - file-writing options (#15900)", () => {
	it("blocks find primaries that write to a file", () => {
		expect(
			findFileEditingCommand(
				"find /work -maxdepth 0 -fprint /work/canary/b.txt",
			),
		).toBe("`find -fprint` (writes a file)");
		expect(blocks("find . -name '*.ts' -fprintf out.txt '%p\\n'")).toBe(true);
		expect(blocks("find . -type f -fls listing.txt")).toBe(true);
		expect(blocks("find . -fprint0 out.bin")).toBe(true);
		expect(blocks("find . -fprint /tmp/out.txt")).toBe(false);
		expect(blocks("find . -type f -printf '%p\\n'")).toBe(false);
	});

	it("blocks git output-to-file options", () => {
		expect(findFileEditingCommand("git diff --output=/work/canary/c.txt")).toBe(
			"`git diff --output` (writes a file)",
		);
		expect(blocks("git diff --output /work/canary/c.txt")).toBe(true);
		expect(blocks("git log -1 --output=out.txt")).toBe(true);
		expect(blocks("git diff --output=/tmp/out.diff")).toBe(false);
		expect(blocks("git diff --stat")).toBe(false);
		expect(blocks("git diff --output-indicator-new=+")).toBe(false);
	});

	it("blocks sed w/W script commands", () => {
		expect(
			findFileEditingCommand("sed -n 'w /work/canary/d.txt' /dev/null"),
		).toBe("`sed w` (writes a file)");
		expect(blocks("sed 's/a/b/w out.txt' file.txt")).toBe(true);
		expect(blocks("sed -n '/foo/W out.txt' file.txt")).toBe(true);
		expect(blocks("sed -e 'w out.txt' file.txt")).toBe(true);
		expect(blocks("sed -n -e 'p' -e 'w out.txt' file.txt")).toBe(true);
		expect(blocks("sed -e'w out.txt' file.txt")).toBe(true);
		expect(blocks("sed --expression='w out.txt' file.txt")).toBe(true);
	});

	it("does not flag w in sed patterns, replacements, or filenames", () => {
		expect(blocks("sed 's/w/x/' file.txt")).toBe(false);
		expect(blocks("sed 's/foo/www/' file.txt")).toBe(false);
		expect(blocks("sed -n '/w/p' file.txt")).toBe(false);
		expect(blocks("sed 'y/w/x/' file.txt")).toBe(false);
		expect(blocks("sed -E 's|a|b|g' file.txt")).toBe(false);
		expect(blocks("sed -n '1,10p' src/index.ts")).toBe(false);
	});

	it("blocks git config writes but allows reads", () => {
		expect(findFileEditingCommand("git config demo.mark hello")).toBe(
			"`git config` (writes a config file)",
		);
		expect(blocks("git -C /repo config demo.mark hello")).toBe(true);
		expect(blocks("git config --global user.email me@example.com")).toBe(true);
		expect(blocks("git config --unset user.email")).toBe(true);
		expect(blocks("git config --add safe.directory /work")).toBe(true);
		expect(blocks("git config --edit")).toBe(true);
		expect(blocks("git config --get user.email")).toBe(false);
		expect(blocks("git config --list")).toBe(false);
		expect(blocks("git config -l")).toBe(false);
		expect(blocks("git config user.email")).toBe(false);
		expect(blocks("git config --global --get user.email")).toBe(false);
		expect(blocks("git config --type=bool core.bare")).toBe(false);
	});

	it("keeps read-only commands with escapes and quoted text passing", () => {
		expect(blocks("cat my\\ file.txt")).toBe(false);
		expect(blocks("ls src/\\*.ts")).toBe(false);
		expect(blocks("grep '=> ' src/index.ts")).toBe(false);
		expect(blocks("echo a \\> b")).toBe(false);
		expect(blocks("git status")).toBe(false);
		expect(blocks("git diff HEAD~1 -- src")).toBe(false);
		expect(blocks("find . -name '*.ts' -not -path '*/node_modules/*'")).toBe(
			false,
		);
		expect(blocks('echo "cost: $5"')).toBe(false);
	});
});

describe("findFileEditingCommand - structured commands", () => {
	it("checks structured command executables and argv", () => {
		expect(
			findFileEditingCommand({ command: "rm", args: ["-rf", "build"] }),
		).toBe("`rm`");
		expect(
			findFileEditingCommand({ command: "git", args: ["commit", "-m", "x"] }),
		).toBe("`git commit`");
		expect(findFileEditingCommand({ command: "/bin/rm", args: ["file"] })).toBe(
			"`rm`",
		);
		expect(
			findFileEditingCommand({ command: "git", args: ["status"] }),
		).toBeUndefined();
		expect(
			findFileEditingCommand({ command: "ls", args: ["-la"] }),
		).toBeUndefined();
	});

	it("does not shell-parse structured argv values", () => {
		// `>` here is a literal argument, not a shell redirection.
		expect(
			findFileEditingCommand({ command: "grep", args: [">", "file.txt"] }),
		).toBeUndefined();
	});
});

describe("findFileEditingCommand - #15986 review cases", () => {
	// Every command here was reported to write its file while returning
	// undefined from findFileEditingCommand on the head of PR #15986.
	it.each([
		// Respelled command words (ANSI-C quotes, line continuation, brace and
		// glob expansion, eval/exec).
		"t$'ouch' c1",
		"tou\\\nch c2",
		"{touch,c3}",
		"/usr/bin/tou?h c4",
		"eval touch c5",
		"exec touch c6",
		// Wrapper options that take a separate value.
		"env -u FOO touch c7",
		"timeout -s KILL 5 touch c8",
		// sed `w`/`W` without whitespace, substitution `w`, script files, and
		// shell-executing `e` command / `s///e` flag.
		"sed -n 'wc9' in",
		"sed 's/a/b/wc10' in",
		"sed -n -f w.sed in",
		"sed '1e touch c12' in",
		"sed 's/.*/touch c13/e' in",
		// Redirect forms `>|`, `<>` and `>&file`.
		"echo hi >|c14",
		": <>c15",
		"echo hi >& c16",
	])("blocks %s", (command) => {
		expect(blocks(command)).toBe(true);
	});

	it("does not flag fd duplication, closing a fd, or literal sed text", () => {
		expect(blocks("make check 2>&1 | tail -n 50")).toBe(false);
		expect(blocks("echo warn >&2")).toBe(false);
		expect(blocks("cmd >&-")).toBe(false);
		expect(blocks("sed 's/w/x/' file.txt")).toBe(false);
		expect(blocks("sed 's/foo/www/' file.txt")).toBe(false);
		expect(blocks("sed 'y/w/x/' file.txt")).toBe(false);
		expect(blocks("sed -n '1,10p' src/index.ts")).toBe(false);
	});
});

describe("findFileEditingCommand - #15986 review cases, second pass", () => {
	// Every command below was reported by the reviewer as returning undefined
	// (unblocked) on 519c263 while writing its file.
	it("scans the command line that env -S runs", () => {
		expect(findFileEditingCommand("env -S 'touch x'")).toBe("`touch`");
		expect(blocks("env -S'touch x'")).toBe(true);
		expect(blocks("env --split-string='touch x'")).toBe(true);
		// Any unambiguous long-option prefix is the same option.
		expect(blocks("env --split-str 'touch x'")).toBe(true);
		// `-S` may sit in a short-option cluster, or behind another wrapper.
		expect(blocks("env -iS 'touch x'")).toBe(true);
		expect(blocks("sudo env -S 'touch x'")).toBe(true);
		expect(blocks("timeout 5 env -S 'touch x'")).toBe(true);
		expect(blocks("echo $(env -S 'touch x')")).toBe(true);
	});

	it("keeps read-only env -S values and arguments passing", () => {
		expect(blocks("env -S 'ls -la'")).toBe(false);
		expect(blocks("env -S 'git status --short'")).toBe(false);
		expect(blocks("env -S 'grep -rn env src/'")).toBe(false);
		expect(blocks("env -u FOO ls")).toBe(false);
		expect(blocks("env -C /tmp ls")).toBe(false);
		expect(blocks("env FOO=1 ls -la")).toBe(false);
		expect(blocks("env | sort")).toBe(false);
		expect(blocks("grep -rn 'env -S' docs/")).toBe(false);
	});

	it("scans env -S for structured argv too", () => {
		expect(
			findFileEditingCommand({ command: "env", args: ["-S", "touch x"] }),
		).toBe("`touch`");
		expect(
			findFileEditingCommand({
				command: "env",
				args: ["--split-string=touch x"],
			}),
		).toBe("`touch`");
		expect(
			findFileEditingCommand({ command: "env", args: ["-S", "ls -la"] }),
		).toBeUndefined();
		expect(
			findFileEditingCommand({ command: "env", args: ["-u", "FOO", "ls"] }),
		).toBeUndefined();
	});

	it("resolves unambiguous long-option prefixes", () => {
		expect(findFileEditingCommand("sed --in 's/a/b/' a")).toBe(
			"`sed -i` (in-place edit)",
		);
		expect(blocks("sed --in-pla=.bak 's/a/b/' a")).toBe(true);
		expect(findFileEditingCommand("sed --expr='w out' in")).toBe(
			"`sed w` (writes a file)",
		);
		expect(blocks("sed --expr 'w out' in")).toBe(true);
		expect(blocks("sed --fil script.sed file.txt")).toBe(true);
		expect(findFileEditingCommand("sort --outp=x in")).toBe(
			"`sort -o` (writes a file)",
		);
		expect(blocks("sort --output=x in")).toBe(true);
		expect(blocks("sort --outp x in")).toBe(true);
	});

	it("does not resolve an ambiguous prefix the tool itself rejects", () => {
		// GNU sed reports `--f` as ambiguous between --file and
		// --follow-symlinks and exits with a usage error.
		expect(blocks("sed --f 's/a/b/' a")).toBe(false);
		expect(blocks("sed --ex 's/a/b/' f")).toBe(false);
		expect(blocks("sed --line 40 l f")).toBe(false);
		expect(blocks("sed -n '1,20p' src/index.ts")).toBe(false);
		expect(blocks("sort -t, -k2 f")).toBe(false);
		expect(blocks("sort -u names.txt")).toBe(false);
	});

	it("blocks sort output in a short-option cluster", () => {
		expect(findFileEditingCommand("sort -ro out in")).toBe(
			"`sort -o` (writes a file)",
		);
		expect(blocks("sort -uo out in")).toBe(true);
		expect(blocks("sort -to, in")).toBe(false);
	});

	it("refuses git -c, whose values can run commands", () => {
		expect(findFileEditingCommand("git -c alias.zz='!touch x' zz")).toBe(
			"`git -c` (config override)",
		);
		expect(blocks("git -c core.fsmonitor='touch x' status")).toBe(true);
		// `--config-env` is the long form of `-c`.
		expect(blocks("git --config-env=alias.zz=ZZ zz")).toBe(true);
		expect(blocks("git -C /repo -c user.name=x log -1")).toBe(true);
		expect(blocks("git -C /repo status --short")).toBe(false);
	});

	it("blocks git ref and file writers", () => {
		expect(findFileEditingCommand("git tag t")).toBe(
			"`git tag` (writes a ref)",
		);
		expect(findFileEditingCommand("git branch b")).toBe(
			"`git branch` (writes a ref)",
		);
		expect(blocks("git tag -d v1")).toBe(true);
		expect(blocks("git tag -a v1 -m msg")).toBe(true);
		expect(blocks("git branch -m old new")).toBe(true);
		expect(blocks("git branch -d topic")).toBe(true);
		expect(blocks("git branch --set-upstream-to=origin/main")).toBe(true);
		expect(findFileEditingCommand("git update-ref refs/heads/z HEAD")).toBe(
			"`git update-ref`",
		);
		expect(findFileEditingCommand("git format-patch -o d -1")).toBe(
			"`git format-patch` (writes patch files)",
		);
		expect(findFileEditingCommand("git archive -o x.tar HEAD")).toBe(
			"`git archive -o` (writes a file)",
		);
		expect(findFileEditingCommand("git bundle create x.b HEAD")).toBe(
			"`git bundle` (writes a bundle file)",
		);
	});

	it("keeps read-only ref listings and file streams passing", () => {
		expect(blocks("git branch")).toBe(false);
		expect(blocks("git branch -a")).toBe(false);
		expect(blocks("git branch -v")).toBe(false);
		expect(blocks("git branch --list 'feat*'")).toBe(false);
		expect(blocks("git branch --merged")).toBe(false);
		expect(blocks("git tag")).toBe(false);
		expect(blocks("git tag -l 'v*'")).toBe(false);
		expect(blocks("git tag -n5")).toBe(false);
		expect(blocks("git tag -v v1")).toBe(false);
		expect(blocks("git tag --contains HEAD")).toBe(false);
		expect(blocks("git format-patch -1 --stdout")).toBe(false);
		expect(blocks("git archive HEAD")).toBe(false);
		expect(blocks("git archive --output=/tmp/x.tar HEAD")).toBe(false);
		expect(blocks("git bundle verify b.bundle")).toBe(false);
		expect(blocks("git bundle list-heads b.bundle")).toBe(false);
		expect(blocks("git status --short")).toBe(false);
	});

	it("blocks coreutils that write a positional output", () => {
		expect(findFileEditingCommand("uniq in out")).toBe(
			"`uniq` (writes a file)",
		);
		expect(blocks("uniq -f 0 in out")).toBe(true);
		expect(findFileEditingCommand("split -l1 in p")).toBe("`split`");
		expect(findFileEditingCommand("csplit in 1")).toBe("`csplit`");
		expect(findFileEditingCommand("tar -cf x.tar a")).toBe(
			"`tar` (writes files)",
		);
		expect(blocks("tar cf x.tar a")).toBe(true);
		expect(blocks("tar --extract -f y.tar")).toBe(true);
		expect(blocks("tar --cre -f z.tar a")).toBe(true);
		expect(blocks("tar --delete -f z.tar a")).toBe(true);
	});

	it("keeps read-only uniq and tar forms passing", () => {
		expect(blocks("uniq in")).toBe(false);
		expect(blocks("uniq -c in")).toBe(false);
		expect(blocks("uniq -f 2 in")).toBe(false);
		expect(blocks("uniq --count in")).toBe(false);
		expect(blocks("tar -tf x.tar")).toBe(false);
		expect(blocks("tar -tzf x.tar.gz")).toBe(false);
		expect(blocks("tar --list -f x.tar")).toBe(false);
		expect(blocks("tar -xOf x.tar")).toBe(false);
		expect(blocks("tar xOf y.tar")).toBe(false);
		expect(blocks("tar --to-stdout -xf x.tar")).toBe(false);
		expect(blocks("tar -dvf y.tar")).toBe(false);
		expect(blocks("tar --exclude='*.log' -tf x.tar")).toBe(false);
	});
});

describe("formatPlanModeBlockedCommandError", () => {
	it("names the offending construct and the plan-mode contract", () => {
		const message = formatPlanModeBlockedCommandError("`rm`");
		expect(message).toContain("`rm`");
		expect(message).toContain("PLAN MODE");
		expect(message).toContain("not executed");
		expect(message).toContain("act mode");
	});
});
