import type { GatewayProviderSettings } from "@cline/shared";

/**
 * `RequestInit` extended with Bun's runtime-timeout escape hatch. Node's
 * fetch ignores the property; Bun honors it (see `ensureFetch`).
 */
type FetchInitWithRuntimeTimeout = RequestInit & {
	timeout?: number | boolean;
};

type FetchWithOptionalPreconnect = typeof fetch & {
	preconnect?: (...args: unknown[]) => unknown;
};

/**
 * Marks fetches that already opt out of the runtime default timeout so
 * wrapping an already-wrapped fetch is a no-op (see `ensureFetch`).
 */
const runtimeTimeoutOptOut = Symbol("cline.llms.fetchRuntimeTimeoutOptOut");
type RuntimeTimeoutOptOutFetch = typeof fetch & {
	[runtimeTimeoutOptOut]?: true;
};

export function ensureFetch(fetchImpl?: typeof fetch): typeof fetch {
	const resolved = fetchImpl ?? globalThis.fetch;
	if (!resolved) {
		throw new Error(
			"No fetch implementation is available. Pass one in the gateway or provider config.",
		);
	}
	if ((resolved as RuntimeTimeoutOptOutFetch)[runtimeTimeoutOptOut]) {
		// Already an `ensureFetch` wrapper: stacking another identical
		// wrapper around it would add indirection without changing behavior.
		return resolved;
	}
	// Bun's HTTP client aborts any request that receives no bytes for its
	// default idle window (the `BUN_CONFIG_HTTP_IDLE_TIMEOUT` default, ~5
	// minutes) with a `TimeoutError` DOMException ("The operation timed out."),
	// closing the socket mid-request. A model that spends minutes prompt-
	// processing before its first byte — or a buffering backend that holds
	// SSE output — crosses that window routinely (cline/cline#16050: LM
	// Studio killed at ~5m36s while still generating). That default is not
	// reachable through cline's `--timeout`/`requestTimeoutMs` settings, so
	// every provider request opts out of it with Bun's documented
	// `timeout: false` request option; Node's fetch ignores the property.
	// An explicit caller-supplied runtime timeout wins over the opt-out —
	// spreading `init` after `timeout: false` would silently discard it —
	// and when the caller does not set one, the wrapper opts out.
	// Bounding a genuinely unresponsive server is the caller's job (see
	// `withResponseStartTimeout`), not a hidden runtime default's.
	const withRuntimeTimeoutDisabled = ((input, init) => {
		const callerTimeout = (init as FetchInitWithRuntimeTimeout | undefined)
			?.timeout;
		return resolved(input, {
			...(init ?? {}),
			timeout: callerTimeout === undefined ? false : callerTimeout,
		} as FetchInitWithRuntimeTimeout);
	}) as typeof fetch;
	const resolvedWithPreconnect = resolved as FetchWithOptionalPreconnect;
	(withRuntimeTimeoutDisabled as FetchWithOptionalPreconnect).preconnect =
		typeof resolvedWithPreconnect.preconnect === "function"
			? resolvedWithPreconnect.preconnect.bind(resolved)
			: () => undefined;
	(withRuntimeTimeoutDisabled as RuntimeTimeoutOptOutFetch)[
		runtimeTimeoutOptOut
	] = true;
	return withRuntimeTimeoutDisabled;
}

/**
 * Node and Bun truncate `setTimeout` delays that do not fit a 32-bit signed
 * integer down to 1 ms, so an overflow-large timeout would abort instantly
 * instead of never. Cap delays at the largest representable value.
 */
const MAX_TIMEOUT_MS = 2_147_483_647;

/**
 * Read the configured request timeout (the legacy `requestTimeoutMs`
 * setting); zero/invalid values mean "no timeout". Non-finite values and
 * delays the runtime cannot represent are also treated as invalid — an
 * overflow-large value is capped at {@link MAX_TIMEOUT_MS} rather than
 * truncated to 1 ms by `setTimeout`.
 */
export function readConfiguredTimeoutMs(config: {
	timeoutMs?: number;
}): number | undefined {
	const timeoutMs = config.timeoutMs;
	if (
		typeof timeoutMs === "number" &&
		Number.isFinite(timeoutMs) &&
		timeoutMs > 0
	) {
		return Math.min(Math.floor(timeoutMs), MAX_TIMEOUT_MS);
	}
	return undefined;
}

/**
 * Wrap a fetch so the *response* must start within `timeoutMs` when one is
 * configured; without a configured timeout the fetch is returned unchanged.
 * Once headers arrive the timer is cleared — streaming the body is never
 * interrupted. Mirrors the Ollama vendor (`withOllamaResponseTimeout`),
 * which races the chat call (stream start) against a timeout rather than
 * bounding the whole generation: a slow generation must never be killed,
 * only an accepted-but-silent request.
 */
export function withResponseStartTimeout(
	baseFetch: typeof fetch,
	timeoutMs: number | undefined,
): typeof fetch {
	// Normalize so direct calls with a zero/negative/NaN/Infinity timeout
	// return the fetch unchanged instead of arming a timer the runtime
	// truncates to 1 ms, and so overflow-large values stay capped (see
	// `readConfiguredTimeoutMs`).
	const responseStartTimeoutMs = readConfiguredTimeoutMs({ timeoutMs });
	if (responseStartTimeoutMs === undefined) {
		return baseFetch;
	}
	const wrapped = (async (input, init) => {
		const timeoutController = new AbortController();
		const timer = setTimeout(
			() =>
				timeoutController.abort(
					new DOMException(
						`Request timed out after ${responseStartTimeoutMs / 1000} seconds waiting for the response to start`,
						"TimeoutError",
					),
				),
			responseStartTimeoutMs,
		);
		// AbortSignal.any keeps upstream cancellation live for the entire
		// request (including body streaming after the timer is cleared) and
		// cleans up its own listeners — no manual listener management.
		const upstreamSignal = init?.signal;
		const signal = upstreamSignal
			? AbortSignal.any([upstreamSignal, timeoutController.signal])
			: timeoutController.signal;
		try {
			return await baseFetch(input, { ...init, signal });
		} finally {
			clearTimeout(timer);
		}
	}) as typeof fetch;
	const baseFetchWithPreconnect = baseFetch as FetchWithOptionalPreconnect;
	(wrapped as FetchWithOptionalPreconnect).preconnect =
		typeof baseFetchWithPreconnect.preconnect === "function"
			? baseFetchWithPreconnect.preconnect.bind(baseFetch)
			: () => undefined;
	return wrapped;
}

export async function resolveApiKey(
	settings: GatewayProviderSettings,
): Promise<string | undefined> {
	const explicitApiKey = settings.apiKey?.trim();
	if (explicitApiKey) {
		return explicitApiKey;
	}

	const resolvedApiKey = await settings.apiKeyResolver?.();
	const trimmedResolvedApiKey = resolvedApiKey?.trim();
	if (trimmedResolvedApiKey) {
		return trimmedResolvedApiKey;
	}

	for (const key of settings.apiKeyEnv ?? []) {
		const value = readEnv(key);
		if (value) {
			return value;
		}
	}

	return undefined;
}

export async function fetchJson(
	url: string,
	init: RequestInit,
	options: {
		fetch: typeof fetch;
		timeoutMs?: number;
		signal?: AbortSignal;
	},
): Promise<unknown> {
	const controller = new AbortController();
	const signal = mergeSignals(options.signal, controller.signal);
	const timeoutMs = options.timeoutMs ?? 30_000;
	const timeout =
		timeoutMs > 0
			? setTimeout(
					() => controller.abort(new Error("Request timed out")),
					timeoutMs,
				)
			: undefined;

	try {
		const response = await options.fetch(url, { ...init, signal });
		const text = await response.text();
		const payload = text ? (JSON.parse(text) as unknown) : undefined;

		if (!response.ok) {
			const message =
				typeof payload === "object" && payload && "error" in payload
					? JSON.stringify((payload as { error: unknown }).error)
					: text || `${response.status} ${response.statusText}`;
			throw new Error(`Gateway request failed: ${message}`);
		}

		return payload;
	} finally {
		if (timeout) {
			clearTimeout(timeout);
		}
	}
}

function mergeSignals(
	first: AbortSignal | undefined,
	second: AbortSignal,
): AbortSignal {
	if (!first) {
		return second;
	}

	if (first.aborted) {
		second.throwIfAborted?.();
		return first;
	}

	const controller = new AbortController();
	const abort = (event?: Event) => {
		const target = event?.target as AbortSignal | null;
		controller.abort(target?.reason);
	};

	first.addEventListener("abort", abort, { once: true });
	second.addEventListener("abort", abort, { once: true });
	return controller.signal;
}

export function compactObject<T extends Record<string, unknown>>(value: T): T {
	return Object.fromEntries(
		Object.entries(value).filter(([, entry]) => entry !== undefined),
	) as T;
}

function readEnv(key: string): string | undefined {
	const env = globalThis.process?.env;
	if (!env) {
		return undefined;
	}

	const value = env[key];
	if (typeof value !== "string") {
		return undefined;
	}

	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : undefined;
}
