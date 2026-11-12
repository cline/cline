import { describe, expect, it } from "vitest";
import { resolveClineProviderStage } from "./cline-provider-stage";

describe("resolveClineProviderStage", () => {
	it.each([
		false,
		undefined,
		"",
	])("returns no state when the flag is off (%p)", (variant) => {
		expect(resolveClineProviderStage(variant)).toBeUndefined();
	});

	it.each([
		"paused",
		true,
		"unknown",
	])("uses the paused stage for variant %p", (variant) => {
		expect(resolveClineProviderStage(variant)).toEqual({ stage: "paused" });
	});
});
