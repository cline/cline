import { describe, expect, it } from "vitest";
import {
	ClineProviderRemovedError,
	getClineProviderStageNotice,
	isClineProviderRemoved,
	resolveClineProviderStage,
} from "./cline-provider-stage";

const payload = {
	title: " Cline provider is retiring ",
	message: "Custom notice copy.",
	supportUrl: "https://example.com/support",
};

describe("resolveClineProviderStage", () => {
	it.each([
		false,
		undefined,
		"",
	])("returns no state when the flag is off (%p)", (variant) => {
		expect(resolveClineProviderStage(variant, payload)).toBeUndefined();
	});

	it.each([
		"paused",
		"warning",
		"removed",
	] as const)("uses the %s variant as the stage", (stage) => {
		expect(resolveClineProviderStage(stage, payload)?.stage).toBe(stage);
	});

	it.each([
		true,
		"unknown",
	])("falls back to paused for variant %p", (variant) => {
		expect(resolveClineProviderStage(variant, payload)?.stage).toBe("paused");
	});

	it("accepts JSON payloads and trims copy", () => {
		expect(
			resolveClineProviderStage("warning", JSON.stringify(payload)),
		).toEqual({
			stage: "warning",
			announcement: { ...payload, title: "Cline provider is retiring" },
		});
	});

	it.each([
		[{ ...payload, title: " " }, "title"],
		[{ ...payload, message: 42 }, "message"],
		[{ ...payload, supportUrl: "http://example.com/support" }, "supportUrl"],
		[
			{ ...payload, supportUrl: "https://user:pass@example.com/support" },
			"supportUrl",
		],
		[{ ...payload, supportUrl: "not a url" }, "supportUrl"],
	] as const)("drops only the invalid field %#", (invalidPayload, field) => {
		const announcement = resolveClineProviderStage(
			"warning",
			invalidPayload,
		)?.announcement;
		expect(announcement).not.toHaveProperty(field);
		expect(Object.keys(announcement ?? {})).toHaveLength(2);
	});

	it("keeps the stage when the payload is not JSON", () => {
		expect(resolveClineProviderStage("warning", "not json")).toEqual({
			stage: "warning",
		});
	});
});

describe("isClineProviderRemoved", () => {
	it.each(["cline", "cline-pass"])("blocks only removed %s", (provider) => {
		expect(isClineProviderRemoved(provider, { stage: "warning" })).toBe(false);
		expect(isClineProviderRemoved(provider, { stage: "removed" })).toBe(true);
		expect(isClineProviderRemoved("anthropic", { stage: "removed" })).toBe(
			false,
		);
	});

	it("uses a typed error with the guidance", () => {
		const error = new ClineProviderRemovedError();
		expect(error).toBeInstanceOf(ClineProviderRemovedError);
		expect(error.message).toContain(
			"Your saved settings and conversations have not been changed.",
		);
	});
});

describe("getClineProviderStageNotice", () => {
	it("shows only for Cline providers in the warning and removed stages", () => {
		expect(
			getClineProviderStageNotice("anthropic", { stage: "warning" }),
		).toBeUndefined();
		expect(
			getClineProviderStageNotice("cline", { stage: "paused" }),
		).toBeUndefined();
		expect(
			getClineProviderStageNotice("cline-pass", { stage: "removed" })?.title,
		).toBe("Cline provider has been retired");
	});

	it("uses payload copy with default fallbacks", () => {
		const notice = getClineProviderStageNotice("cline", {
			stage: "warning",
			announcement: { message: "Custom", supportUrl: payload.supportUrl },
		});
		expect(notice).toMatchObject({
			title: "Cline provider is retiring",
			body: "Custom",
			url: payload.supportUrl,
			anyView: true,
			configureProvider: true,
		});
	});
});
