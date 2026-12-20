import { readdir, readFile } from "node:fs/promises"
import path from "node:path"

const DEFAULT_IGNORED_DIRECTORIES = new Set([
	".git",
	".hg",
	".svn",
	".next",
	".nuxt",
	".output",
	".turbo",
	".vercel",
	".vscode",
	"coverage",
	"dist",
	"build",
	"node_modules",
	"vendor",
	".venv",
	"venv",
	"__pycache__",
])

const CONFIGURATION_FILES = [
	"tsconfig.json",
	"jsconfig.json",
	"vite.config.ts",
	"vite.config.js",
	"next.config.js",
	"next.config.mjs",
	"next.config.ts",
	"nuxt.config.ts",
	"angular.json",
	"webpack.config.js",
	"webpack.config.ts",
	"astro.config.mjs",
	"astro.config.ts",
	"tailwind.config.js",
	"tailwind.config.ts",
	"docker-compose.yml",
	"compose.yaml",
	"Dockerfile",
	".github/workflows",
]

const EXTENSION_LANGUAGES: Record<string, string> = {
	".c": "C",
	".cc": "C++",
	".cpp": "C++",
	".cs": "C#",
	".css": "CSS",
	".go": "Go",
	".h": "C/C++",
	".hpp": "C++",
	".html": "HTML",
	".java": "Java",
	".js": "JavaScript",
	".jsx": "JavaScript",
	".kt": "Kotlin",
	".php": "PHP",
	".py": "Python",
	".rb": "Ruby",
	".rs": "Rust",
	".scss": "SCSS",
	".sh": "Shell",
	".sql": "SQL",
	".swift": "Swift",
	".ts": "TypeScript",
	".tsx": "TypeScript",
	".vue": "Vue",
	".xml": "XML",
	".yaml": "YAML",
	".yml": "YAML",
}

export interface ProjectAnalysisOptions {
	maxFiles?: number
	maxDepth?: number
	ignoredDirectories?: string[]
}

export interface ProjectAnalysisReport {
	rootPath: string
	projectName: string
	filesScanned: number
	directoriesScanned: number
	truncated: boolean
	languages: Array<{ name: string; files: number }>
	frameworks: string[]
	packageManagers: string[]
	dependencies: string[]
	scripts: string[]
	configurationFiles: string[]
	recommendations: string[]
}

function detectFrameworks(dependencies: Set<string>): string[] {
	const known: Array<[string, string]> = [
		["next", "Next.js"],
		["react", "React"],
		["vue", "Vue"],
		["@angular/core", "Angular"],
		["svelte", "Svelte"],
		["express", "Express"],
		["fastify", "Fastify"],
		["@nestjs/core", "NestJS"],
		["vite", "Vite"],
		["astro", "Astro"],
		["electron", "Electron"],
		["react-native", "React Native"],
	]
	return known.filter(([packageName]) => dependencies.has(packageName)).map(([, label]) => label)
}

/**
 * Inspects a project without changing files or following symbolic links.
 * The scan is bounded by maxFiles/maxDepth and skips common generated/vendor folders.
 */
export async function analyzeProject(
	rootPath: string,
	options: ProjectAnalysisOptions = {},
): Promise<ProjectAnalysisReport> {
	const absoluteRoot = path.resolve(rootPath)
	const maxFiles = Math.max(1, options.maxFiles ?? 10_000)
	const maxDepth = Math.max(0, options.maxDepth ?? 10)
	const ignored = new Set([...DEFAULT_IGNORED_DIRECTORIES, ...(options.ignoredDirectories ?? [])])
	const languageCounts = new Map<string, number>()
	const configurationFiles = new Set<string>()
	const packageManagers = new Set<string>()
	const dependencies = new Set<string>()
	let filesScanned = 0
	let directoriesScanned = 0
	let truncated = false
	let hasReadme = false

	const visit = async (directory: string, depth: number): Promise<void> => {
		if (depth > maxDepth || filesScanned >= maxFiles) {
			truncated = true
			return
		}

		let entries
		try {
			entries = await readdir(directory, { withFileTypes: true })
		} catch {
			return
		}
		directoriesScanned++

		for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
			if (filesScanned >= maxFiles) {
				truncated = true
				return
			}
			if (entry.isSymbolicLink()) continue

			const absolutePath = path.join(directory, entry.name)
			const relativePath = path.relative(absoluteRoot, absolutePath).split(path.sep).join("/")

			if (entry.isDirectory()) {
				if (!ignored.has(entry.name) && !entry.name.startsWith(".cache")) {
					await visit(absolutePath, depth + 1)
				}
				continue
			}
			if (!entry.isFile()) continue

			filesScanned++
			const extension = path.extname(entry.name).toLowerCase()
			const language = EXTENSION_LANGUAGES[extension]
			if (language) languageCounts.set(language, (languageCounts.get(language) ?? 0) + 1)
			if (entry.name.toLowerCase() === "readme.md" && depth === 0) hasReadme = true
			if (CONFIGURATION_FILES.includes(entry.name) || CONFIGURATION_FILES.includes(relativePath)) {
				configurationFiles.add(relativePath)
			}
			if (entry.name === "package.json") {
				try {
					const manifest = JSON.parse(await readFile(absolutePath, "utf8")) as {
						name?: string
						dependencies?: Record<string, string>
						devDependencies?: Record<string, string>
						scripts?: Record<string, string>
					}
					for (const name of Object.keys({ ...manifest.dependencies, ...manifest.devDependencies })) {
						dependencies.add(name)
					}
				} catch {
					// A malformed or unreadable manifest is reported as a recommendation below.
				}
			}
			if (entry.name === "bun.lock" || entry.name === "bun.lockb") packageManagers.add("Bun")
			if (entry.name === "pnpm-lock.yaml") packageManagers.add("pnpm")
			if (entry.name === "yarn.lock") packageManagers.add("Yarn")
			if (entry.name === "package-lock.json") packageManagers.add("npm")
			if (entry.name === "Cargo.lock") packageManagers.add("Cargo")
			if (entry.name === "poetry.lock" || entry.name === "pyproject.toml") packageManagers.add("Python")
			if (entry.name === "go.mod") packageManagers.add("Go Modules")
		}
	}

	await visit(absoluteRoot, 0)

	let manifestScripts: string[] = []
	let manifestExists = false
	try {
		const manifest = JSON.parse(await readFile(path.join(absoluteRoot, "package.json"), "utf8")) as {
			name?: string
			scripts?: Record<string, string>
		}
		manifestExists = true
		manifestScripts = Object.keys(manifest.scripts ?? {}).sort()
	} catch {
		// Non-Node projects do not require a package.json.
	}

	const recommendations: string[] = []
	if (!hasReadme && filesScanned > 0) recommendations.push("Ajouter un README.md décrivant le projet et son démarrage.")
	if (!packageManagers.size && (dependencies.size > 0 || manifestExists)) recommendations.push("Ajouter ou vérifier un fichier de verrouillage des dépendances.")
	if (truncated) recommendations.push("Analyse limitée par les paramètres de sécurité ; relancer avec des limites adaptées si nécessaire.")
	if (manifestExists && !manifestScripts.length) recommendations.push("Définir des scripts standardisés de développement, test et compilation dans package.json.")

	return {
		rootPath: absoluteRoot,
		projectName: path.basename(absoluteRoot),
		filesScanned,
		directoriesScanned,
		truncated,
		languages: [...languageCounts.entries()]
			.map(([name, files]) => ({ name, files }))
			.sort((a, b) => b.files - a.files || a.name.localeCompare(b.name)),
		frameworks: detectFrameworks(dependencies),
		packageManagers: [...packageManagers].sort(),
		dependencies: [...dependencies].sort(),
		scripts: manifestScripts,
		configurationFiles: [...configurationFiles].sort(),
		recommendations,
	}
}

export function formatProjectAnalysisReport(report: ProjectAnalysisReport): string {
	const lines = [
		"# BF2B DEV AI — Project Intelligence",
		"",
		\`Projet : \${report.projectName}\`,
		\`Racine : \${report.rootPath}\`,
		\`Fichiers analysés : \${report.filesScanned}\`,
		\`Dossiers parcourus : \${report.directoriesScanned}\`,
		\`Analyse tronquée : \${report.truncated ? "oui" : "non"}\`,
		"",
		"## Langages",
		...(report.languages.length ? report.languages.map((item) => \`- \${item.name} : \${item.files} fichier(s)\`) : ["- Aucun langage reconnu"]),
		"",
		"## Frameworks détectés",
		...(report.frameworks.length ? report.frameworks.map((item) => \`- \${item}\`) : ["- Aucun framework reconnu"]),
		"",
		"## Gestionnaires de paquets",
		...(report.packageManagers.length ? report.packageManagers.map((item) => \`- \${item}\`) : ["- Non détecté"]),
		"",
		"## Scripts package.json",
		...(report.scripts.length ? report.scripts.map((item) => \`- \${item}\`) : ["- Aucun script détecté"]),
		"",
		"## Fichiers de configuration",
		...(report.configurationFiles.length ? report.configurationFiles.map((item) => \`- \${item}\`) : ["- Aucun fichier reconnu"]),
		"",
		"## Recommandations",
		...(report.recommendations.length ? report.recommendations.map((item) => \`- \${item}\`) : ["- Aucune recommandation automatique."]),
		"",
		"_Analyse statique en lecture seule : aucun fichier du projet n'a été modifié._",
	]
	return lines.join("\n")
}
