import { describe, expect, it } from "bun:test"
import { resolveClineProviderStage } from "./cline-provider-stage"

const payload = {
	title: " Cline provider is retiring ",
	message: "Custom popup copy.",
	supportUrl: "https://example.com/support",
}

describe("resolveClineProviderStage", () => {
	it.each([false, undefined, ""])("returns no state when the flag is off (%p)", (variant) => {
		expect(resolveClineProviderStage(variant, payload)).toBeUndefined()
	})

	it.each(["paused", "warning", "removed"] as const)("uses the %s variant as the stage", (stage) => {
		expect(resolveClineProviderStage(stage, payload)?.stage).toBe(stage)
	})

	it.each([true, "unknown"])("falls back to paused for variant %p", (variant) => {
		expect(resolveClineProviderStage(variant, payload)?.stage).toBe("paused")
	})

	it("accepts JSON payloads and trims copy", () => {
		expect(resolveClineProviderStage("warning", JSON.stringify(payload))).toEqual({
			stage: "warning",
			announcement: { ...payload, title: "Cline provider is retiring" },
		})
	})

	it("keeps valid fields when another field is missing", () => {
		expect(resolveClineProviderStage("warning", { supportUrl: payload.supportUrl })).toEqual({
			stage: "warning",
			announcement: { supportUrl: payload.supportUrl },
		})
	})

	it.each([
		[{ ...payload, title: " " }, "title"],
		[{ ...payload, message: 42 }, "message"],
		[{ ...payload, supportUrl: "http://example.com/support" }, "supportUrl"],
		[{ ...payload, supportUrl: "https://user:pass@example.com/support" }, "supportUrl"],
		[{ ...payload, supportUrl: "not a url" }, "supportUrl"],
	] as const)("drops only the invalid field %#", (invalidPayload, field) => {
		const announcement = resolveClineProviderStage("warning", invalidPayload)?.announcement
		expect(announcement).not.toHaveProperty(field)
		expect(Object.keys(announcement ?? {})).toHaveLength(2)
	})

	it("keeps the gate when the payload is not JSON", () => {
		expect(resolveClineProviderStage("warning", "not json")).toEqual({ stage: "warning" })
	})
})
