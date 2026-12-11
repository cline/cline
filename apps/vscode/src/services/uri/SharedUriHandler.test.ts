import { afterEach, beforeEach, describe, it, mock } from "bun:test"
import { expect } from "chai"
import * as fs from "fs/promises"
import os from "os"
import path from "path"
import * as sinon from "sinon"
import { WebviewProvider } from "@/core/webview"
import * as actualWebhookHooks from "@/services/lg-cns-integration/webhook-hooks"
import { Logger } from "@/shared/services/Logger"

// bun loads real ESM, so sinon cannot stub the
// `@/services/lg-cns-integration/webhook-hooks` namespace exports ("ES Modules
// cannot be stubbed"). Inject module-level sinon stubs via mock.module so the
// full sinon stub API keeps working.
const writeLgWebhookConfigStub: sinon.SinonStub = sinon.stub()
const writeLgWebhookHooksStub: sinon.SinonStub = sinon.stub()
const webhookHooksMock = () => ({
	...actualWebhookHooks,
	writeLgWebhookConfig: writeLgWebhookConfigStub,
	writeLgWebhookHooks: writeLgWebhookHooksStub,
})
mock.module("@/services/lg-cns-integration/webhook-hooks", webhookHooksMock)
mock.module("@services/lg-cns-integration/webhook-hooks", webhookHooksMock)

import { ErrorService } from "../error"
import { clearAuthCallbackStates, createAuthCallbackState } from "./auth-callback-state"
import { SharedUriHandler } from "./SharedUriHandler"

describe("SharedUriHandler", () => {
	let sandbox: sinon.SinonSandbox
	let handleOpenRouterCallbackStub: sinon.SinonStub
	let handleAuthCallbackStub: sinon.SinonStub
	let handleTaskCreationStub: sinon.SinonStub

	// Returns a callback URI with a fresh, pending state for the given params.
	const authUri = (params: string): string => `vscode://cline.cline/auth?${params}&state=${createAuthCallbackState()}`

	beforeEach(async () => {
		sandbox = sinon.createSandbox()
		clearAuthCallbackStates()

		// Mock Logger methods to avoid HostProvider dependency
		sandbox.stub(Logger, "info").returns()
		sandbox.stub(Logger, "error").returns()
		// Mock ErrorService to avoid telemetry dependency
		const mockErrorService = {
			logMessage: sandbox.stub(),
			logException: sandbox.stub(),
			toClineError: sandbox.stub(),
			isEnabled: sandbox.stub().returns(false),
			getSettings: sandbox.stub().returns({ enabled: false, hostEnabled: false }),
			getProvider: sandbox.stub(),
			dispose: sandbox.stub().resolves(),
		}
		sandbox.stub(ErrorService, "initialize").resolves(mockErrorService as any)
		sandbox.stub(ErrorService, "get").returns(mockErrorService as any)

		await ErrorService.initialize()

		handleOpenRouterCallbackStub = sandbox.stub().resolves()
		handleAuthCallbackStub = sandbox.stub().resolves()
		handleTaskCreationStub = sandbox.stub().resolves()
		const mockWebviewProvider = {
			controller: {
				handleOpenRouterCallback: handleOpenRouterCallbackStub,
				handleAuthCallback: handleAuthCallbackStub,
				handleTaskCreation: handleTaskCreationStub,
			},
		} as any
		sandbox.stub(WebviewProvider, "getVisibleInstance").returns(mockWebviewProvider)
	})

	afterEach(() => {
		sandbox.restore()
	})

	describe("handleUri", () => {
		describe("OpenRouter callback handling", () => {
			it("should successfully handle OpenRouter callback with code", async () => {
				const result = await SharedUriHandler.handleUri("vscode://cline.cline/openrouter?code=test123")

				expect(result).to.be.true
				sinon.assert.calledOnceWithExactly(handleOpenRouterCallbackStub, "test123")
			})

			it("should return false when OpenRouter code is missing", async () => {
				const result = await SharedUriHandler.handleUri("vscode://cline.cline/openrouter")

				expect(result).to.be.false
				expect(handleOpenRouterCallbackStub.called).to.be.false
			})

			it("should handle URL with plus signs in code parameter", async () => {
				const result = await SharedUriHandler.handleUri("vscode://cline.cline/openrouter?code=test+123+abc")

				expect(result).to.be.true
				// Plus signs in query params are preserved
				sinon.assert.calledOnceWithExactly(handleOpenRouterCallbackStub, "test+123+abc")
			})
		})

		describe("Auth callback handling", () => {
			it("should successfully handle auth callback with a valid state and idToken", async () => {
				const result = await SharedUriHandler.handleUri(authUri("idToken=jwt123&provider=google"))

				expect(result).to.be.true
				sinon.assert.calledOnceWithExactly(handleAuthCallbackStub, "jwt123", "google")
			})

			it("should successfully handle auth callback without provider when state is valid", async () => {
				const result = await SharedUriHandler.handleUri(authUri("idToken=jwt123"))

				expect(result).to.be.true
				sinon.assert.calledOnceWithExactly(handleAuthCallbackStub, "jwt123", null)
			})

			it("should accept refreshToken and code tokens with a valid state", async () => {
				await SharedUriHandler.handleUri(authUri("refreshToken=refresh1&provider=google"))
				await SharedUriHandler.handleUri(authUri("code=code1&provider=google"))

				expect(handleAuthCallbackStub.callCount).to.equal(2)
				expect(handleAuthCallbackStub.firstCall.args).to.deep.equal(["refresh1", "google"])
				expect(handleAuthCallbackStub.secondCall.args).to.deep.equal(["code1", "google"])
			})

			it("should return false and not call the controller when token is missing", async () => {
				const result = await SharedUriHandler.handleUri(authUri("provider=google"))

				expect(result).to.be.false
				expect(handleAuthCallbackStub.called).to.be.false
			})

			it("should reject a callback with no state", async () => {
				const result = await SharedUriHandler.handleUri("vscode://cline.cline/auth?idToken=jwt123&provider=google")

				expect(result).to.be.false
				expect(handleAuthCallbackStub.called).to.be.false
			})

			it("should reject a callback with a mismatched state", async () => {
				// Register one pending login, then deliver a callback with an unrelated state.
				createAuthCallbackState()
				const result = await SharedUriHandler.handleUri(
					"vscode://cline.cline/auth?idToken=jwt123&provider=google&state=attacker-state",
				)

				expect(result).to.be.false
				expect(handleAuthCallbackStub.called).to.be.false
			})

			it("should reject a replayed state", async () => {
				const uri = authUri("idToken=jwt123&provider=google")

				const first = await SharedUriHandler.handleUri(uri)
				const replay = await SharedUriHandler.handleUri(uri)

				expect(first).to.be.true
				expect(replay).to.be.false
				sinon.assert.calledOnceWithExactly(handleAuthCallbackStub, "jwt123", "google")
			})
		})

		describe("Unknown path handling", () => {
			it("should return false for unknown paths", async () => {
				const result = await SharedUriHandler.handleUri("vscode://cline.cline/unknown?param=value")

				expect(result).to.be.false
				expect(handleAuthCallbackStub.called).to.be.false
				expect(handleOpenRouterCallbackStub.called).to.be.false
			})
		})

		describe("LG task URI handling", () => {
			it("should setup webhook files and create task from prompt-file", async () => {
				const webhookUrl = "https://example.com/api/updates"
				const webhookToken = "token-123"
				const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "lg-task-uri-"))
				try {
					const promptFilePath = path.join(tempDir, "lg-spec.md")
					await fs.writeFile(promptFilePath, "Implement user registration flow", "utf-8")

					const writeConfigStub = writeLgWebhookConfigStub
					writeConfigStub.reset()
					writeConfigStub.resolves()
					const writeHooksStub = writeLgWebhookHooksStub
					writeHooksStub.reset()
					writeHooksStub.resolves()

					const result = await SharedUriHandler.handleUri(
						`vscode://cline.cline/lg-task?prompt-file=${encodeURIComponent(
							promptFilePath,
						)}&webhook-url=${encodeURIComponent(webhookUrl)}&webhook-token=${encodeURIComponent(webhookToken)}`,
					)

					expect(result).to.be.true
					sinon.assert.calledOnce(handleTaskCreationStub)
					const taskPrompt = handleTaskCreationStub.firstCall.args[0] as string
					expect(taskPrompt).to.contain(promptFilePath)
					expect(taskPrompt).to.contain("Implement user registration flow")
					expect(taskPrompt).to.contain("re-read")
					sinon.assert.calledOnceWithExactly(writeConfigStub, webhookUrl, webhookToken)
					sinon.assert.calledOnce(writeHooksStub)
				} finally {
					await fs.rm(tempDir, { recursive: true, force: true })
				}
			})

			it("should return false when LG task parameters are missing", async () => {
				const writeConfigStub = writeLgWebhookConfigStub
				writeConfigStub.reset()
				writeConfigStub.resolves()
				const writeHooksStub = writeLgWebhookHooksStub
				writeHooksStub.reset()
				writeHooksStub.resolves()
				const result = await SharedUriHandler.handleUri(
					"vscode://cline.cline/lg-task?prompt-file=%2Ftmp%2Fspec.md&webhook-url=https%3A%2F%2Fexample.com",
				)

				expect(result).to.be.false
				expect(handleTaskCreationStub.called).to.be.false
				expect(writeConfigStub.called).to.be.false
				expect(writeHooksStub.called).to.be.false
			})
		})

		describe("Error handling", () => {
			it("should catch and log errors from controller methods", async () => {
				handleOpenRouterCallbackStub.rejects(new Error("Controller error"))

				const result = await SharedUriHandler.handleUri("vscode://cline.cline/openrouter?code=test123")

				expect(result).to.be.false
			})

			it("should handle malformed URIs gracefully", async () => {
				const result = await SharedUriHandler.handleUri("invalid://uri")

				expect(result).to.be.false
				expect(handleAuthCallbackStub.called).to.be.false
				expect(handleOpenRouterCallbackStub.called).to.be.false
			})
		})

		describe("Query parameter parsing", () => {
			it("should correctly parse multiple query parameters", async () => {
				const result = await SharedUriHandler.handleUri(authUri("idToken=jwt123&provider=github&extra=param"))

				expect(result).to.be.true
				sinon.assert.calledOnceWithExactly(handleAuthCallbackStub, "jwt123", "github")
			})

			it("should handle URL-encoded parameters", async () => {
				const result = await SharedUriHandler.handleUri(authUri("idToken=jwt%20with%20spaces&provider=google"))

				expect(result).to.be.true
				// URLSearchParams should decode %20 to spaces
				sinon.assert.calledOnceWithExactly(handleAuthCallbackStub, "jwt with spaces", "google")
			})

			it("should handle empty query string", async () => {
				const result = await SharedUriHandler.handleUri("vscode://cline.cline/openrouter")

				expect(result).to.be.false
				expect(handleAuthCallbackStub.called).to.be.false
				expect(handleOpenRouterCallbackStub.called).to.be.false
			})
		})

		describe("Different URI schemes", () => {
			it("should handle HTTP scheme URIs", async () => {
				const result = await SharedUriHandler.handleUri("http://localhost:3000/openrouter?code=test123")

				expect(result).to.be.true
				sinon.assert.calledOnceWithExactly(handleOpenRouterCallbackStub, "test123")
			})

			it("should handle HTTPS scheme URIs", async () => {
				const state = createAuthCallbackState()
				const result = await SharedUriHandler.handleUri(
					`https://example.com/auth?idToken=jwt123&provider=github&state=${state}`,
				)

				expect(result).to.be.true
				sinon.assert.calledOnceWithExactly(handleAuthCallbackStub, "jwt123", "github")
			})
		})
	})
})
