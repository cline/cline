// @vitest-environment jsdom
import {
	CLINE_PROVIDER_ANNOUNCEMENT_URL,
	CLINE_PROVIDER_REFUNDS_URL,
	clineProviderStageTitle,
} from "@cline/shared/browser";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ClineProviderStage } from "@/lib/cline-provider-stage";
import { clineProviderCapabilities as realCapabilities } from "@/lib/cline-provider-stage";
import {
	CLINE_PROVIDER_NOTICE_STORAGE_KEY,
	ClineProviderStageNotice,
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
async function remount() {
	await act(async () => root.unmount());
	root = createRoot(host);
	await render();
}
const dialog = () => document.querySelector('[role="dialog"]');
const banner = () => document.querySelector("[data-cline-provider-banner]");
const button = (label: string) =>
	[...document.querySelectorAll("button")].find(
		(element) => element.textContent === label,
	);
const link = (label: string) =>
	[...document.querySelectorAll("a")].find(
		(element) => element.textContent === label,
	);

beforeEach(() => {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
	state.stage = undefined;
	window.localStorage.clear();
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
		expect(banner()).toBeNull();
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

	it("leads with the date and always links the announcement and refunds", async () => {
		state.stage = { stage: "warning" };
		await render();
		expect(dialog()?.textContent).toContain(clineProviderStageTitle("warning"));
		expect(dialog()?.textContent).toContain(
			"Your local conversations and projects will stay available.",
		);
		// The warning text links the announcement inline, so no separate link.
		expect(link("Read the announcement")).toBeFalsy();
		await act(async () => link(CLINE_PROVIDER_ANNOUNCEMENT_URL)?.click());
		expect(dialog()?.textContent).toContain(
			`See our ClinePass refund policy here: ${CLINE_PROVIDER_REFUNDS_URL}`,
		);
		await act(async () => link(CLINE_PROVIDER_REFUNDS_URL)?.click());
		expect(openExternalUrl.mock.calls).toEqual([
			[CLINE_PROVIDER_ANNOUNCEMENT_URL],
			[CLINE_PROVIDER_REFUNDS_URL],
		]);
	});

	it("uses the payload copy and announcement link", async () => {
		state.stage = {
			stage: "warning",
			announcement: {
				message: "Custom message",
				supportUrl: "https://example.com/support",
			},
		};
		await render();
		expect(dialog()?.textContent).toContain(clineProviderStageTitle("warning"));
		expect(dialog()?.textContent).toContain("Custom message");
		await act(async () => link("Read the announcement")?.click());
		expect(openExternalUrl).toHaveBeenCalledWith("https://example.com/support");
	});

	it("shows the dialog once per stage, then a banner, across restarts", async () => {
		state.stage = { stage: "warning" };
		await render();
		await act(async () =>
			document.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
			),
		);
		expect(dialog()).toBeNull();
		expect(window.localStorage.getItem(CLINE_PROVIDER_NOTICE_STORAGE_KEY)).toBe(
			"warning",
		);
		expect(banner()?.getAttribute("data-cline-provider-banner")).toBe(
			"warning",
		);
		expect(banner()?.textContent).toContain(clineProviderStageTitle("warning"));
		expect(banner()?.querySelector("button")).toBeNull();

		await remount();
		expect(dialog()).toBeNull();
		expect(banner()).not.toBeNull();

		state.stage = { stage: "removed" };
		await render();
		expect(dialog()?.textContent).toContain(clineProviderStageTitle("removed"));
		expect(banner()).toBeNull();
	});

	it("closes with the close button, and has no Got it button", async () => {
		state.stage = { stage: "removed" };
		await render();
		expect(button("Got it")).toBeUndefined();
		await act(async () => button("Close")?.click());
		expect(dialog()).toBeNull();
		expect(configure).not.toHaveBeenCalled();
		expect(banner()?.getAttribute("data-cline-provider-banner")).toBe(
			"removed",
		);
	});

	it("opens provider settings with Choose another provider", async () => {
		state.stage = { stage: "removed" };
		await render();
		await act(async () => button("Choose another provider")?.click());
		expect(configure).toHaveBeenCalledOnce();
		expect(dialog()).toBeNull();
		expect(window.localStorage.getItem(CLINE_PROVIDER_NOTICE_STORAGE_KEY)).toBe(
			"removed",
		);
	});
});
