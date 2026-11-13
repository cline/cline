import { describe, expect, it } from "vitest";
import { clineProviderCapabilities } from "../../utils/cline-provider-stage";
import { isCloudSessionsEnabled } from "./cloud-sessions";

describe("isCloudSessionsEnabled", () => {
	const optedIn = { CLINE_CLOUD_SESSIONS: "1" };

	it("follows the opt-in without a Cline provider stage", () => {
		expect(
			isCloudSessionsEnabled(optedIn, clineProviderCapabilities(undefined)),
		).toBe(true);
		expect(
			isCloudSessionsEnabled({}, clineProviderCapabilities(undefined)),
		).toBe(false);
	});

	it.each([
		"paused",
		"warning",
		"removed",
	] as const)("stops new cloud sessions in the %s stage", (stage) => {
		expect(
			isCloudSessionsEnabled(optedIn, clineProviderCapabilities({ stage })),
		).toBe(false);
	});
});
