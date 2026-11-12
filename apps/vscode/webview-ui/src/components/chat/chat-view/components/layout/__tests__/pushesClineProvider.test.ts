import { BannerActionType, type BannerCardData } from "@shared/cline/banner"
import { describe, expect, it } from "vitest"
import { pushesClineProvider } from "../WelcomeSection"

const banner = (overrides: Partial<BannerCardData> = {}): BannerCardData => ({
	id: "b",
	title: "t",
	description: "d",
	...overrides,
})

describe("pushesClineProvider", () => {
	it("keeps banners that only target signed-in users", () => {
		expect(pushesClineProvider(banner({ isClineUserOnly: true }))).toBe(false)
	})

	it("keeps banners that open settings for another provider", () => {
		expect(
			pushesClineProvider(banner({ actions: [{ title: "x", action: BannerActionType.ShowApiSettings, arg: "openai" }] })),
		).toBe(false)
	})

	it.each([
		{ action: BannerActionType.ShowAccount },
		{ action: BannerActionType.SetModel, arg: "anthropic/claude" },
		{ action: BannerActionType.ShowApiSettings, arg: "cline" },
		{ action: BannerActionType.ShowApiSettings, arg: "cline-pass" },
	])("hides banners that push Cline ($action $arg)", (action) => {
		expect(pushesClineProvider(banner({ actions: [{ title: "x", ...action }] }))).toBe(true)
	})
})
