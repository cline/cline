import { describe, expect, it } from "vitest";
import {
	assertClineProviderAvailable,
	ClineProviderRemovedError,
	resolveClineProviderStage,
} from "./cline-provider-stage";

const payload = {
	title: " Title ",
	message: " Message ",
	supportUrl: "https://example.com/support",
};

describe("resolveClineProviderStage", () => {
	it.each([
		false,
		undefined,
		null,
		"",
	])("returns no stage when the flag is off (%s)", (variant) => {
		expect(resolveClineProviderStage(variant, payload)).toBeUndefined();
	});

	it.each([
		["paused", "paused"],
		["warning", "warning"],
		["removed", "removed"],
		[true, "paused"],
		["unknown", "paused"],
	])("maps variant %s to %s", (variant, stage) => {
		expect(resolveClineProviderStage(variant)).toEqual({ stage });
	});

	it("accepts a JSON payload and trims the copy", () => {
		expect(
			resolveClineProviderStage("warning", JSON.stringify(payload)),
		).toEqual({
			stage: "warning",
			announcement: {
				title: "Title",
				message: "Message",
				supportUrl: "https://example.com/support",
			},
		});
	});

	it.each([
		[{ ...payload, title: " " }, "title"],
		[{ ...payload, message: 3 }, "message"],
		[{ ...payload, supportUrl: "http://example.com" }, "supportUrl"],
		[{ ...payload, supportUrl: "https://user:pass@example.com" }, "supportUrl"],
		[{ ...payload, supportUrl: "javascript:alert(1)" }, "supportUrl"],
	] as const)("drops only the invalid field %#", (invalid, field) => {
		const announcement = resolveClineProviderStage(
			"warning",
			invalid,
		)?.announcement;
		expect(announcement).not.toHaveProperty(field);
		expect(Object.keys(announcement ?? {})).toHaveLength(2);
	});

	it("keeps the stage with a malformed payload", () => {
		expect(resolveClineProviderStage("removed", "not json")).toEqual({
			stage: "removed",
		});
	});
});

describe("assertClineProviderAvailable", () => {
	it.each(["cline", "cline-pass"])("blocks %s only when removed", (id) => {
		for (const stage of ["paused", "warning"] as const) {
			expect(() => assertClineProviderAvailable({ stage }, id)).not.toThrow();
		}
		expect(() => assertClineProviderAvailable(undefined, id)).not.toThrow();
		expect(() =>
			assertClineProviderAvailable({ stage: "removed" }, id),
		).toThrow(ClineProviderRemovedError);
	});

	it.each(["anthropic", "openrouter", undefined])("allows %s", (id) => {
		expect(() =>
			assertClineProviderAvailable({ stage: "removed" }, id),
		).not.toThrow();
	});
});
