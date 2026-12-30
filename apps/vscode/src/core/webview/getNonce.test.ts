import { describe, it } from "mocha"
import assert from "node:assert/strict"
import { getNonce } from "./getNonce"

describe("getNonce", () => {
	it("returns a 32-character alphanumeric nonce without Math.random", () => {
		const originalRandom = Math.random
		let calls = 0
		Math.random = () => {
			calls++
			return originalRandom()
		}
		try {
			const nonce = getNonce()
			assert.match(nonce, /^[A-Za-z0-9]{32}$/)
			assert.equal(calls, 0)
		} finally {
			Math.random = originalRandom
		}
	})

	it("returns unique values across calls", () => {
		const samples = new Set(Array.from({ length: 100 }, () => getNonce()))
		assert.equal(samples.size, 100)
	})
})
