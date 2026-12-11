import { render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"

const ifFileExistsRelativePath = vi.fn().mockResolvedValue({ value: true })
vi.mock("@/services/grpc-client", () => ({
	FileServiceClient: {
		ifFileExistsRelativePath: (request: unknown) => ifFileExistsRelativePath(request),
		openFileRelativePath: vi.fn(),
	},
	StateServiceClient: { togglePlanActModeProto: vi.fn() },
}))
vi.mock("@/context/ExtensionStateContext", () => ({
	useExtensionState: () => ({ mode: "act" }),
}))

import MarkdownBlock from "./MarkdownBlock"

describe("MarkdownBlock", () => {
	it("keeps a confirmed file link while the same block keeps streaming", async () => {
		ifFileExistsRelativePath.mockClear()
		const { rerender } = render(<MarkdownBlock markdown={"- see `src/app.ts`\n- more"} />)
		await screen.findByTitle("Open src/app.ts in editor")

		// A list is one markdown block, so each streamed token re-renders it.
		// The inline code must not remount: a remount drops the confirmed link
		// until the file check resolves again, which shifts the line.
		rerender(<MarkdownBlock markdown={"- see `src/app.ts`\n- more text"} />)

		expect(screen.queryByTitle("Open src/app.ts in editor")).not.toBeNull()
		expect(ifFileExistsRelativePath).toHaveBeenCalledTimes(1)
	})
})
