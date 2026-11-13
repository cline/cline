// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clineProviderCapabilities as realCapabilities } from "@/lib/cline-provider-stage";

const mocks = vi.hoisted(() => ({
	stage: undefined as { stage: string } | undefined,
}));
vi.mock("@/hooks/use-feature-flags", () => ({
	useFeatureFlags: () => ({
		clineProviderStage: mocks.stage,
		capabilities: realCapabilities(mocks.stage),
	}),
}));
vi.mock("@/lib/composio", () => ({
	fetchComposioStatus: async () => ({ configured: false, integrations: [] }),
}));
vi.mock("@/lib/desktop-client", () => ({
	desktopClient: { invoke: async () => ({}), subscribe: () => () => {} },
	openExternalUrl: vi.fn(),
}));
vi.mock("./composio-connectors-view", () => ({
	ComposioConnectorsView: () => <div>connectors-panel</div>,
}));
vi.mock("./extensions-view", () => ({
	invalidateExtensionInventoryCache: vi.fn(),
	CustomizationSectionView: ({ section }: { section: string }) => (
		<div>{section}-panel</div>
	),
}));
vi.mock("./mcp-view", () => ({
	McpServersContent: () => <div>mcp-panel</div>,
}));

import { CustomizeView } from "./customize-view";

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
	vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
	mocks.stage = undefined;
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
	vi.unstubAllGlobals();
});

function tabLabels() {
	return [...container.querySelectorAll("button")].map((button) =>
		button.textContent?.trim(),
	);
}

describe("CustomizeView", () => {
	it.each([
		undefined,
		"paused",
		"warning",
	])("opens on Connectors when the stage is %s", async (stage) => {
		mocks.stage = stage ? { stage } : undefined;
		await act(async () => root.render(<CustomizeView />));
		expect(tabLabels().some((label) => label?.startsWith("Connectors"))).toBe(
			true,
		);
		expect(container.textContent).toContain("connectors-panel");
	});

	it("removes the Connectors tab in the removed stage and opens on Tools", async () => {
		mocks.stage = { stage: "removed" };
		await act(async () => root.render(<CustomizeView />));
		expect(tabLabels().some((label) => label?.startsWith("Connectors"))).toBe(
			false,
		);
		expect(container.textContent).not.toContain("connectors-panel");
		expect(container.textContent).toContain("Tools-panel");
	});
});
