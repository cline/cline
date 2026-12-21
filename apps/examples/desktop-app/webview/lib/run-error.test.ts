import { describe, expect, it } from "vitest";
import {
	CLINE_PROVIDER_REMOVED_MESSAGE,
	clineProviderRemovedMessage,
} from "./cline-provider-stage";
import {
	CLINE_CREDIT_PURCHASES_ENDED_HINT,
	CLINE_PASS_SUBSCRIBERS_ONLY_MESSAGE,
	formatRunError,
	needsAnotherProvider,
	withoutClinePassOffer,
} from "./run-error";

describe("formatRunError", () => {
	it.each([
		"API key expired",
		"The run failed because the API key expired",
		"The run failed: Unauthorized",
	])("adds guidance exactly once for %s", (detail) => {
		const auth = { providerId: "openrouter" };
		const formatted = formatRunError(detail, "openrouter", auth);
		expect(formatted).toContain("Settings → Providers");
		expect(formatted.match(/The run failed/g)).toHaveLength(1);
		expect(formatRunError(formatted, "openrouter", auth)).toBe(formatted);
	});
	it("does not suggest changing credentials for a token limit", () => {
		expect(
			formatRunError("The run failed: maximum context tokens exceeded"),
		).not.toContain("Settings");
	});
});

it.each([
	"session expired",
	"not logged in",
	"Please /login",
	"Please authenticate",
])("preserves CLI guidance for %s", (detail) => {
	const auth = { providerId: "claude-code", localCli: { command: "claude" } };
	const text = formatRunError(detail, "claude-code", auth);
	expect(text).toContain("`claude` CLI");
	expect(text).not.toContain("Settings");
	expect(formatRunError(text, "claude-code", auth)).toBe(text);
});

it("uses neutral guidance when restored errors have no auth metadata", () => {
	const text = formatRunError("session expired", "claude-code");
	expect(text).toContain("your provider's authentication method");
	expect(text).not.toContain("Settings");
	expect(formatRunError(text, "claude-code")).toBe(text);
});

describe("ClinePass offer once purchases stop", () => {
	const sdkError =
		"No access to ClinePass subscription models yet. Subscribe to ClinePass, the low cost open weights model coding plan: https://app.cline.bot/dashboard/subscription?personal=true";
	it("keeps the subscribe text while purchases are open", () => {
		expect(formatRunError(sdkError, "cline-pass")).toContain("Subscribe");
	});
	it("replaces it with no link once purchases stop", () => {
		const text = formatRunError(sdkError, "cline-pass", undefined, false);
		expect(text).toBe(
			"ClinePass is no longer accepting new subscribers. Choose another provider to continue.",
		);
		expect(text).toBe(CLINE_PASS_SUBSCRIBERS_ONLY_MESSAGE);
		expect(withoutClinePassOffer(sdkError, false)).toBe(text);
		expect(needsAnotherProvider(text)).toBe(true);
	});
	it("leaves other errors unchanged", () => {
		expect(withoutClinePassOffer("Unauthorized", false)).toBe("Unauthorized");
	});
});

describe("Cline provider stage errors", () => {
	it("shows the removed block as guidance, without the failure prefix", () => {
		expect(CLINE_PROVIDER_REMOVED_MESSAGE).toBe(
			"Cline credits and ClinePass ended on January 15, 2027. Choose another provider to continue. Your conversations and settings are not affected.",
		);
		for (const detail of [
			CLINE_PROVIDER_REMOVED_MESSAGE,
			`The run failed: ${CLINE_PROVIDER_REMOVED_MESSAGE}`,
		]) {
			expect(formatRunError(detail, "cline")).toBe(
				CLINE_PROVIDER_REMOVED_MESSAGE,
			);
		}
		expect(needsAnotherProvider(CLINE_PROVIDER_REMOVED_MESSAGE)).toBe(true);
	});

	it("leads the removed block with the PostHog title", () => {
		const message = clineProviderRemovedMessage({
			stage: "removed",
			announcement: {
				title: "Cline credits and ClinePass ended on May 1, 2027",
			},
		});
		expect(message).toBe(
			"Cline credits and ClinePass ended on May 1, 2027. Choose another provider to continue. Your conversations and settings are not affected.",
		);
		expect(formatRunError(`The run failed: ${message}`, "cline")).toBe(message);
		expect(needsAnotherProvider(message)).toBe(true);
	});

	it("explains out-of-credits failures once purchases stop", () => {
		const detail = "Not enough credits available";
		expect(formatRunError(detail, "cline")).toBe(
			"The run failed: Not enough credits available",
		);
		const text = formatRunError(detail, "cline", undefined, false);
		expect(text).toBe(
			"The run failed: Not enough credits available. Credit purchases have ended. Choose another provider to continue.",
		);
		expect(text.endsWith(CLINE_CREDIT_PURCHASES_ENDED_HINT)).toBe(true);
		expect(formatRunError(text, "cline", undefined, false)).toBe(text);
		expect(needsAnotherProvider(text)).toBe(true);
		// Other providers' credit errors are theirs to fix.
		expect(formatRunError(detail, "openrouter", undefined, false)).toBe(
			"The run failed: Not enough credits available",
		);
		expect(needsAnotherProvider("The run failed: Unauthorized")).toBe(false);
	});
});
