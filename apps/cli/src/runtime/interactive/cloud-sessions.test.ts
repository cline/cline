import { describe, expect, it } from "vitest";
import { isCloudSessionsEnabled } from "./cloud-sessions";

describe("isCloudSessionsEnabled", () => {
	const optedIn = { CLINE_CLOUD_SESSIONS: "1" };

	it("follows the opt-in without a Cline provider stage", () => {
		expect(isCloudSessionsEnabled(optedIn, undefined)).toBe(true);
		expect(isCloudSessionsEnabled({}, undefined)).toBe(false);
	});

	it.each([
		"paused",
		"warning",
		"removed",
	] as const)("stops new cloud sessions in the %s stage", (stage) => {
		expect(isCloudSessionsEnabled(optedIn, { stage })).toBe(false);
	});
});
