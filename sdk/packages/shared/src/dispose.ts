export type Disposable =
	| (() => void | Promise<void>)
	| { dispose: () => void | Promise<void> };

export const DEFAULT_DISPOSE_TIMEOUT_MS = 5_000;

const registry: Disposable[] = [];

/**
 * Register a disposable to be cleaned up when `disposeAll()` is called.
 * Accepts either a function or an object with a `dispose` method.
 */
export function registerDisposable(disposable: Disposable): void {
	registry.push(disposable);
}

/**
 * Dispose all registered disposables in registration order.
 * Errors (sync or async) from individual disposables are suppressed so all run.
 * Bounded by `timeoutMs` so a hung disposable cannot block process exit forever.
 */
export async function disposeAll(
	timeoutMs: number = DEFAULT_DISPOSE_TIMEOUT_MS,
): Promise<void> {
	const items = registry.splice(0);
	if (items.length === 0) {
		return;
	}
	const allSettled = Promise.all(
		items.map((d) => {
			try {
				const result = typeof d === "function" ? d() : d.dispose();
				return Promise.resolve(result).catch(() => {});
			} catch {
				return Promise.resolve();
			}
		}),
	);
	if (timeoutMs <= 0 || !Number.isFinite(timeoutMs)) {
		await allSettled;
		return;
	}
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		await Promise.race([
			allSettled,
			new Promise<void>((resolve) => {
				timer = setTimeout(resolve, timeoutMs);
			}),
		]);
	} finally {
		if (timer !== undefined) {
			clearTimeout(timer);
		}
	}
}
