// Writes dist-standalone/THIRD_PARTY_NOTICES.txt for the standalone (JetBrains) cline-core package:
// the cline-core.js bundle, the webview, the plugin runtime, and the node_modules installed next to
// them. package-standalone.mjs runs it after installing the runtime modules and before zipping.
//
// The JetBrains plugin ships this file inside standalone.zip and merges it into the plugin's own notices.

import { existsSync, readdirSync } from "node:fs"
import path from "node:path"
import { generateNotices, PLUGIN_RUNTIME_INPUTS } from "../../../scripts/third-party-notices/index"

const appDir = path.resolve(import.meta.dir, "..")
const buildDir = path.join(appDir, "dist-standalone")
// Matches esbuild.mjs: the JetBrains build passes IS_DEBUG_BUILD=false for releases.
const production = process.env.IS_DEBUG_BUILD === "false"

// The runtime-files "vscode" module is Cline's own shim, not a third-party package.
const OWN_PACKAGES = new Set(["vscode"])

// Every package installed under a node_modules directory, including nested and scoped ones.
function installedPackages(nodeModules: string): string[] {
	if (!existsSync(nodeModules)) return []
	return readdirSync(nodeModules, { withFileTypes: true })
		.filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
		.flatMap((entry) => {
			const dir = path.join(nodeModules, entry.name)
			if (entry.name.startsWith("@")) return installedPackages(dir)
			if (!existsSync(path.join(dir, "package.json"))) return []
			return [dir, ...installedPackages(path.join(dir, "node_modules"))]
		})
}

// Universal builds move native modules from node_modules into binaries/<platform>/node_modules.
function runtimePackageDirs(): string[] {
	const binariesDir = path.join(buildDir, "binaries")
	const platformDirs = existsSync(binariesDir) ? readdirSync(binariesDir).map((p) => path.join(binariesDir, p)) : []
	return [buildDir, ...platformDirs]
		.flatMap((dir) => installedPackages(path.join(dir, "node_modules")))
		.filter((dir) => !(path.dirname(dir) === path.join(buildDir, "node_modules") && OWN_PACKAGES.has(path.basename(dir))))
}

generateNotices({
	product: "Cline for JetBrains IDEs",
	inputs: [],
	baseDir: appDir,
	inputLists: {
		"cline-core": path.join(buildDir, ".third-party/cline-core-inputs.json"),
		webview: path.join(appDir, "dist/.third-party/webview-inputs.json"),
		"plugin runtime": PLUGIN_RUNTIME_INPUTS,
	},
	// Dev builds may run before the webview is built; releases must list everything.
	allowMissingInputLists: !production,
	extraPackageDirs: [
		...runtimePackageDirs(),
		// The zip's extension/ folder keeps the codicons font and stylesheet (see .vscodeignore).
		path.dirname(Bun.resolveSync("@vscode/codicons/package.json", appDir)),
	],
	outFile: path.join(buildDir, "THIRD_PARTY_NOTICES.txt"),
})
