import { describe, expect, it } from "vitest";
import { resolveClineProviderStage } from "./cline-provider-stage";

describe("resolveClineProviderStage", () => {
	it.each([
		false,
		undefined,
		null,
		"",
	])("returns no stage when the flag is off (%s)", (variant) => {
		expect(resolveClineProviderStage(variant)).toBeUndefined();
	});

	it.each([
		"paused",
		true,
		"unknown",
	])("uses the paused stage for variant %s", (variant) => {
		expect(resolveClineProviderStage(variant)).toEqual({ stage: "paused" });
	});
});
