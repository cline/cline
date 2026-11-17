import { describe, expect, it } from "vitest";
import {
	CLINE_PASS_SUBSCRIBERS_ONLY_MESSAGE,
	formatRunError,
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
		expect(text).toBe(CLINE_PASS_SUBSCRIBERS_ONLY_MESSAGE);
		expect(text).not.toContain("http");
		expect(withoutClinePassOffer(sdkError, false)).toBe(text);
	});
	it("leaves other errors unchanged", () => {
		expect(withoutClinePassOffer("Unauthorized", false)).toBe("Unauthorized");
	});
});
