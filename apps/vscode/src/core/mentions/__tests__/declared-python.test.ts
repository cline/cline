import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { WorkspaceRootManager } from "@core/workspace/WorkspaceRootManager"
import { UrlContentFetcher } from "@services/browser/UrlContentFetcher"
import { VcsType } from "@shared/multi-root/types"
import * as iconv from "iconv-lite"

mock.module("@services/telemetry", () => ({ telemetryService: { captureMentionUsed() {}, captureMentionFailed() {} } }))
const { parseMentions } = await import("..")

describe("explicit Python source mentions", () => {
	let cwd: string
	const source = `# coding: shift_jis\n${"# 日本語の文章を表示するための説明です。\n".repeat(4)}message = '日本語の文章'\n`
	const marker = "(Binary file, unable to display content)"
	const read = (name: string) => parseMentions(`Read @/${name}`, cwd, new UrlContentFetcher())

	beforeEach(async () => {
		cwd = await fs.mkdtemp(path.join(os.tmpdir(), "cline-mention-"))
	})
	afterEach(async () => {
		await fs.rm(cwd, { recursive: true, force: true })
	})

	it("returns the exact text for an explicitly named Shift-JIS source", async () => {
		await fs.writeFile(path.join(cwd, "example.py"), iconv.encode(source, "shift_jis"))
		expect(await read("example.py")).toContain(`\n${source}\n</file_content>`)
	})

	it("accepts a second-line declaration after a shebang", async () => {
		const text = `#!/usr/bin/python3\n${source}`
		await fs.writeFile(path.join(cwd, "example.py"), iconv.encode(text, "shift_jis"))
		expect(await read("example.py")).toContain(text)
	})

	it("preserves the binary result when the text cannot be decoded losslessly", async () => {
		const file = path.join(cwd, "example.py")
		for (const bytes of [
			Buffer.from([0, 1, 2, 3]),
			Buffer.concat([iconv.encode(source, "shift_jis"), Buffer.from([0])]),
			Buffer.concat([iconv.encode(source, "shift_jis"), Buffer.from([0x82])]),
			iconv.encode(source.replace("# coding: shift_jis", "# plain comment"), "shift_jis"),
			iconv.encode(`print(1)\n${source}`, "shift_jis"),
			iconv.encode(source.replace("shift_jis", "unknown-source-encoding"), "shift_jis"),
		]) {
			await fs.writeFile(file, bytes)
			expect(await read("example.py")).toContain(marker)
		}
	})

	it("keeps folder context limited to the existing automatic selection", async () => {
		await fs.mkdir(path.join(cwd, "project"))
		await fs.writeFile(path.join(cwd, "project", "example.py"), iconv.encode(source, "shift_jis"))
		const result = await read("project/")
		expect(result).toContain("example.py")
		expect(result).not.toContain(source)
	})

	it("decodes an explicitly named workspace but leaves multi-root searches unchanged", async () => {
		const roots = ["alpha", "beta"].map((name) => ({ name, path: path.join(cwd, name), vcs: VcsType.None }))
		for (const root of roots) {
			await fs.mkdir(root.path)
			await fs.writeFile(path.join(root.path, "example.py"), iconv.encode(source, "shift_jis"))
		}
		const manager = new WorkspaceRootManager(roots)
		const mention = (text: string) => parseMentions(text, cwd, new UrlContentFetcher(), undefined, manager)
		expect(await mention("Read @/example.py")).not.toContain(source)
		const selected = await mention("Read @alpha:/example.py")
		expect(selected).toContain(source)
		expect(selected).not.toContain('workspace="beta"')
	})

	it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("honors ordinary file read permissions", async () => {
		const file = path.join(cwd, "private.py")
		await fs.writeFile(file, iconv.encode(source, "shift_jis"), { mode: 0o000 })
		const result = await read("private.py")
		expect(result).toContain("Error fetching content")
		expect(result).not.toContain(source)
	})
})
