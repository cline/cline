import { beforeEach, describe, expect, it, mock } from "bun:test"

// An output channel that behaves like VS Code's: appendLine throws once the channel is disposed.
const appended: string[] = []
let disposed = false
let appendCalls = 0
const channel = {
	appendLine(value: string) {
		appendCalls++
		if (disposed) {
			throw new Error("Channel has been closed")
		}
		appended.push(value)
	},
	dispose() {
		disposed = true
	},
}

mock.module("vscode", () => ({ window: { createOutputChannel: () => channel } }))

const { debugLog, registerClineOutputChannel } = await import("./debugLog")

describe("Hostbridge - Env - debugLog", () => {
	beforeEach(() => {
		appended.length = 0
		appendCalls = 0
	})

	it("appends to the Cline output channel", async () => {
		await debugLog({ value: "hello" } as any)
		expect(appended).toEqual(["hello"])
	})

	it("resolves instead of rejecting once the channel is disposed with the extension's subscriptions", async () => {
		const subscriptions: { dispose(): void }[] = []
		registerClineOutputChannel({ subscriptions } as any)
		for (const subscription of subscriptions) {
			subscription.dispose()
		}

		// Before the fix this rejected with "Channel has been closed", which the host bridge client logged through
		// Logger, which called debugLog again: an endless microtask loop that kept the extension host from exiting.
		await expect(debugLog({ value: "after deactivate" } as any)).resolves.toBeDefined()
		await expect(debugLog({ value: "again" } as any)).resolves.toBeDefined()
		expect(appendCalls).toBe(0)
		expect(appended).toEqual([])
	})
})
