import { describe, expect, it } from "vitest";
import { getNextCronTime, parseCron } from "./scheduler";

describe("hub scheduler cron helpers", () => {
	it("computes the next matching cron timestamp", () => {
		const after = new Date(2026, 3, 21, 10, 3, 12).getTime();
		const next = getNextCronTime("*/15 * * * *", after);
		expect(next).toBe(new Date(2026, 3, 21, 10, 15, 0).getTime());
	});

	it("computes the next matching cron timestamp in an explicit timezone", () => {
		const after = Date.parse("2026-04-21T15:30:00.000Z");
		const next = getNextCronTime("0 9 * * *", after, "America/New_York");
		expect(next).toBe(Date.parse("2026-04-22T13:00:00.000Z"));
	});

	it.each([
		"0 9 * * 1,",
		"0 9, * * *",
		"0,,30 9 * * *",
		"-30 9 * * *",
	])("rejects the empty value in %s", (pattern) => {
		expect(() => parseCron(pattern)).toThrow(/Invalid (cron value|step) ""/);
	});

	it.each([
		"1.0 9 * * *",
		"0x1e 9 * * *",
		"1e1 9 * * *",
		"+5 9 * * *",
		"*/0x2 * * * *",
	])("rejects the non-integer value in %s", (pattern) => {
		expect(() => parseCron(pattern)).toThrow(/Invalid (cron value|step)/);
	});

	it("does not run a weekday schedule on Sunday because of a trailing comma", () => {
		// Thursday 2026-12-03 10:00 local; the next Monday is 2026-12-07.
		const after = new Date(2026, 11, 3, 10, 0, 0).getTime();
		expect(() => getNextCronTime("0 9 * * 1,", after)).toThrow();
		expect(getNextCronTime("0 9 * * 1", after)).toBe(
			new Date(2026, 11, 7, 9, 0, 0).getTime(),
		);
	});
});
