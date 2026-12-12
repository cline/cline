import { describe, expect, it } from "vitest"
import { ACCEPTED_IMAGE_MIME_TYPES, isAcceptedImageType, isImageMimeType, modelLacksImageSupport } from "./imageAttachments"

describe("ACCEPTED_IMAGE_MIME_TYPES", () => {
	it("contains png, jpeg, and webp", () => {
		expect(ACCEPTED_IMAGE_MIME_TYPES.has("image/png")).toBe(true)
		expect(ACCEPTED_IMAGE_MIME_TYPES.has("image/jpeg")).toBe(true)
		expect(ACCEPTED_IMAGE_MIME_TYPES.has("image/webp")).toBe(true)
	})
})

describe("isAcceptedImageType", () => {
	it("accepts png, jpeg and webp", () => {
		expect(isAcceptedImageType("image/png")).toBe(true)
		expect(isAcceptedImageType("image/jpeg")).toBe(true)
		expect(isAcceptedImageType("image/webp")).toBe(true)
	})

	it("rejects other image MIME types", () => {
		expect(isAcceptedImageType("image/gif")).toBe(false)
		expect(isAcceptedImageType("image/svg+xml")).toBe(false)
		expect(isAcceptedImageType("image/heic")).toBe(false)
	})

	it("rejects non-images and empty strings", () => {
		expect(isAcceptedImageType("text/plain")).toBe(false)
		expect(isAcceptedImageType("")).toBe(false)
	})
})

describe("isImageMimeType", () => {
	it("matches any image/* including rejected ones", () => {
		expect(isImageMimeType("image/gif")).toBe(true)
		expect(isImageMimeType("image/png")).toBe(true)
	})

	it("rejects non-images", () => {
		expect(isImageMimeType("application/pdf")).toBe(false)
		expect(isImageMimeType("")).toBe(false)
	})
})

describe("modelLacksImageSupport", () => {
	it("fails open on undefined", () => {
		expect(modelLacksImageSupport(undefined)).toBe(false)
	})

	it("fails open on true", () => {
		expect(modelLacksImageSupport(true)).toBe(false)
	})

	it("trips only on false", () => {
		expect(modelLacksImageSupport(false)).toBe(true)
	})
})
