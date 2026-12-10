import { describe, expect, it, vi } from "vitest";
import {
	resolveMigrationNoticeKeyAction,
	resolveProviderNoticeKeyAction,
} from "./notice-dialog";

vi.mock("@opentui-ui/dialog/react", () => ({
	useDialogKeyboard: () => undefined,
}));

describe("resolveMigrationNoticeKeyAction", () => {
	it("opens the subscription page on Enter", () => {
		expect(resolveMigrationNoticeKeyAction({ name: "return" })).toBe("open");
		expect(resolveMigrationNoticeKeyAction({ name: "enter" })).toBe("open");
	});

	it("dismisses on Escape", () => {
		expect(resolveMigrationNoticeKeyAction({ name: "escape" })).toBe("dismiss");
	});

	it("dismisses on any other unmodified key so users are never stuck behind the promo", () => {
		for (const name of ["q", "x", "space", "tab", "backspace", "up"]) {
			expect(resolveMigrationNoticeKeyAction({ name })).toBe("dismiss");
		}
	});

	it("ignores modifier-held keys so holding Cmd/Ctrl to click the link never dismisses", () => {
		expect(resolveMigrationNoticeKeyAction({ name: "c", ctrl: true })).toBe(
			"ignore",
		);
		expect(resolveMigrationNoticeKeyAction({ name: "x", meta: true })).toBe(
			"ignore",
		);
		expect(resolveMigrationNoticeKeyAction({ name: "x", super: true })).toBe(
			"ignore",
		);
		// A bare modifier press (empty name) is ignored, not a dismiss.
		expect(resolveMigrationNoticeKeyAction({ name: "" })).toBe("ignore");
	});
});

describe("resolveProviderNoticeKeyAction", () => {
	it("moves between the two buttons with arrows and Tab", () => {
		for (const name of ["left", "right", "up", "down", "tab"]) {
			expect(resolveProviderNoticeKeyAction({ name }, 0)).toBe("switch");
		}
	});

	it("chooses another provider only on Enter over the first button", () => {
		expect(resolveProviderNoticeKeyAction({ name: "return" }, 0)).toBe(
			"configure",
		);
		expect(resolveProviderNoticeKeyAction({ name: "return" }, 1)).toBe(
			"dismiss",
		);
	});

	it("closes on Escape or any other key, and ignores modifier-held keys", () => {
		expect(resolveProviderNoticeKeyAction({ name: "escape" }, 0)).toBe(
			"dismiss",
		);
		expect(resolveProviderNoticeKeyAction({ name: "q" }, 0)).toBe("dismiss");
		expect(resolveProviderNoticeKeyAction({ name: "c", ctrl: true }, 0)).toBe(
			"ignore",
		);
	});
});
