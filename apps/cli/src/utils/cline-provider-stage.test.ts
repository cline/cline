import { describe, expect, it } from "vitest";
import {
	ClineProviderRemovedError,
	getClineProviderStageNotice,
	isClineProviderRemoved,
} from "./cline-provider-stage";

const payload = {
	title: " Cline provider is retiring ",
	message: "Custom notice copy.",
	supportUrl: "https://example.com/support",
};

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
