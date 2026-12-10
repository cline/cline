import { describe, expect, it } from "vitest";
import {
	CLINE_PROVIDER_ANNOUNCEMENT_URL,
	CLINE_PROVIDER_REFUNDS_URL,
	clineProviderCapabilities,
	clineProviderStageNotice,
	clineProviderStageTitle,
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

describe("clineProviderStageNotice", () => {
	it.each([
		undefined,
		{ stage: "paused" } as const,
	])("has no notice for %s", (state) => {
		expect(clineProviderStageNotice(state, "tasks")).toBeUndefined();
	});

	it("uses the built-in copy and links", () => {
		const warning = clineProviderStageNotice({ stage: "warning" }, "tasks");
		expect(warning).toMatchObject({
			stage: "warning",
			title: clineProviderStageTitle("warning"),
			announcementUrl: CLINE_PROVIDER_ANNOUNCEMENT_URL,
			refundsUrl: CLINE_PROVIDER_REFUNDS_URL,
		});
		expect(warning?.message).toContain(
			`read full announcement and timeline here: ${CLINE_PROVIDER_ANNOUNCEMENT_URL}\n\n`,
		);
		expect(warning?.message).toContain("Your local tasks will stay available.");
		expect(
			clineProviderStageNotice({ stage: "warning" }, "conversations")?.message,
		).toContain("Your local conversations and projects will stay available.");
		const removed = clineProviderStageNotice(
			{ stage: "removed" },
			"conversations",
		);
		expect(removed?.title).toContain("ended on");
		expect(removed?.message).toContain("Your conversations and settings");
	});

	it("names the payload title in removed-stage messages", () => {
		const state = resolveClineProviderStage("removed", {
			title: "Cline ended on May 1.",
		});
		expect(clineProviderStageTitle("removed", state)).toBe(
			"Cline ended on May 1",
		);
		// A title for another stage does not leak in.
		expect(clineProviderStageTitle("warning", state)).toBe(
			clineProviderStageTitle("warning"),
		);
	});

	it("lets the payload override the title, message and announcement link", () => {
		expect(
			clineProviderStageNotice(
				resolveClineProviderStage("warning", payload),
				"tasks",
			),
		).toMatchObject({
			title: "Title",
			message: "Message",
			announcementUrl: "https://example.com/support",
			refundsUrl: CLINE_PROVIDER_REFUNDS_URL,
		});
	});
});
