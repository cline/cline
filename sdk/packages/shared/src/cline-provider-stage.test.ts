import { describe, expect, it } from "vitest";
import {
	clineProviderCapabilities,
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

describe("clineProviderCapabilities", () => {
	it("opens everything without a stage and closes more at each stage", () => {
		expect(clineProviderCapabilities(undefined)).toEqual({
			canSignUp: true,
			canPurchase: true,
			canStartCloud: true,
			showNotice: false,
			canUseClineProvider: true,
			canUseConnectors: true,
		});
		expect(clineProviderCapabilities({ stage: "paused" })).toMatchObject({
			canSignUp: false,
			showNotice: false,
			canUseClineProvider: true,
		});
		expect(clineProviderCapabilities({ stage: "warning" })).toMatchObject({
			showNotice: true,
			canUseClineProvider: true,
		});
		expect(clineProviderCapabilities({ stage: "removed" })).toMatchObject({
			showNotice: true,
			canUseClineProvider: false,
			canUseConnectors: false,
		});
	});
});
