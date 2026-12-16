/**
 * Accepted image MIME types for chat attachments.
 * Mirrors what Anthropic and OpenRouter accept; .jpg arrives as image/jpeg.
 */
export const ACCEPTED_IMAGE_MIME_TYPES = new Set(["image/png", "image/jpeg", "image/webp"])

export const isAcceptedImageType = (mime: string): boolean => ACCEPTED_IMAGE_MIME_TYPES.has(mime)

/** Any image/* MIME, accepted or not — lets callers explain a refusal. */
export const isImageMimeType = (mime: string): boolean => mime.startsWith("image/")

/**
 * True only when the model is known to lack image input. Unknown (undefined)
 * fails open: useNormalizedApiConfiguration returns undefined while
 * resolveModelInfo is in flight.
 */
export const modelLacksImageSupport = (supportsImages: boolean | undefined): boolean => supportsImages === false
