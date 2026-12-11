import { describe, expect, it, vi } from "vitest";
import {
	ensureFetch,
	readConfiguredTimeoutMs,
	withResponseStartTimeout,
} from "./http";

describe("ensureFetch", () => {
	it("throws when no fetch implementation is available", () => {
		const originalFetch = globalThis.fetch;
		try {
			// @ts-expect-error -- simulating an environment without fetch
			globalThis.fetch = undefined;
			expect(() => ensureFetch()).toThrow(
				"No fetch implementation is available",
			);
		} finally {
			globalThis.fetch = originalFetch;
		}
	});

	it("opts requests out of the runtime default fetch timeout", async () => {
		// Bun's HTTP client aborts byte-silent requests after ~5 minutes with
		// `TimeoutError: "The operation timed out."` unless the request opts
		// out (cline/cline#16050). Every provider fetch must carry that opt-out.
		const inits: RequestInit[] = [];
		const fetchStub = (async (_input, init) => {
			inits.push(init ?? {});
			return new Response("ok");
		}) as typeof fetch;
		const response = await ensureFetch(fetchStub)("http://localhost/test", {
			method: "POST",
			body: "{}",
			headers: { "content-type": "application/json" },
		});
		await response.text();
		expect(inits).toHaveLength(1);
		expect(inits[0].timeout).toBe(false);
		expect(inits[0].method).toBe("POST");
		expect(inits[0].body).toBe("{}");
	});

	it("resolves the global fetch when none is configured", async () => {
		const globalCalls: RequestInit[] = [];
		const originalFetch = globalThis.fetch;
		try {
			globalThis.fetch = (async (_input, init) => {
				globalCalls.push(init ?? {});
				return new Response("global");
			}) as typeof fetch;
			const response = await ensureFetch()("http://localhost/test");
			expect(await response.text()).toBe("global");
			expect(globalCalls).toHaveLength(1);
			expect(globalCalls[0].timeout).toBe(false);
		} finally {
			globalThis.fetch = originalFetch;
		}
	});

	it("preserves an explicit caller runtime timeout", async () => {
		// The Bun-only `timeout` request option is a documented escape hatch a
		// caller may set itself (a number pins the idle window, `false` is the
		// same opt-out this wrapper defaults to); the wrapper must not clobber
		// an explicit value with its own.
		const inits: (RequestInit & { timeout?: number | boolean })[] = [];
		const fetchStub = (async (_input, init) => {
			inits.push(
				(init ?? {}) as RequestInit & {
					timeout?: number | boolean;
				},
			);
			return new Response("ok");
		}) as typeof fetch;
		const wrappedFetch = ensureFetch(fetchStub);
		await wrappedFetch("http://localhost/test", { timeout: 12345 });
		await wrappedFetch("http://localhost/test", { timeout: false });
		expect(inits[0].timeout).toBe(12345);
		expect(inits[1].timeout).toBe(false);
	});

	it("is idempotent: wrapping an already-wrapped fetch returns the same wrapper", () => {
		const fetchStub = (async () => new Response("ok")) as typeof fetch;
		const wrapped = ensureFetch(fetchStub);
		expect(ensureFetch(wrapped)).toBe(wrapped);
	});

	it("preserves preconnect on the wrapped fetch", () => {
		// Bun's `fetch.preconnect` warms connections; wrapper chains must keep
		// it reachable (see the vendor fetch wrappers).
		const preconnect = vi.fn();
		const baseFetch = Object.assign(
			(async () => new Response("ok")) as typeof fetch,
			{ preconnect },
		);
		const wrapped = ensureFetch(baseFetch);
		const wrappedPreconnect = (
			wrapped as typeof fetch & {
				preconnect?: (...args: unknown[]) => unknown;
			}
		).preconnect;
		expect(typeof wrappedPreconnect).toBe("function");
		wrappedPreconnect?.("https://localhost/test");
		expect(preconnect).toHaveBeenCalledWith("https://localhost/test");
	});
});

describe("readConfiguredTimeoutMs", () => {
	it("floors a positive timeout", () => {
		expect(readConfiguredTimeoutMs({ timeoutMs: 1500.7 })).toBe(1500);
	});

	it.each([
		["missing timeout", undefined],
		["zero timeout", 0],
		["negative timeout", -1000],
		["NaN timeout", Number.NaN],
		["non-finite timeout", Number.POSITIVE_INFINITY],
	])("treats a %s as no timeout", (_label, timeoutMs) => {
		expect(readConfiguredTimeoutMs({ timeoutMs })).toBeUndefined();
	});

	it("caps an overflow-large timeout at the largest setTimeout delay", () => {
		// Node and Bun truncate `setTimeout` delays that do not fit a 32-bit
		// signed integer down to 1 ms; without the cap a huge configured
		// timeout would mean an instant abort instead of "never".
		expect(readConfiguredTimeoutMs({ timeoutMs: 2_147_483_647 })).toBe(
			2_147_483_647,
		);
		expect(readConfiguredTimeoutMs({ timeoutMs: 2 ** 31 })).toBe(2_147_483_647);
		expect(
			readConfiguredTimeoutMs({ timeoutMs: Number.MAX_SAFE_INTEGER }),
		).toBe(2_147_483_647);
	});
});

describe("withResponseStartTimeout", () => {
	it("returns the fetch unchanged when no timeout is configured", () => {
		const fetchStub = (async () => new Response("ok")) as typeof fetch;
		expect(withResponseStartTimeout(fetchStub, undefined)).toBe(fetchStub);
	});

	it.each([
		["a zero", 0],
		["a negative", -5],
		["a NaN", Number.NaN],
		["an infinite", Number.POSITIVE_INFINITY],
	])("returns the fetch unchanged when called directly with %s timeout", (_label, timeoutMs) => {
		// Normalization must not depend on the caller going through
		// `readConfiguredTimeoutMs` first: `setTimeout` with such a delay
		// fires immediately (Node/Bun truncate invalid and overflow-large
		// delays to 1 ms), aborting every request instantly.
		const fetchStub = (async () => new Response("ok")) as typeof fetch;
		expect(withResponseStartTimeout(fetchStub, timeoutMs)).toBe(fetchStub);
	});

	it("arms a capped delay for an overflow-large timeout", async () => {
		// Observe the delay the wrapper actually passes to `setTimeout`: an
		// overflow-large value must reach it capped at the 32-bit limit (see
		// `readConfiguredTimeoutMs`), never raw.
		const originalSetTimeout = globalThis.setTimeout;
		const delays: number[] = [];
		globalThis.setTimeout = ((_fn: () => void, delay?: number) => {
			delays.push(delay ?? 0);
			// Never fire the captured callback; the stub below answers at once.
			return originalSetTimeout(() => {}, 0);
		}) as typeof setTimeout;
		try {
			const fetchStub = (async () => new Response("ok")) as typeof fetch;
			const timedFetch = withResponseStartTimeout(
				fetchStub,
				Number.MAX_SAFE_INTEGER,
			);
			const response = await timedFetch("http://localhost/test");
			await response.text();
			expect(delays).toEqual([2_147_483_647]);
		} finally {
			globalThis.setTimeout = originalSetTimeout;
		}
	});

	it("preserves preconnect on the wrapped fetch", () => {
		const preconnect = vi.fn();
		const baseFetch = Object.assign(
			(async () => new Response("ok")) as typeof fetch,
			{ preconnect },
		);
		const wrapped = withResponseStartTimeout(baseFetch, 1_000);
		const wrappedPreconnect = (
			wrapped as typeof fetch & {
				preconnect?: (...args: unknown[]) => unknown;
			}
		).preconnect;
		expect(typeof wrappedPreconnect).toBe("function");
		wrappedPreconnect?.("https://localhost/test");
		expect(preconnect).toHaveBeenCalledWith("https://localhost/test");
	});

	it("aborts a request that never starts responding with a TimeoutError", async () => {
		const abortReasons: unknown[] = [];
		const hangingFetch = (async (_input, init) => {
			await new Promise<never>((_resolve, reject) => {
				const signal = init?.signal;
				if (signal) {
					signal.addEventListener("abort", () => reject(signal.reason), {
						once: true,
					});
				}
			});
		}) as typeof fetch;
		const timedFetch = withResponseStartTimeout(hangingFetch, 20);
		await expect(
			timedFetch("http://localhost/test", { method: "POST" }),
		).rejects.toSatisfy((error: Error) => {
			abortReasons.push(error);
			return (
				error.name === "TimeoutError" && error.message.includes("timed out")
			);
		});
		expect(abortReasons).toHaveLength(1);
	});

	it("never interrupts the response once headers have arrived", async () => {
		// The timeout bounds only the response start: a body that streams
		// slowly (or pauses) after headers must complete regardless.
		const stalledFetch = (async (_input, init) => {
			const signal = init?.signal;
			return new Response(
				new ReadableStream({
					start(controller) {
						const encoder = new TextEncoder();
						controller.enqueue(encoder.encode("data: 1\n\n"));
						// Stall far beyond the configured timeout, watching for an
						// abort; if the wrapper cleared its timer on headers, none
						// arrives and the stream finishes cleanly.
						setTimeout(() => {
							controller.enqueue(encoder.encode("data: 2\n\n"));
							controller.close();
						}, 80);
						signal?.addEventListener(
							"abort",
							() => controller.error(signal.reason),
							{ once: true },
						);
					},
				}),
				{ status: 200 },
			);
		}) as typeof fetch;
		const timedFetch = withResponseStartTimeout(stalledFetch, 20);
		const response = await timedFetch("http://localhost/test");
		const text = await response.text();
		expect(text).toBe("data: 1\n\ndata: 2\n\n");
	});

	it("keeps upstream cancellation live while the timer is armed", async () => {
		// Caller cancellation (AbortSignal.any branch) must abort the request
		// even though the response-start timer is also armed.
		const upstream = new AbortController();
		const hangingFetch = (async (_input, init) => {
			await new Promise<never>((_resolve, reject) => {
				const signal = init?.signal;
				if (signal) {
					signal.addEventListener("abort", () => reject(signal.reason), {
						once: true,
					});
				}
			});
		}) as typeof fetch;
		const timedFetch = withResponseStartTimeout(hangingFetch, 60_000);
		const pending = timedFetch("http://localhost/test", {
			signal: upstream.signal,
		});
		upstream.abort(new DOMException("user cancelled", "AbortError"));
		await expect(pending).rejects.toSatisfy(
			(error: Error) => error.name === "AbortError",
		);
	});

	it("keeps upstream cancellation live while the body streams", async () => {
		// Headers have arrived and the response-start timer is cleared, but
		// the merged signal must still carry upstream cancellation into the
		// body stream — a caller giving up mid-stream aborts the request.
		const upstream = new AbortController();
		const streamingFetch = (async (_input, init) => {
			const signal = init?.signal;
			return new Response(
				new ReadableStream({
					start(controller) {
						const encoder = new TextEncoder();
						controller.enqueue(encoder.encode("data: 1\n\n"));
						signal?.addEventListener(
							"abort",
							() => controller.error(signal.reason),
							{ once: true },
						);
					},
				}),
				{ status: 200 },
			);
		}) as typeof fetch;
		const timedFetch = withResponseStartTimeout(streamingFetch, 60_000);
		const response = await timedFetch("http://localhost/test", {
			signal: upstream.signal,
		});
		if (!response.body) {
			throw new Error("the stub response has no body");
		}
		const reader = response.body.getReader();
		const first = await reader.read();
		expect(first.done).toBe(false);
		expect(new TextDecoder().decode(first.value ?? new Uint8Array())).toBe(
			"data: 1\n\n",
		);
		upstream.abort(new Error("caller cancelled mid-stream"));
		await expect(reader.read()).rejects.toThrow("caller cancelled mid-stream");
	});

	it("does not leave timers pending after the response starts", async () => {
		vi.useFakeTimers();
		try {
			const timerCount = () => vi.getTimerCount();
			const immediateFetch = (async () => new Response("ok")) as typeof fetch;
			const timedFetch = withResponseStartTimeout(immediateFetch, 60_000);
			const response = await timedFetch("http://localhost/test");
			await response.text();
			// The response-start timer must be cleared once headers arrive, not
			// left pending for the whole life of the response.
			expect(timerCount()).toBe(0);
		} finally {
			vi.useRealTimers();
		}
	});
});
