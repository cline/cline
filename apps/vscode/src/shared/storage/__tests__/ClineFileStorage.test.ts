import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { ClineFileStorage } from "../ClineFileStorage"

describe("ClineFileStorage", () => {
	const saved = { openAiApiKey: "saved-1", geminiApiKey: "saved-2" }
	let dir: string
	let file: string

	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "cline-file-storage-"))
		file = path.join(dir, "secrets.json")
		fs.writeFileSync(file, JSON.stringify(saved))
	})

	afterEach(() => {
		fs.rmSync(dir, { recursive: true, force: true })
	})

	const onDisk = () => JSON.parse(fs.readFileSync(file, "utf-8"))

	/** Runs `action` while every read fails the way a locked file does. */
	function whileUnreadable<R>(action: () => R): R {
		const read = spyOn(fs, "readFileSync").mockImplementation(() => {
			throw Object.assign(new Error("EBUSY: resource busy or locked"), { code: "EBUSY" })
		})
		try {
			return action()
		} finally {
			read.mockRestore()
		}
	}

	it("keeps saved values when the file could not be read at startup", () => {
		const storage = whileUnreadable(() => new ClineFileStorage<string>(file))

		storage.set("groqApiKey", "new")

		expect(onDisk()).toEqual({ ...saved, groqApiKey: "new" })
		expect(storage.get<string>("openAiApiKey")).toBe("saved-1")
	})

	it("does not write while the file is unreadable, then applies those changes", () => {
		const storage = whileUnreadable(() => {
			const storage = new ClineFileStorage<string>(file)
			storage.set("groqApiKey", "new")
			storage.set("openAiApiKey", "changed")
			storage.set("geminiApiKey", undefined)
			return storage
		})
		expect(onDisk()).toEqual(saved)
		expect(storage.get<string>("groqApiKey")).toBe("new")

		storage.set("xaiApiKey", "later")

		expect(onDisk()).toEqual({ openAiApiKey: "changed", groqApiKey: "new", xaiApiKey: "later" })
	})

	it("deletes a saved value after a failed load", () => {
		const storage = whileUnreadable(() => new ClineFileStorage<string>(file))

		storage.set("openAiApiKey", undefined)

		expect(onDisk()).toEqual({ geminiApiKey: "saved-2" })
	})

	it("moves a file with invalid JSON aside instead of overwriting it", () => {
		const damaged = JSON.stringify(saved).slice(0, -5)
		fs.writeFileSync(file, damaged)
		const storage = new ClineFileStorage<string>(file)
		expect(fs.readFileSync(file, "utf-8")).toBe(damaged)

		storage.set("groqApiKey", "new")

		expect(onDisk()).toEqual({ groqApiKey: "new" })
		const backups = fs.readdirSync(dir).filter((name) => name.startsWith("secrets.json.corrupt-"))
		expect(backups).toHaveLength(1)
		expect(fs.readFileSync(path.join(dir, backups[0]), "utf-8")).toBe(damaged)
	})

	it("starts empty when the file is missing or blank", () => {
		fs.writeFileSync(file, "")
		new ClineFileStorage<string>(file).set("a", "1")
		expect(onDisk()).toEqual({ a: "1" })

		fs.rmSync(file)
		new ClineFileStorage<string>(file).set("b", "2")
		expect(onDisk()).toEqual({ b: "2" })
		expect(fs.readdirSync(dir)).toEqual(["secrets.json"])
	})
})
