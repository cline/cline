import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
	accessSync,
	type Dirent,
	existsSync,
	constants as fsConstants,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
} from "node:fs";
import { cp, mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import {
	basename,
	delimiter,
	dirname,
	extname,
	join,
	relative,
	resolve,
} from "node:path";
import { toPosixSeparators } from "@cline/shared";
import {
	isPluginModulePath,
	resolveClineDir,
	resolvePluginModuleEntries,
} from "@cline/shared/storage";
import {
	type McpServerRegistration,
	resolveDefaultMcpSettingsPath,
	resolveMcpServerRegistrations,
} from "../extensions/mcp";
import {
	type PluginMcpSettingsSyncResult,
	syncPluginMcpServersToSettings,
} from "./plugin-mcp-settings";

export type PluginPackageManager = "npm" | "pnpm" | "bun";

export interface ResolvedPluginInstaller {
	command: string;
	packageManager: PluginPackageManager;
}

export interface PluginInstallOptions {
	source: string;
	sourceType?: PluginInstallSourceType;
	cwd?: string;
	force?: boolean;
	npmCommand?: string;
	officialPluginsRepo?: string;
}

export interface PluginInstallResult {
	source: string;
	installPath: string;
	entryPaths: string[];
	mcpSyncFailures: PluginMcpSettingsSyncResult["failures"];
	mcpOAuthCandidates: PluginMcpOAuthCandidate[];
}

export interface PluginMcpOAuthCandidate {
	name: string;
	pluginName: string;
	pluginPath: string;
	transportType: "sse" | "streamableHttp";
	lastError?: string;
}

export type ParsedPluginSource =
	| {
			type: "npm";
			spec: string;
			name: string;
	  }
	| {
			type: "git";
			repo: string;
			ref?: string;
			host: string;
			path: string;
	  }
	| {
			type: "remote";
			url: string;
			filename: string;
	  }
	| {
			type: "local";
			path: string;
	  }
	| {
			type: "official";
			slug: string;
	  };

export type PluginInstallSourceType = "npm" | "git" | "local" | "remote";

interface PluginPackageManifest {
	cline?: {
		plugins?: Array<{ paths?: string[] } | string>;
	};
	dependencies?: Record<string, string>;
	devDependencies?: Record<string, string>;
	optionalDependencies?: Record<string, string>;
	peerDependencies?: Record<string, string>;
	peerDependenciesMeta?: Record<string, unknown>;
}

const INSTALLS_DIRECTORY_NAME = "_installed";
const PACKAGE_DIRECTORY_NAME = "package";
const OFFICIAL_PLUGINS_REPO = "https://github.com/cline/plugins.git";
const REMOTE_PLUGIN_FETCH_TIMEOUT_MS = 30_000;
const REMOTE_PLUGIN_MAX_BYTES = 10 * 1024 * 1024;
const HOST_PROVIDED_SDK_PREFIX = "@cline/";
const DEPENDENCY_FIELDS = [
	"dependencies",
	"devDependencies",
	"optionalDependencies",
	"peerDependencies",
] as const;
const WRAPPER_PACKAGE_JSON = {
	name: "cline-installed-plugin",
	private: true,
	cline: {
		plugins: [] as Array<{ paths: string[] }>,
	},
};

function resolveHomePath(value: string): string {
	if (value === "~") {
		return homedir();
	}
	if (value.startsWith("~/")) {
		return join(homedir(), value.slice(2));
	}
	return value;
}

function hashSource(source: string): string {
	return createHash("sha256").update(source).digest("hex").slice(0, 12);
}

function trimDashes(value: string): string {
	let start = 0;
	while (start < value.length && value[start] === "-") {
		start++;
	}
	let end = value.length;
	while (end > start && value[end - 1] === "-") {
		end--;
	}
	return value.slice(start, end);
}

function sanitizeSegment(value: string): string {
	let output = "";
	let previousDash = false;
	const input = value.startsWith("@") ? value.slice(1) : value;
	for (const char of input.slice(0, 256)) {
		const isAllowed =
			(char >= "a" && char <= "z") ||
			(char >= "A" && char <= "Z") ||
			(char >= "0" && char <= "9") ||
			char === "." ||
			char === "_" ||
			char === "-";
		if (isAllowed) {
			output += char;
			previousDash = char === "-";
		} else if (!previousDash) {
			output += "-";
			previousDash = true;
		}
		if (output.length >= 80) {
			break;
		}
	}
	const sanitized = trimDashes(output);
	return sanitized || "plugin";
}

export function isOfficialPluginSlug(source: string): boolean {
	return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(source.trim());
}

function resolveOfficialPluginsRepo(override: string | undefined): string {
	return override?.trim() || OFFICIAL_PLUGINS_REPO;
}

function parseNpmSpec(spec: string): { name: string } {
	const trimmed = spec.trim();
	const match = trimmed.match(/^(@?[^@/]+(?:\/[^@/]+)?)(?:@.+)?$/);
	if (!match?.[1]) {
		throw new Error(`Invalid npm plugin source: npm:${spec}`);
	}
	return { name: match[1] };
}

function looksLikeHostnamePath(source: string): boolean {
	if (
		source.startsWith(".") ||
		source.startsWith("/") ||
		source === "~" ||
		source.startsWith("~/") ||
		/^[A-Za-z]:[\\/]|^\\\\/.test(source)
	) {
		return false;
	}
	const [host, ...pathParts] = source.split("/");
	return (
		!!host &&
		pathParts.length >= 2 &&
		host.includes(".") &&
		!host.startsWith(".") &&
		!host.endsWith(".")
	);
}

function splitGitRef(input: string): { repo: string; ref?: string } {
	const scpLike = input.match(/^git@([^:]+):(.+)$/);
	if (scpLike) {
		const path = scpLike[2] ?? "";
		const refAt = path.indexOf("@");
		if (refAt < 0) {
			return { repo: input };
		}
		return {
			repo: `git@${scpLike[1]}:${path.slice(0, refAt)}`,
			ref: path.slice(refAt + 1) || undefined,
		};
	}
	if (input.includes("://")) {
		try {
			const parsed = new URL(input);
			const path = parsed.pathname.replace(/^\/+/, "");
			const refAt = path.indexOf("@");
			if (refAt < 0) {
				return { repo: input };
			}
			parsed.pathname = `/${path.slice(0, refAt)}`;
			return {
				repo: parsed.toString().replace(/\/$/, ""),
				ref: path.slice(refAt + 1) || undefined,
			};
		} catch {
			return { repo: input };
		}
	}
	const slash = input.indexOf("/");
	if (slash < 0) {
		return { repo: input };
	}
	const host = input.slice(0, slash);
	const path = input.slice(slash + 1);
	const refAt = path.indexOf("@");
	if (refAt < 0) {
		return { repo: input };
	}
	return {
		repo: `${host}/${path.slice(0, refAt)}`,
		ref: path.slice(refAt + 1) || undefined,
	};
}

function decodePathSegment(value: string): string {
	try {
		return decodeURIComponent(value);
	} catch {
		return value;
	}
}

function filenameFromUrlPath(pathname: string): string {
	const filename = basename(decodePathSegment(pathname));
	return filename || "plugin";
}

function isGitHubFilePath(pathname: string): boolean {
	const parts = pathname.split("/").filter(Boolean);
	return parts.length >= 5 && (parts[2] === "blob" || parts[2] === "raw");
}

function normalizeRemotePluginFileUrl(
	source: string,
): Extract<ParsedPluginSource, { type: "remote" }> | null {
	if (!/^https?:\/\//i.test(source)) {
		return null;
	}
	let parsed: URL;
	try {
		parsed = new URL(source);
	} catch {
		return null;
	}

	const host = parsed.hostname.toLowerCase();
	const filename = filenameFromUrlPath(parsed.pathname);
	const isPluginFile = isPluginModulePath(filename);
	const isGitHubFile =
		(host === "github.com" || host === "www.github.com") &&
		isGitHubFilePath(parsed.pathname);

	if (parsed.protocol !== "https:") {
		if (isGitHubFile || host === "raw.githubusercontent.com" || isPluginFile) {
			throw new Error(`Remote plugin file URLs must use https: ${source}`);
		}
		return null;
	}

	if (host === "github.com" || host === "www.github.com") {
		const parts = parsed.pathname.split("/").filter(Boolean);
		if (!isGitHubFile) {
			return null;
		}
		if (!isPluginFile) {
			throw new Error(`Remote plugin file must be .js or .ts: ${source}`);
		}
		const rawParts = [parts[0], parts[1], ...parts.slice(3)];
		return {
			type: "remote",
			url: `https://raw.githubusercontent.com/${rawParts.join("/")}`,
			filename,
		};
	}

	if (host === "raw.githubusercontent.com") {
		if (!isPluginFile) {
			throw new Error(`Remote plugin file must be .js or .ts: ${source}`);
		}
		return { type: "remote", url: parsed.toString(), filename };
	}

	if (!isPluginFile) {
		return null;
	}
	return { type: "remote", url: parsed.toString(), filename };
}

function parseGitSource(
	source: string,
	options: { force?: boolean } = {},
): ParsedPluginSource | null {
	const trimmed = source.trim();
	const hasGitPrefix =
		trimmed.startsWith("git:") && !trimmed.startsWith("git://");
	const raw = hasGitPrefix ? trimmed.slice("git:".length).trim() : trimmed;
	if (!options.force && !hasGitPrefix && !/^(https?|ssh|git):\/\//i.test(raw)) {
		return null;
	}
	const { repo, ref } = splitGitRef(raw);
	let host = "";
	let repoPath = "";
	if (repo.startsWith("git@")) {
		const match = repo.match(/^git@([^:]+):(.+)$/);
		host = match?.[1] ?? "";
		repoPath = match?.[2] ?? "";
	} else if (/^(https?|ssh|git):\/\//i.test(repo)) {
		const parsed = new URL(repo);
		host = parsed.hostname;
		repoPath = parsed.pathname.replace(/^\/+/, "");
	} else {
		const slash = repo.indexOf("/");
		if (slash < 0) {
			return null;
		}
		host = repo.slice(0, slash);
		repoPath = repo.slice(slash + 1);
	}
	const normalizedPath = repoPath.replace(/\.git$/, "").replace(/^\/+/, "");
	if (!host || !normalizedPath || normalizedPath.split("/").length < 2) {
		return null;
	}
	const cloneRepo =
		repo.startsWith("git@") || /^(https?|ssh|git):\/\//i.test(repo)
			? repo
			: `https://${repo}`;
	return {
		type: "git",
		repo: cloneRepo,
		ref,
		host,
		path: normalizedPath,
	};
}

export function parsePluginSource(
	source: string,
	sourceType?: PluginInstallSourceType,
): ParsedPluginSource {
	const trimmed = source.trim();
	if (!trimmed) {
		throw new Error("plugin install requires a source");
	}
	if (sourceType === "npm") {
		const spec = trimmed.startsWith("npm:")
			? trimmed.slice("npm:".length).trim()
			: trimmed;
		const { name } = parseNpmSpec(spec);
		return { type: "npm", spec, name };
	}
	if (sourceType === "git") {
		const git = parseGitSource(trimmed, { force: true });
		if (!git) {
			throw new Error(`Invalid git plugin source: ${source}`);
		}
		return git;
	}
	if (sourceType === "local") {
		return { type: "local", path: source };
	}
	if (sourceType === "remote") {
		const remote = normalizeRemotePluginFileUrl(trimmed);
		if (!remote) {
			throw new Error(`Invalid remote plugin source: ${source}`);
		}
		return remote;
	}
	if (trimmed.startsWith("npm:")) {
		const spec = trimmed.slice("npm:".length).trim();
		const { name } = parseNpmSpec(spec);
		return { type: "npm", spec, name };
	}
	const localPathLike =
		trimmed.startsWith(".") ||
		trimmed.startsWith("/") ||
		trimmed === "~" ||
		trimmed.startsWith("~/") ||
		/^[A-Za-z]:[\\/]|^\\\\/.test(trimmed);
	if (localPathLike) {
		return { type: "local", path: source };
	}
	const remote = normalizeRemotePluginFileUrl(trimmed);
	if (remote) {
		return remote;
	}
	const git = parseGitSource(trimmed);
	if (git) {
		return git;
	}
	if (isOfficialPluginSlug(trimmed)) {
		return { type: "official", slug: trimmed };
	}
	if (looksLikeHostnamePath(trimmed)) {
		throw new Error(
			`Unrecognized plugin source "${source}". Use --git for hostname-style repositories or pass an explicit local path such as ./github.com/owner/repo.`,
		);
	}
	return { type: "local", path: source };
}

function getPluginRoot(cwd: string | undefined): string {
	return cwd
		? join(cwd, ".cline", "plugins")
		: join(resolveClineDir(), "plugins");
}

function getInstallPath(
	pluginRoot: string,
	parsed: ParsedPluginSource,
	sourceKey: string,
): string {
	if (parsed.type === "npm") {
		return join(
			pluginRoot,
			INSTALLS_DIRECTORY_NAME,
			"npm",
			`${sanitizeSegment(parsed.name)}-${hashSource(sourceKey)}`,
		);
	}
	if (parsed.type === "git") {
		return join(
			pluginRoot,
			INSTALLS_DIRECTORY_NAME,
			"git",
			sanitizeSegment(parsed.host),
			`${sanitizeSegment(parsed.path)}-${hashSource(sourceKey)}`,
		);
	}
	if (parsed.type === "remote") {
		return join(
			pluginRoot,
			INSTALLS_DIRECTORY_NAME,
			"remote",
			`${sanitizeSegment(parsed.filename)}-${hashSource(sourceKey)}`,
		);
	}
	if (parsed.type === "official") {
		return join(
			pluginRoot,
			INSTALLS_DIRECTORY_NAME,
			"official",
			`${sanitizeSegment(parsed.slug)}-${hashSource(sourceKey)}`,
		);
	}
	return join(
		pluginRoot,
		INSTALLS_DIRECTORY_NAME,
		"local",
		`${sanitizeSegment(basename(resolveHomePath(parsed.path)))}-${hashSource(sourceKey)}`,
	);
}

function getInstallSourceKey(
	parsed: ParsedPluginSource,
	cwd: string,
	officialPluginsRepo: string,
): string {
	if (parsed.type === "npm") {
		return `npm:${parsed.spec}`;
	}
	if (parsed.type === "git") {
		return `git:${parsed.repo}${parsed.ref ? `#${parsed.ref}` : ""}`;
	}
	if (parsed.type === "remote") {
		return `remote:${parsed.url}`;
	}
	if (parsed.type === "official") {
		return `official:${officialPluginsRepo}#plugins/${parsed.slug}`;
	}
	return `local:${resolve(cwd, resolveHomePath(parsed.path))}`;
}

function getWrapperPackageName(
	parsed: ParsedPluginSource,
	cwd: string,
): string {
	if (parsed.type === "npm") {
		return parsed.name;
	}
	if (parsed.type === "git") {
		return sanitizeSegment(basename(parsed.path));
	}
	if (parsed.type === "remote") {
		return sanitizeSegment(basename(parsed.filename, extname(parsed.filename)));
	}
	if (parsed.type === "official") {
		return parsed.slug;
	}
	return sanitizeSegment(basename(resolve(cwd, resolveHomePath(parsed.path))));
}

function getPathEntries(env: NodeJS.ProcessEnv): string[] {
	const pathValue = env.PATH ?? env.Path ?? env.path;
	if (!pathValue) {
		return [];
	}
	return pathValue
		.split(delimiter)
		.map((entry) => entry.trim().replace(/^"(.*)"$/u, "$1"))
		.filter((entry) => entry.length > 0);
}

function pathExists(candidatePath: string, platform: NodeJS.Platform): boolean {
	try {
		accessSync(
			candidatePath,
			platform === "win32" ? fsConstants.F_OK : fsConstants.X_OK,
		);
		return true;
	} catch {
		return false;
	}
}

function isCommandAvailableOnPath(
	command: string,
	env: NodeJS.ProcessEnv = process.env,
	platform: NodeJS.Platform = process.platform,
): boolean {
	const commandHasExtension = extname(command).length > 0;
	const pathExtensions =
		platform === "win32"
			? (env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM")
					.split(";")
					.filter((extension) => extension.length > 0)
			: [];

	for (const pathEntry of getPathEntries(env)) {
		const commandPath = join(pathEntry, command);
		if (pathExists(commandPath, platform)) {
			return true;
		}
		if (!commandHasExtension && platform === "win32") {
			for (const extension of pathExtensions) {
				if (pathExists(`${commandPath}${extension}`, platform)) {
					return true;
				}
			}
		}
	}

	return false;
}

export function resolvePackageManagerKind(
	command: string,
): PluginPackageManager {
	const name = basename(command)
		.toLowerCase()
		.replace(/\.(?:cmd|bat|exe|com)$/u, "");
	if (name === "pnpm") {
		return "pnpm";
	}
	if (name === "bun") {
		return "bun";
	}
	return "npm";
}

export function resolvePluginInstaller(
	explicitCommand?: string,
	env: NodeJS.ProcessEnv = process.env,
	platform: NodeJS.Platform = process.platform,
): ResolvedPluginInstaller {
	const override = explicitCommand?.trim() || env.CLINE_NPM_COMMAND?.trim();
	if (override) {
		return {
			command: override,
			packageManager: resolvePackageManagerKind(override),
		};
	}

	for (const packageManager of ["npm", "pnpm", "bun"] as const) {
		const command =
			platform === "win32" && packageManager !== "bun"
				? `${packageManager}.cmd`
				: packageManager;
		if (
			isCommandAvailableOnPath(command, env, platform) ||
			(platform === "win32" &&
				command !== packageManager &&
				isCommandAvailableOnPath(packageManager, env, platform))
		) {
			return { command, packageManager };
		}
	}

	throw new Error(
		"No supported package manager found on PATH (tried npm, pnpm, bun). Install one or set CLINE_NPM_COMMAND.",
	);
}

export function buildInstallNpmPackageArgs(
	packageManager: PluginPackageManager,
	spec: string,
	packageRoot: string,
): string[] {
	if (packageManager === "pnpm") {
		return [
			"add",
			spec,
			"--dir",
			packageRoot,
			"--prod",
			"--node-linker=hoisted",
		];
	}
	if (packageManager === "bun") {
		return ["add", spec, "--production", "--cwd", packageRoot];
	}
	return [
		"install",
		spec,
		"--prefix",
		packageRoot,
		"--omit=dev",
		"--omit=peer",
		"--legacy-peer-deps",
		"--no-audit",
		"--no-fund",
		"--package-lock=false",
	];
}

export function buildInstallPackageDependenciesArgs(
	packageManager: PluginPackageManager,
): string[] {
	if (packageManager === "pnpm") {
		return [
			"install",
			"--prod",
			"--no-frozen-lockfile",
			"--node-linker=hoisted",
		];
	}
	if (packageManager === "bun") {
		return ["install", "--production"];
	}
	return [
		"install",
		"--omit=dev",
		"--omit=peer",
		"--legacy-peer-deps",
		"--no-audit",
		"--no-fund",
		"--package-lock=false",
	];
}

async function runCommand(
	command: string,
	args: string[],
	options: { cwd?: string } = {},
): Promise<void> {
	const ext = extname(command).toLowerCase();
	const needsCmdOnWin =
		process.platform === "win32" && (ext === ".cmd" || ext === ".bat");
	const spawnCommand = needsCmdOnWin
		? (process.env.ComSpec ?? "cmd.exe")
		: command;
	const spawnArgs = needsCmdOnWin ? ["/d", "/c", command, ...args] : args;
	await new Promise<void>((resolvePromise, reject) => {
		const child = spawn(spawnCommand, spawnArgs, {
			cwd: options.cwd,
			stdio: ["ignore", "ignore", "pipe"],
			env: process.env,
			// Prevent a console window from flashing on Windows.
			windowsHide: true,
		});
		let stderr = "";
		child.stderr.on("data", (chunk) => {
			stderr += String(chunk);
		});
		child.on("error", reject);
		child.on("close", (code) => {
			if (code === 0) {
				resolvePromise();
				return;
			}
			const details = stderr.trim();
			reject(
				new Error(
					`${command} ${args.join(" ")} failed with exit code ${code}${details ? `: ${details}` : ""}`,
				),
			);
		});
	});
}

function readPackageManifest(
	packageRoot: string,
): PluginPackageManifest | null {
	const packageJsonPath = join(packageRoot, "package.json");
	if (!existsSync(packageJsonPath)) {
		return null;
	}
	try {
		return JSON.parse(
			readFileSync(packageJsonPath, "utf8"),
		) as PluginPackageManifest;
	} catch {
		return null;
	}
}

function getManifestPaths(manifest: PluginPackageManifest | null): string[] {
	const entries = manifest?.cline?.plugins;
	if (!Array.isArray(entries)) {
		return [];
	}
	return entries.flatMap((entry) => {
		if (typeof entry === "string") {
			return [entry];
		}
		return entry.paths ?? [];
	});
}

async function removeHostProvidedSdkDependencies(
	packageRoot: string,
): Promise<void> {
	const packageJsonPath = join(packageRoot, "package.json");
	const manifest = readPackageManifest(packageRoot);
	if (!manifest) {
		return;
	}
	let changed = false;
	for (const field of DEPENDENCY_FIELDS) {
		const dependencies = manifest[field];
		if (!dependencies || typeof dependencies !== "object") {
			continue;
		}
		for (const dependencyName of Object.keys(dependencies)) {
			if (!dependencyName.startsWith(HOST_PROVIDED_SDK_PREFIX)) {
				continue;
			}
			delete dependencies[dependencyName];
			delete manifest.peerDependenciesMeta?.[dependencyName];
			changed = true;
		}
		if (Object.keys(dependencies).length === 0) {
			delete manifest[field];
		}
	}
	if (manifest.peerDependenciesMeta) {
		for (const dependencyName of Object.keys(manifest.peerDependenciesMeta)) {
			if (!dependencyName.startsWith(HOST_PROVIDED_SDK_PREFIX)) {
				continue;
			}
			delete manifest.peerDependenciesMeta[dependencyName];
			changed = true;
		}
		if (Object.keys(manifest.peerDependenciesMeta).length === 0) {
			delete manifest.peerDependenciesMeta;
		}
	}
	if (!changed) {
		return;
	}
	await writeFile(
		packageJsonPath,
		`${JSON.stringify(manifest, null, 2)}\n`,
		"utf8",
	);
}

function removeInstalledHostProvidedSdkDependencies(
	packageRoot: string,
	preservePackageName?: string,
): void {
	const clineScopeDir = join(packageRoot, "node_modules", "@cline");
	if (!existsSync(clineScopeDir)) {
		return;
	}
	for (const entry of statSafeReadDir(clineScopeDir)) {
		const packageName = `@cline/${entry.name}`;
		if (packageName === preservePackageName) {
			continue;
		}
		rmSync(join(clineScopeDir, entry.name), {
			recursive: true,
			force: true,
		});
	}
}

function collectPluginEntries(packageRoot: string): string[] {
	const manifestPaths = getManifestPaths(readPackageManifest(packageRoot))
		.map((entry) => resolve(packageRoot, entry))
		.filter(
			(entry) =>
				existsSync(entry) &&
				statSync(entry).isFile() &&
				isPluginModulePath(entry),
		);
	if (manifestPaths.length > 0) {
		return manifestPaths;
	}
	const directEntries = resolvePluginModuleEntries(packageRoot);
	if (directEntries?.length) {
		return directEntries;
	}
	const entries: string[] = [];
	const stack = [packageRoot];
	while (stack.length > 0) {
		const current = stack.pop();
		if (!current) {
			continue;
		}
		for (const entry of statSafeReadDir(current)) {
			const entryPath = join(current, entry.name);
			if (entry.name === "node_modules" || entry.name === ".git") {
				continue;
			}
			if (entry.isDirectory()) {
				stack.push(entryPath);
				continue;
			}
			if (
				entry.isFile() &&
				!entry.name.startsWith(".") &&
				isPluginModulePath(entryPath)
			) {
				entries.push(entryPath);
			}
		}
	}
	return entries.sort((left, right) => left.localeCompare(right));
}

function statSafeReadDir(dir: string): Dirent[] {
	try {
		return readdirSync(dir, { withFileTypes: true });
	} catch {
		return [];
	}
}

function toWrapperEntryPaths(
	wrapperRoot: string,
	packageRoot: string,
): string[] {
	const entries = collectPluginEntries(packageRoot);
	if (entries.length === 0) {
		throw new Error(`No plugin entry files found in ${packageRoot}`);
	}
	return entries.map(
		(entry) => `./${toPosixSeparators(relative(wrapperRoot, entry))}`,
	);
}

async function writeWrapperManifest(
	wrapperRoot: string,
	packageRoot: string,
	packageName: string,
): Promise<string[]> {
	const entryPaths = toWrapperEntryPaths(wrapperRoot, packageRoot);
	await writeFile(
		join(wrapperRoot, "package.json"),
		JSON.stringify(
			{
				...WRAPPER_PACKAGE_JSON,
				name: packageName,
				cline: {
					plugins: [{ paths: entryPaths }],
				},
			},
			null,
			2,
		),
		"utf8",
	);
	return entryPaths;
}

async function installNpmPackage(
	parsed: Extract<ParsedPluginSource, { type: "npm" }>,
	stagingRoot: string,
	installer: ResolvedPluginInstaller,
): Promise<string> {
	const packageRoot = join(stagingRoot, PACKAGE_DIRECTORY_NAME);
	await mkdir(packageRoot, { recursive: true });
	await writeFile(
		join(packageRoot, "package.json"),
		JSON.stringify({ name: "cline-plugin-install", private: true }, null, 2),
		"utf8",
	);
	await runCommand(
		installer.command,
		buildInstallNpmPackageArgs(
			installer.packageManager,
			parsed.spec,
			packageRoot,
		),
	);
	removeInstalledHostProvidedSdkDependencies(packageRoot, parsed.name);
	return join(packageRoot, "node_modules", parsed.name);
}

async function installPackageDependencies(
	packageRoot: string,
	installer: ResolvedPluginInstaller,
): Promise<void> {
	if (!existsSync(join(packageRoot, "package.json"))) {
		return;
	}
	await removeHostProvidedSdkDependencies(packageRoot);
	await runCommand(
		installer.command,
		buildInstallPackageDependenciesArgs(installer.packageManager),
		{ cwd: packageRoot },
	);
}

async function installGitPackage(
	parsed: Extract<ParsedPluginSource, { type: "git" }>,
	stagingRoot: string,
	installer: ResolvedPluginInstaller,
): Promise<string> {
	if (parsed.ref?.startsWith("-")) {
		throw new Error(`Invalid git ref "${parsed.ref}".`);
	}
	const packageRoot = join(stagingRoot, PACKAGE_DIRECTORY_NAME);
	const cloneArgs = ["clone", "--filter=blob:none"];
	if (parsed.ref) {
		cloneArgs.push("--branch", parsed.ref);
	}
	cloneArgs.push("--", parsed.repo, packageRoot);
	try {
		await runCommand("git", cloneArgs);
	} catch (error) {
		if (!parsed.ref) {
			throw error;
		}
		await runCommand("git", [
			"clone",
			"--filter=blob:none",
			"--",
			parsed.repo,
			packageRoot,
		]);
		await runCommand("git", ["checkout", "--detach", parsed.ref], {
			cwd: packageRoot,
		});
	}
	await installPackageDependencies(packageRoot, installer);
	return packageRoot;
}

async function installOfficialPlugin(
	parsed: Extract<ParsedPluginSource, { type: "official" }>,
	stagingRoot: string,
	installer: ResolvedPluginInstaller,
	officialPluginsRepo: string,
): Promise<string> {
	const repoRoot = join(stagingRoot, "repo");
	await runCommand("git", [
		"clone",
		"--filter=blob:none",
		"--depth",
		"1",
		"--",
		officialPluginsRepo,
		repoRoot,
	]);

	const sourceRoot = join(repoRoot, "plugins", parsed.slug);
	if (!existsSync(sourceRoot) || !statSync(sourceRoot).isDirectory()) {
		throw new Error(
			`Official Cline plugin "${parsed.slug}" was not found at plugins/${parsed.slug} in ${officialPluginsRepo}`,
		);
	}

	const packageRoot = join(stagingRoot, PACKAGE_DIRECTORY_NAME);
	await cp(sourceRoot, packageRoot, {
		recursive: true,
		filter: (sourcePath) => {
			const name = basename(sourcePath);
			return name !== ".git" && name !== "node_modules";
		},
	});
	rmSync(repoRoot, { recursive: true, force: true });
	await installPackageDependencies(packageRoot, installer);
	return packageRoot;
}

function remotePluginSizeLimitError(url: string): Error {
	return new Error(
		`Remote plugin file from ${url} exceeds the ${REMOTE_PLUGIN_MAX_BYTES} byte limit`,
	);
}

function getContentLength(response: Response): number | undefined {
	const raw = response.headers.get("content-length");
	if (!raw) {
		return undefined;
	}
	const value = Number(raw);
	if (!Number.isFinite(value) || value < 0) {
		return undefined;
	}
	return value;
}

async function readRemotePluginBody(
	response: Response,
	url: string,
): Promise<Buffer> {
	const contentLength = getContentLength(response);
	if (contentLength !== undefined && contentLength > REMOTE_PLUGIN_MAX_BYTES) {
		throw remotePluginSizeLimitError(url);
	}

	if (!response.body) {
		const body = Buffer.from(await response.text(), "utf8");
		if (body.byteLength > REMOTE_PLUGIN_MAX_BYTES) {
			throw remotePluginSizeLimitError(url);
		}
		return body;
	}

	const reader = response.body.getReader();
	const chunks: Buffer[] = [];
	let received = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) {
				break;
			}
			const chunk = Buffer.from(value);
			received += chunk.byteLength;
			if (received > REMOTE_PLUGIN_MAX_BYTES) {
				await reader.cancel().catch(() => undefined);
				throw remotePluginSizeLimitError(url);
			}
			chunks.push(chunk);
		}
		return Buffer.concat(chunks, received);
	} finally {
		reader.releaseLock();
	}
}

async function installRemoteFile(
	parsed: Extract<ParsedPluginSource, { type: "remote" }>,
	stagingRoot: string,
): Promise<string> {
	const controller = new AbortController();
	const timeout = setTimeout(() => {
		controller.abort();
	}, REMOTE_PLUGIN_FETCH_TIMEOUT_MS);
	try {
		const response = await fetch(parsed.url, { signal: controller.signal });
		if (!response.ok) {
			const suffix = response.statusText ? ` ${response.statusText}` : "";
			throw new Error(
				`Failed to download plugin file from ${parsed.url}: ${response.status}${suffix}`,
			);
		}
		const body = await readRemotePluginBody(response, parsed.url);
		mkdirSync(stagingRoot, { recursive: true });
		await writeFile(join(stagingRoot, parsed.filename), body);
		return stagingRoot;
	} catch (error) {
		if (error instanceof Error && error.name === "AbortError") {
			throw new Error(
				`Timed out downloading plugin file from ${parsed.url} after ${REMOTE_PLUGIN_FETCH_TIMEOUT_MS}ms`,
			);
		}
		throw error;
	} finally {
		clearTimeout(timeout);
	}
}

async function installLocalPackage(
	parsed: Extract<ParsedPluginSource, { type: "local" }>,
	stagingRoot: string,
	cwd: string,
	installer: ResolvedPluginInstaller,
): Promise<string> {
	const absolutePath = resolve(cwd, resolveHomePath(parsed.path));
	if (!existsSync(absolutePath)) {
		throw new Error(`Plugin source path does not exist: ${absolutePath}`);
	}
	const stats = statSync(absolutePath);
	if (stats.isFile()) {
		if (!isPluginModulePath(absolutePath)) {
			throw new Error(`Plugin file must be .js or .ts: ${absolutePath}`);
		}
		mkdirSync(stagingRoot, { recursive: true });
		const targetPath = join(stagingRoot, basename(absolutePath));
		await cp(absolutePath, targetPath);
		return stagingRoot;
	}
	if (!stats.isDirectory()) {
		throw new Error(
			`Plugin source must be a file or directory: ${absolutePath}`,
		);
	}
	const packageRoot = join(stagingRoot, PACKAGE_DIRECTORY_NAME);
	await cp(absolutePath, packageRoot, {
		recursive: true,
		filter: (sourcePath) => {
			const name = basename(sourcePath);
			return name !== ".git" && name !== "node_modules";
		},
	});
	await installPackageDependencies(packageRoot, installer);
	return packageRoot;
}

function assertCanInstall(targetPath: string, force: boolean): void {
	if (existsSync(targetPath) && !force) {
		throw new Error(
			`Plugin is already installed at ${targetPath}. Use --force to replace it.`,
		);
	}
}

function replaceInstallPath(
	stagingRoot: string,
	installPath: string,
	force: boolean,
): void {
	mkdirSync(dirname(installPath), { recursive: true });
	if (!existsSync(installPath)) {
		renameSync(stagingRoot, installPath);
		return;
	}
	if (!force) {
		throw new Error(
			`Plugin is already installed at ${installPath}. Use --force to replace it.`,
		);
	}

	const backupPath = join(
		dirname(installPath),
		`.replace-${basename(installPath)}-${Date.now()}-${process.pid}-${hashSource(
			`${installPath}:${Math.random()}`,
		)}`,
	);
	renameSync(installPath, backupPath);
	try {
		renameSync(stagingRoot, installPath);
	} catch (error) {
		if (!existsSync(installPath) && existsSync(backupPath)) {
			renameSync(backupPath, installPath);
		}
		throw error;
	}
	try {
		rmSync(backupPath, { recursive: true, force: true });
	} catch {
		// The replacement already succeeded; leftover backup cleanup is best effort.
	}
}

function hasStaticHeaders(registration: McpServerRegistration): boolean {
	const transport = registration.transport;
	if (transport.type === "stdio") {
		return false;
	}
	return (
		transport.headers !== undefined && Object.keys(transport.headers).length > 0
	);
}

function hasOAuthAccessToken(registration: McpServerRegistration): boolean {
	const accessToken = registration.oauth?.tokens?.access_token;
	return typeof accessToken === "string" && accessToken.trim().length > 0;
}

function getPluginOwner(
	registration: McpServerRegistration,
): { pluginName: string; pluginPath: string } | undefined {
	const metadata = registration.metadata;
	if (
		!metadata ||
		metadata.source !== "plugin" ||
		typeof metadata.pluginName !== "string" ||
		typeof metadata.pluginPath !== "string"
	) {
		return undefined;
	}
	return {
		pluginName: metadata.pluginName,
		pluginPath: metadata.pluginPath,
	};
}

export function collectPluginMcpOAuthCandidates(input: {
	pluginPaths: readonly string[];
	settingsPath?: string;
}): PluginMcpOAuthCandidate[] {
	const pluginPaths = new Set(input.pluginPaths.map((path) => resolve(path)));
	if (pluginPaths.size === 0) {
		return [];
	}

	let registrations: McpServerRegistration[];
	try {
		registrations = resolveMcpServerRegistrations({
			filePath: input.settingsPath ?? resolveDefaultMcpSettingsPath(),
		});
	} catch {
		return [];
	}

	const candidates: PluginMcpOAuthCandidate[] = [];
	for (const registration of registrations) {
		const owner = getPluginOwner(registration);
		if (!owner || !pluginPaths.has(resolve(owner.pluginPath))) {
			continue;
		}
		const transportType = registration.transport.type;
		if (transportType === "stdio") {
			continue;
		}
		if (hasStaticHeaders(registration) || hasOAuthAccessToken(registration)) {
			continue;
		}
		candidates.push({
			name: registration.name,
			pluginName: owner.pluginName,
			pluginPath: owner.pluginPath,
			transportType,
			lastError: registration.oauth?.lastError,
		});
	}
	return candidates.sort((left, right) => left.name.localeCompare(right.name));
}

export async function installPlugin(
	options: PluginInstallOptions,
): Promise<PluginInstallResult> {
	const source = options.source.trim();
	const parsed = parsePluginSource(source, options.sourceType);
	const explicitCwd = options.cwd?.trim();
	const cwd = explicitCwd ? resolve(explicitCwd) : process.cwd();
	const pluginRoot = getPluginRoot(explicitCwd ? cwd : undefined);
	const officialPluginsRepo = resolveOfficialPluginsRepo(
		options.officialPluginsRepo,
	);
	const sourceKey = getInstallSourceKey(parsed, cwd, officialPluginsRepo);
	const installPath = getInstallPath(pluginRoot, parsed, sourceKey);
	const wrapperPackageName = getWrapperPackageName(parsed, cwd);
	const stagingParent = join(pluginRoot, INSTALLS_DIRECTORY_NAME, ".tmp");
	const stagingRoot = join(
		stagingParent,
		`${Date.now()}-${process.pid}-${hashSource(`${source}:${Math.random()}`)}`,
	);
	const force = options.force === true;
	assertCanInstall(installPath, force);
	const installer = resolvePluginInstaller(options.npmCommand);
	await mkdir(stagingParent, { recursive: true });

	let packageRoot: string;
	try {
		if (parsed.type === "npm") {
			packageRoot = await installNpmPackage(parsed, stagingRoot, installer);
		} else if (parsed.type === "git") {
			packageRoot = await installGitPackage(parsed, stagingRoot, installer);
		} else if (parsed.type === "official") {
			packageRoot = await installOfficialPlugin(
				parsed,
				stagingRoot,
				installer,
				officialPluginsRepo,
			);
		} else if (parsed.type === "remote") {
			packageRoot = await installRemoteFile(parsed, stagingRoot);
		} else {
			packageRoot = await installLocalPackage(
				parsed,
				stagingRoot,
				cwd,
				installer,
			);
		}

		const entryPaths =
			(parsed.type === "local" || parsed.type === "remote") &&
			packageRoot === stagingRoot
				? collectPluginEntries(stagingRoot).map(
						(entry) => `./${toPosixSeparators(relative(stagingRoot, entry))}`,
					)
				: await writeWrapperManifest(
						stagingRoot,
						packageRoot,
						wrapperPackageName,
					);
		if (entryPaths.length === 0) {
			throw new Error(`No plugin entry files found for ${source}`);
		}

		replaceInstallPath(stagingRoot, installPath, force);
		const result = {
			source,
			installPath,
			entryPaths: entryPaths.map((entry) => resolve(installPath, entry)),
			mcpSyncFailures: [] as PluginMcpSettingsSyncResult["failures"],
			mcpOAuthCandidates: [] as PluginMcpOAuthCandidate[],
		};
		const syncResult = await syncPluginMcpServersToSettings({
			pluginPaths: result.entryPaths,
			cwd,
			workspacePath: cwd,
		});
		result.mcpSyncFailures = syncResult.failures;
		result.mcpOAuthCandidates = collectPluginMcpOAuthCandidates({
			pluginPaths: result.entryPaths,
		});
		return result;
	} catch (error) {
		rmSync(stagingRoot, { recursive: true, force: true });
		throw error;
	}
}
