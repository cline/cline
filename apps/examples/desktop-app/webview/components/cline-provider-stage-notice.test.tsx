// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ClineProviderStage } from "@/lib/cline-provider-stage";
import { clineProviderCapabilities as realCapabilities } from "@/lib/cline-provider-stage";
import {
	ClineProviderStageNotice,
	clearClineProviderStageDismissalForTesting,
} from "./cline-provider-stage-notice";

const state = vi.hoisted(() => ({
	stage: undefined as ClineProviderStage | undefined,
}));
vi.mock("@/hooks/use-feature-flags", () => ({
	useFeatureFlags: () => ({
		clineProviderStage: state.stage,
		capabilities: realCapabilities(state.stage),
	}),
}));
const { openExternalUrl } = vi.hoisted(() => ({ openExternalUrl: vi.fn() }));
vi.mock("@/lib/desktop-client", () => ({ openExternalUrl }));

let root: Root;
let host: HTMLDivElement;
const configure = vi.fn();
async function render(provider = "cline", visible = true) {
	await act(async () =>
		root.render(
			<ClineProviderStageNotice
				provider={provider}
				visible={visible}
				onConfigure={configure}
			/>,
		),
	);
}
const dialog = () => document.querySelector('[role="dialog"]');

beforeEach(() => {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
	state.stage = undefined;
	clearClineProviderStageDismissalForTesting();
	configure.mockReset();
	openExternalUrl.mockReset();
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
});
afterEach(async () => {
	await act(async () => root.unmount());
	host.remove();
});

describe("ClineProviderStageNotice", () => {
	it.each([
		undefined,
		{ stage: "paused" as const },
	])("stays hidden for stage %o", async (stage) => {
		state.stage = stage;
		await render();
		expect(dialog()).toBeNull();
	});

	it("shows only for Cline-managed providers on a visible pane", async () => {
		state.stage = { stage: "warning" };
		await render("anthropic");
		expect(dialog()).toBeNull();
		await render("cline", false);
		expect(dialog()).toBeNull();
		await render("cline-pass");
		expect(dialog()).not.toBeNull();
	});

	it("uses payload copy and default copy per field", async () => {
		state.stage = {
			stage: "warning",
			announcement: {
				message: "Custom message",
				supportUrl: "https://example.com/support",
			},
		};
		await render();
		expect(dialog()?.textContent).toContain("Cline provider is retiring");
		expect(dialog()?.textContent).toContain("Custom message");
		await act(async () => document.querySelector("a")?.click());
		expect(openExternalUrl).toHaveBeenCalledWith("https://example.com/support");
	});

	it("shows once per launch after dismissal, across stages and tasks", async () => {
		state.stage = { stage: "warning" };
		await render();
		await act(async () =>
			document.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
			),
		);
		expect(dialog()).toBeNull();
		state.stage = { stage: "removed" };
		await render("cline-pass");
		expect(dialog()).toBeNull();
	});

	it("opens provider settings from the removed notice", async () => {
		state.stage = { stage: "removed" };
		await render();
		expect(dialog()?.textContent).toContain("Cline provider has been retired");
		await act(async () =>
			[...document.querySelectorAll("button")]
				.find((button) => button.textContent === "Configure another provider")
				?.click(),
		);
		expect(configure).toHaveBeenCalledOnce();
		expect(dialog()).toBeNull();
	});
});
