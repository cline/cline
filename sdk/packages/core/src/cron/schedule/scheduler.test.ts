import { describe, expect, it } from "vitest";
import { getNextCronTime, parseCron } from "./scheduler";

describe("hub scheduler cron helpers", () => {
	it("computes the next matching cron timestamp", () => {
		const after = new Date(2026, 3, 21, 10, 3, 12).getTime();
		const next = getNextCronTime("*/15 * * * *", after);
		expect(next).toBe(new Date(2026, 3, 21, 10, 15, 0).getTime());
	});

	it("rejects empty and non-decimal cron values instead of coercing them", () => {
		// Number("") === 0, so ",9" used to add a midnight run and "-5"
		// used to expand to hours 0-5.
		for (const pattern of [
			"0 ,9 * * *",
			"0 -5 * * *",
			"0 0x9 * * *",
			"0 9.0 * * *",
			"0 +9 * * *",
			"*/0x2 * * * *",
		]) {
			expect(() => parseCron(pattern), pattern).toThrow(
				/Invalid cron value|Invalid step/,
			);
		}
		expect(parseCron("0 9 * * MON-FRI").daysOfWeek).toEqual([1, 2, 3, 4, 5]);
		expect(parseCron("*/15 * * * *").minutes).toEqual([0, 15, 30, 45]);
	});

	it("computes the next matching cron timestamp in an explicit timezone", () => {
		const after = Date.parse("2026-04-21T15:30:00.000Z");
		const next = getNextCronTime("0 9 * * *", after, "America/New_York");
		expect(next).toBe(Date.parse("2026-04-22T13:00:00.000Z"));
	});
});
