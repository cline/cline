import { afterEach, describe, expect, it } from "vitest";
import { disposeAll, registerDisposable } from "./dispose";

afterEach(async () => {
	await disposeAll(50);
});

describe("disposeAll", () => {
	it("runs sync and async disposables and suppresses sync throws and async rejections", async () => {
		const ran: string[] = [];
		registerDisposable(() => {
			ran.push("sync");
		});
		registerDisposable(async () => {
			await Promise.resolve();
			ran.push("async");
		});
		registerDisposable(() => {
			ran.push("sync-throw");
			throw new Error("sync boom");
		});
		registerDisposable(async () => {
			ran.push("async-reject");
			throw new Error("async boom");
		});
		registerDisposable({
			dispose: () => {
				ran.push("object");
			},
		});

		await disposeAll(500);
		expect(ran).toEqual(["sync", "sync-throw", "async-reject", "object", "async"]);
	});

	it("resolves after timeoutMs when a disposable never settles", async () => {
		registerDisposable(() => new Promise<void>(() => {}));

		const start = Date.now();
		await disposeAll(60);
		const elapsed = Date.now() - start;

		expect(elapsed).toBeGreaterThanOrEqual(45);
		expect(elapsed).toBeLessThan(1000);
	});

	it("is a no-op when called with an empty registry", async () => {
		const start = Date.now();
		await disposeAll(500);
		expect(Date.now() - start).toBeLessThan(50);
	});
});
