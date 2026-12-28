import { afterAll, afterEach, beforeEach, describe, it, mock } from "bun:test"
import { expect } from "chai"
import * as actualChildProcess from "child_process"
import * as chromeLauncher from "chrome-launcher"
import { EventEmitter } from "events"
import * as sinon from "sinon"
import type { StateManager } from "@/core/storage/StateManager"
import * as actualBrowserDiscovery from "./BrowserDiscovery"

// bun loads real ESM, so sinon cannot stub these namespace exports. Inject
// module-level sinon stubs via mock.module: no real Chrome, no real port.
const spawnStub: sinon.SinonStub = sinon.stub()
const isPortOpenStub: sinon.SinonStub = sinon.stub()
// mock.module rewrites live namespaces, so copy the real exports before mocking.
const realChildProcess = { ...actualChildProcess }
const realBrowserDiscovery = { ...actualBrowserDiscovery }
const childProcessNamespace = { ...realChildProcess, spawn: spawnStub }
const childProcessMock = () => ({ ...childProcessNamespace, default: childProcessNamespace })
mock.module("child_process", childProcessMock)
mock.module("node:child_process", childProcessMock)
mock.module("./BrowserDiscovery", () => ({ ...realBrowserDiscovery, isPortOpen: isPortOpenStub }))

import { BrowserSession } from "./BrowserSession"

// mock.restore() does not undo mock.module, so put the real modules back by hand.
afterAll(() => {
	mock.module("child_process", () => realChildProcess)
	mock.module("node:child_process", () => realChildProcess)
	mock.module("./BrowserDiscovery", () => realBrowserDiscovery)
})

const CHROME_PATH = "/fake/chrome"
const CHROME_PID = 424242
const PORT_CLOSED_MESSAGE = "Failed to relaunch Chrome: Chrome was launched but debug port is not responding"

class FakeChrome extends EventEmitter {
	pid: number | undefined = CHROME_PID
	exitCode: number | null = null
	signalCode: NodeJS.Signals | null = null
	unref = sinon.stub()
	kill = sinon.stub().returns(true)
}

function errnoError(code: string, message = code): NodeJS.ErrnoException {
	return Object.assign(new Error(message), { code })
}

describe("BrowserSession.relaunchChromeDebugMode", () => {
	const platformDescriptor = Object.getOwnPropertyDescriptor(process, "platform") as PropertyDescriptor
	let sandbox: sinon.SinonSandbox
	let clock: sinon.SinonFakeTimers
	let processKill: sinon.SinonStub
	let chrome: FakeChrome
	let unhandledRejections: unknown[]
	const onUnhandledRejection = (reason: unknown) => unhandledRejections.push(reason)

	const setPlatform = (platform: NodeJS.Platform) =>
		Object.defineProperty(process, "platform", { ...platformDescriptor, value: platform })

	// Settles to a plain outcome so a rejection is always observed by the test.
	const relaunch = (): Promise<{ value?: string; error?: Error }> => {
		const stateManager = { getGlobalSettingsKey: () => ({}) } as unknown as StateManager
		return new BrowserSession(stateManager).relaunchChromeDebugMode(undefined as never).then(
			(value) => ({ value }),
			(error: Error) => ({ error }),
		)
	}

	// Comfortably past the startup deadline, whatever its exact length.
	const passStartupWait = () => clock.tickAsync(30_000)

	// Long enough for several probes, well short of the startup deadline.
	const passSeveralProbes = () => clock.tickAsync(2_000)

	// setImmediate is not faked; unhandled rejections surface after a macrotask.
	const flushMacrotasks = async () => {
		for (let i = 0; i < 3; i++) {
			await new Promise((resolve) => setImmediate(resolve))
		}
	}

	beforeEach(() => {
		sandbox = sinon.createSandbox()
		clock = sandbox.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
		processKill = sandbox.stub(process, "kill").returns(true)
		sandbox.stub(chromeLauncher.Launcher, "getFirstInstallation").returns(CHROME_PATH)
		setPlatform("linux")

		chrome = new FakeChrome()
		spawnStub.reset()
		spawnStub.returns(chrome)
		isPortOpenStub.reset()
		isPortOpenStub.resolves(false)

		unhandledRejections = []
		process.on("unhandledRejection", onUnhandledRejection)
	})

	afterEach(() => {
		process.off("unhandledRejection", onUnhandledRejection)
		Object.defineProperty(process, "platform", platformDescriptor)
		sandbox.restore()
	})

	it("leaves Chrome running and unreferenced when the debug port responds", async () => {
		isPortOpenStub.resolves(true)

		const outcome = relaunch()
		await passStartupWait()

		expect(await outcome).to.deep.equal({
			value: `Browser successfully launched with debug mode\nUsing: ${CHROME_PATH}`,
		})
		sinon.assert.calledOnce(chrome.unref)
		sinon.assert.notCalled(processKill)
		sinon.assert.notCalled(chrome.kill)
	})

	it("keeps probing a slow-starting Chrome instead of killing it", async () => {
		const outcome = relaunch()
		await passSeveralProbes()
		expect(isPortOpenStub.callCount).to.be.greaterThan(1)
		sinon.assert.notCalled(processKill)

		isPortOpenStub.resolves(true)
		await passSeveralProbes()

		expect(await outcome).to.deep.equal({
			value: `Browser successfully launched with debug mode\nUsing: ${CHROME_PATH}`,
		})
		const probes = isPortOpenStub.callCount
		await passStartupWait()
		sinon.assert.callCount(isPortOpenStub, probes)
		sinon.assert.calledOnce(chrome.unref)
		sinon.assert.notCalled(processKill)
		sinon.assert.notCalled(chrome.kill)
	})

	describe("when the debug port check fails", () => {
		it("terminates the Chrome process group before reporting a closed port", async () => {
			const outcome = relaunch().then((result) => ({ ...result, killsBeforeSettling: processKill.callCount }))
			await passStartupWait()

			const { error, killsBeforeSettling } = await outcome
			expect(error?.message).to.equal(PORT_CLOSED_MESSAGE)
			expect(killsBeforeSettling).to.equal(1)
			sinon.assert.calledOnceWithExactly(processKill, -CHROME_PID, "SIGTERM")
			sinon.assert.notCalled(chrome.kill)
		})

		it("terminates Chrome and propagates the error when the port check throws", async () => {
			isPortOpenStub.rejects(new Error("socket exploded"))

			const outcome = relaunch()
			await passStartupWait()

			expect((await outcome).error?.message).to.equal("Failed to relaunch Chrome: socket exploded")
			sinon.assert.calledOnceWithExactly(processKill, -CHROME_PID, "SIGTERM")
		})

		it("terminates Chrome directly on Windows, which has no process groups", async () => {
			setPlatform("win32")

			const outcome = relaunch()
			await passStartupWait()

			expect((await outcome).error?.message).to.equal(PORT_CLOSED_MESSAGE)
			sinon.assert.calledOnceWithExactly(chrome.kill, "SIGTERM")
			sinon.assert.notCalled(processKill)
		})

		// The pid may already belong to an unrelated process once Chrome is gone.
		for (const [description, exitState] of [
			["exited", { exitCode: 0 }],
			["been killed by a signal", { signalCode: "SIGKILL" }],
		] as const) {
			it(`sends no signal when Chrome has already ${description}`, async () => {
				const outcome = relaunch()
				Object.assign(chrome, exitState)
				await passStartupWait()

				expect((await outcome).error?.message).to.equal(PORT_CLOSED_MESSAGE)
				sinon.assert.notCalled(processKill)
				sinon.assert.notCalled(chrome.kill)
			})
		}
	})

	describe("when termination itself fails", () => {
		it("treats ESRCH as already gone and keeps the original error", async () => {
			processKill.throws(errnoError("ESRCH"))

			const outcome = relaunch()
			await passStartupWait()

			expect((await outcome).error?.message).to.equal(PORT_CLOSED_MESSAGE)
			sinon.assert.calledOnce(processKill)
			sinon.assert.notCalled(chrome.kill)
		})

		it("falls back to killing the child when the group cannot be signalled", async () => {
			processKill.throws(errnoError("EPERM"))

			const outcome = relaunch()
			await passStartupWait()

			expect((await outcome).error?.message).to.equal(PORT_CLOSED_MESSAGE)
			sinon.assert.calledOnceWithExactly(chrome.kill, "SIGTERM")
		})

		for (const platform of ["linux", "win32"] as const) {
			it(`keeps the original error when killing the child throws on ${platform}`, async () => {
				setPlatform(platform)
				processKill.throws(errnoError("EPERM"))
				chrome.kill.throws(errnoError("EACCES"))

				const outcome = relaunch()
				await passStartupWait()

				expect((await outcome).error?.message).to.equal(PORT_CLOSED_MESSAGE)
				sinon.assert.calledOnce(chrome.kill)
			})
		}

		// ChildProcess.kill() reports EPERM by emitting "error" rather than throwing.
		it("keeps the original error when killing the child emits an error", async () => {
			processKill.throws(errnoError("EPERM"))
			chrome.kill.callsFake(() => {
				chrome.emit("error", errnoError("EPERM"))
				return false
			})

			const outcome = relaunch()
			await passStartupWait()

			expect((await outcome).error?.message).to.equal(PORT_CLOSED_MESSAGE)
			sinon.assert.calledOnce(chrome.kill)
			await flushMacrotasks()
			expect(unhandledRejections).to.deep.equal([])
		})
	})

	describe("when the child emits an error", () => {
		it("rejects with the spawn error without waiting for the port", async () => {
			chrome.pid = undefined // Node leaves pid unset when the spawn fails

			const outcome = relaunch()
			chrome.emit("error", errnoError("ENOENT", `spawn ${CHROME_PATH} ENOENT`))

			// No clock advance: this only settles if the startup wait is cut short.
			expect((await outcome).error?.message).to.equal(`Failed to relaunch Chrome: spawn ${CHROME_PATH} ENOENT`)

			await passStartupWait()
			sinon.assert.notCalled(isPortOpenStub)
			sinon.assert.notCalled(processKill)
			sinon.assert.notCalled(chrome.kill)
		})

		it("rejects and terminates a live child when the error arrives during the port check", async () => {
			let failPortCheck!: (error: Error) => void
			isPortOpenStub.returns(
				new Promise((_resolve, reject) => {
					failPortCheck = reject
				}),
			)

			const outcome = relaunch()
			await passSeveralProbes()
			sinon.assert.calledOnce(isPortOpenStub)
			chrome.emit("error", new Error("child failed"))

			expect((await outcome).error?.message).to.equal("Failed to relaunch Chrome: child failed")
			sinon.assert.calledOnceWithExactly(processKill, -CHROME_PID, "SIGTERM")

			// The abandoned port check must not surface later either.
			failPortCheck(new Error("too late"))
			await flushMacrotasks()
			expect(unhandledRejections).to.deep.equal([])
		})

		it("stops probing when the error arrives between probes", async () => {
			const outcome = relaunch()
			await passSeveralProbes()
			const probes = isPortOpenStub.callCount
			expect(probes).to.be.greaterThan(1)
			chrome.emit("error", new Error("child failed"))

			expect((await outcome).error?.message).to.equal("Failed to relaunch Chrome: child failed")
			await passStartupWait()
			sinon.assert.callCount(isPortOpenStub, probes)
		})

		it("handles repeated errors and reports the first", async () => {
			const outcome = relaunch()
			await passSeveralProbes()

			expect(() => {
				chrome.emit("error", new Error("first failure"))
				chrome.emit("error", new Error("second failure"))
			}).not.to.throw()
			expect((await outcome).error?.message).to.equal("Failed to relaunch Chrome: first failure")

			expect(() => chrome.emit("error", new Error("third failure"))).not.to.throw()
			await flushMacrotasks()
			expect(unhandledRejections).to.deep.equal([])
			sinon.assert.calledOnceWithExactly(processKill, -CHROME_PID, "SIGTERM")
		})

		for (const portOpen of [true, false]) {
			it(`handles an error arriving after the call has ${portOpen ? "succeeded" : "failed"}`, async () => {
				isPortOpenStub.resolves(portOpen)
				const outcome = relaunch()
				await passStartupWait()
				await outcome

				expect(() => chrome.emit("error", new Error("late failure"))).not.to.throw()
				await flushMacrotasks()
				expect(unhandledRejections).to.deep.equal([])
			})
		}
	})
})
