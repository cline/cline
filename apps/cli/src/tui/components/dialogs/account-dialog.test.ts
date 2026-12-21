import { describe, expect, it, vi } from "vitest";
import { getUnauthenticatedActions } from "./account-dialog";

vi.mock("@opentui-ui/dialog/react", () => ({
	useDialogKeyboard: () => undefined,
}));
vi.mock("../../hooks/use-theme", () => ({ useDialogPalette: () => ({}) }));

describe("getUnauthenticatedActions", () => {
	it("offers sign-in only when new Cline accounts are paused", () => {
		expect(getUnauthenticatedActions(false)[0]?.label).toBe(
			"Sign in or create account",
		);
		expect(getUnauthenticatedActions(true)[0]?.label).toBe("Sign in to Cline");
	});
});
