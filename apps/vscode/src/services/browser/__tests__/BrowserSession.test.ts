import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test"
import { EventEmitter } from "events"
import * as sinon from "sinon"
import { Logger } from "@/shared/services/Logger"

type FakeChildProcess = EventEmitter & {
	pid?: number
	exitCode: number | null
	signalCode: NodeJS.Signals | null
	unref: sinon.SinonStub
	kill: sinon.SinonStub
}

const spawnStub = sinon.stub()
const getFirstInstallationStub = sinon.stub()
const isPortOpenStub = sinon.stub()

mock.module("child_process", () => ({
	spawn: spawnStub,
}))

mock.module("chrome-launcher", () => ({
	Launcher: {
		getFirstInstallation: getFirstInstallationStub,
	},
}))

mock.module("../BrowserDiscovery", () => ({
	discoverChromeInstances: sinon.stub(),
	isPortOpen: isPortOpenStub,
	testBrowserConnection: sinon.stub(),
}))

import { BrowserSession } from "../BrowserSession"

function createFakeChildProcess(overrides: Partial<FakeChildProcess> = {}): FakeChildProcess {
	const proc = new EventEmitter() as FakeChildProcess
	proc.pid = 42424
	proc.exitCode = null
	proc.signalCode = null
	proc.unref = sinon.stub()
	proc.kill = sinon.stub().returns(true)
	return Object.assign(proc, overrides)
}

describe("BrowserSession.relaunchChromeDebugMode", () => {
	let sandbox: sinon.SinonSandbox
	let originalPlatform: PropertyDescriptor | undefined
	let browserSession: BrowserSession

	beforeEach(() => {
		sandbox = sinon.createSandbox()
		originalPlatform = Object.getOwnPropertyDescriptor(process, "platform")

		sandbox.stub(Logger, "info").returns()
		sandbox.stub(Logger, "error").returns()

		spawnStub.reset()
		getFirstInstallationStub.reset()
		isPortOpenStub.reset()

		getFirstInstallationStub.returns("/usr/bin/google-chrome")

		const mockStateManager = {
			getGlobalSettingsKey: sandbox.stub().withArgs("browserSettings").returns({ customArgs: "" }),
		} as any

		browserSession = new BrowserSession(mockStateManager)
	})

	afterEach(() => {
		sandbox.restore()
		if (originalPlatform) {
			Object.defineProperty(process, "platform", originalPlatform)
		}
	})

	function setPlatform(platform: NodeJS.Platform) {
		Object.defineProperty(process, "platform", {
			value: platform,
			configurable: true,
		})
	}

	it("terminates the detached process group on POSIX when debug port does not respond", async () => {
		setPlatform("linux")
		const child = createFakeChildProcess({ pid: 54321 })
		spawnStub.returns(child)
		isPortOpenStub.resolves(false)
		const processKillStub = sandbox.stub(process, "kill")

		await expect(browserSession.relaunchChromeDebugMode({} as any)).rejects.toThrow(
			"Failed to relaunch Chrome: Chrome was launched but debug port is not responding",
		)

		expect(child.unref.calledOnce).toBe(true)
		expect(processKillStub.calledOnceWithExactly(-54321, "SIGTERM")).toBe(true)
		expect(child.kill.called).toBe(false)
	})

	it("terminates the child process on Windows when debug port does not respond", async () => {
		setPlatform("win32")
		const child = createFakeChildProcess({ pid: 54321 })
		spawnStub.returns(child)
		isPortOpenStub.resolves(false)
		const processKillStub = sandbox.stub(process, "kill")

		await expect(browserSession.relaunchChromeDebugMode({} as any)).rejects.toThrow(
			"Failed to relaunch Chrome: Chrome was launched but debug port is not responding",
		)

		expect(child.kill.calledOnceWithExactly("SIGTERM")).toBe(true)
		expect(processKillStub.called).toBe(false)
	})

	it("does not signal a process that has already exited", async () => {
		setPlatform("darwin")
		const child = createFakeChildProcess({ pid: 54321, exitCode: 1 })
		spawnStub.returns(child)
		isPortOpenStub.resolves(false)
		const processKillStub = sandbox.stub(process, "kill")

		await expect(browserSession.relaunchChromeDebugMode({} as any)).rejects.toThrow(
			"Failed to relaunch Chrome: Chrome was launched but debug port is not responding",
		)

		expect(processKillStub.called).toBe(false)
		expect(child.kill.called).toBe(false)
	})

	it("preserves the debug port error if process termination throws ESRCH", async () => {
		setPlatform("linux")
		const child = createFakeChildProcess({ pid: 54321 })
		spawnStub.returns(child)
		isPortOpenStub.resolves(false)
		const esrch = Object.assign(new Error("kill ESRCH"), { code: "ESRCH" })
		const processKillStub = sandbox.stub(process, "kill").throws(esrch)

		await expect(browserSession.relaunchChromeDebugMode({} as any)).rejects.toThrow(
			"Failed to relaunch Chrome: Chrome was launched but debug port is not responding",
		)

		expect(processKillStub.calledOnceWithExactly(-54321, "SIGTERM")).toBe(true)
	})

	it("attaches an error listener so spawn failures do not emit unhandled error events", async () => {
		setPlatform("linux")
		const child = createFakeChildProcess({ pid: undefined })
		spawnStub.callsFake(() => {
			queueMicrotask(() => {
				child.emit("error", new Error("spawn ENOENT"))
			})
			return child
		})
		isPortOpenStub.resolves(false)

		await expect(browserSession.relaunchChromeDebugMode({} as any)).rejects.toThrow(
			"Failed to relaunch Chrome: Chrome was launched but debug port is not responding",
		)

		expect((Logger.error as sinon.SinonStub).calledOnce).toBe(true)
	})

	it("does not terminate the process when the debug port responds", async () => {
		setPlatform("linux")
		const child = createFakeChildProcess({ pid: 54321 })
		spawnStub.returns(child)
		isPortOpenStub.resolves(true)
		const processKillStub = sandbox.stub(process, "kill")

		const result = await browserSession.relaunchChromeDebugMode({} as any)

		expect(result).toBe("Browser successfully launched with debug mode\nUsing: /usr/bin/google-chrome")
		expect(processKillStub.called).toBe(false)
		expect(child.kill.called).toBe(false)
	})
})
