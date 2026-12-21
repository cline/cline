import { describe, expect, it } from "bun:test"
import { createControlledRepairValidationCheck } from "../ControlledRepairValidation"

describe("createControlledRepairValidationCheck", () => {
	const evidence = {
		command: "bun run test",
		durationMs: 1250,
	}

	it("marks only an observed zero exit code as passed", () => {
		expect(createControlledRepairValidationCheck("tests", {
			...evidence,
			completion: { exitCode: 0 },
		})).toMatchObject({ id: "tests", status: "passed", exitCode: 0, command: "bun run test", durationMs: 1250 })
	})

	it("preserves non-zero exit codes as failures", () => {
		expect(createControlledRepairValidationCheck("tests", {
			...evidence,
			completion: { exitCode: 2 },
		})).toMatchObject({ status: "failed", exitCode: 2 })
	})

	it("does not treat missing, null, or unobserved completion as success", () => {
		for (const completion of [undefined, { exitCode: null }, { unobservedCommand: { source: "sendText" as const, ownership: "managed" as const } }]) {
			expect(createControlledRepairValidationCheck("tests", { ...evidence, completion }).status).toBe("not_run")
		}
	})

	it("treats terminal closure as unknown even if a stale exit code exists", () => {
		expect(createControlledRepairValidationCheck("tests", {
			...evidence,
			completion: { exitCode: 0, terminalClosed: true },
		})).toMatchObject({ status: "not_run" })
		expect(createControlledRepairValidationCheck("tests", {
			...evidence,
			completion: { exitCode: 0, terminalClosed: true },
		})).not.toHaveProperty("exitCode")
	})

	it("records process signals as failures, not user cancellation", () => {
		expect(createControlledRepairValidationCheck("tests", {
			...evidence,
			completion: { signal: "SIGINT" },
		})).toMatchObject({ status: "failed" })
	})

	it("rejects malformed metadata", () => {
		expect(() => createControlledRepairValidationCheck("", { ...evidence, completion: { exitCode: 0 } })).toThrow("Invalid validation check id")
		expect(() => createControlledRepairValidationCheck("tests", { ...evidence, command: " " })).toThrow("Invalid validation command")
		expect(() => createControlledRepairValidationCheck("tests", { ...evidence, durationMs: -1 })).toThrow("Invalid validation duration")
	})
})
