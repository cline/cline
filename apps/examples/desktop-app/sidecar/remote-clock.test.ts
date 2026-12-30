import { describe, expect, it } from "vitest";
import {
	toLocalMessages,
	toLocalSessionRecord,
	toLocalTimestamp,
} from "./remote-clock";

const OFFSET = 54 * 60_000;
const sshBinding = { kind: "ssh", remote: { clockOffsetMs: OFFSET } };
const localBinding = { kind: "local" };
const zeroOffsetSshBinding = { kind: "ssh", remote: { clockOffsetMs: 0 } };

describe("toLocalTimestamp", () => {
	it("shifts finite numbers", () => {
		expect(toLocalTimestamp(1000, OFFSET)).toBe(1000 + OFFSET);
		expect(toLocalTimestamp(-1000, OFFSET)).toBe(-1000 + OFFSET);
	});

	it("shifts numeric strings and returns a numeric string", () => {
		expect(toLocalTimestamp("1000", OFFSET)).toBe(String(1000 + OFFSET));
		expect(toLocalTimestamp(" 1000 ", OFFSET)).toBe(String(1000 + OFFSET));
	});

	it("shifts parseable date strings to ISO strings", () => {
		expect(toLocalTimestamp("2026-08-06T12:00:00.000Z", OFFSET)).toBe(
			"2026-08-06T12:54:00.000Z",
		);
	});

	it("leaves invalid and empty values unchanged", () => {
		for (const value of [
			undefined,
			null,
			"",
			"not a date",
			Number.NaN,
			Number.POSITIVE_INFINITY,
		]) {
			expect(toLocalTimestamp(value, OFFSET)).toBe(value);
		}
	});

	it("returns the input unchanged for a zero offset", () => {
		expect(toLocalTimestamp("2026-08-06T12:00:00Z", 0)).toBe(
			"2026-08-06T12:00:00Z",
		);
	});
});

describe("toLocalSessionRecord", () => {
	it("shifts present timestamp fields without mutating the input", () => {
		const record = {
			sessionId: "s1",
			startedAt: "2026-08-06T12:00:00.000Z",
			endedAt: 1000,
			updatedAt: "1000",
			createdAt: "2026-08-06T12:00:00.000Z",
			lastActivityAt: 2000,
			prompt: "hello",
		};
		const original = structuredClone(record);
		const result = toLocalSessionRecord(record, sshBinding);
		expect(result).toEqual({
			sessionId: "s1",
			startedAt: "2026-08-06T12:54:00.000Z",
			endedAt: 1000 + OFFSET,
			updatedAt: String(1000 + OFFSET),
			createdAt: "2026-08-06T12:54:00.000Z",
			lastActivityAt: 2000 + OFFSET,
			prompt: "hello",
		});
		expect(result).not.toBe(record);
		expect(record).toEqual(original);
	});

	it("does not add timestamp keys that are absent", () => {
		const record = { sessionId: "s1", startedAt: 1000 };
		const result = toLocalSessionRecord(record, sshBinding);
		expect(result).toEqual({ sessionId: "s1", startedAt: 1000 + OFFSET });
		expect(Object.hasOwn(result, "endedAt")).toBe(false);
	});

	it("leaves records untouched for local and zero-offset bindings", () => {
		const record = {
			sessionId: "s1",
			startedAt: "2026-08-06T12:00:00.000Z",
		};
		expect(toLocalSessionRecord(record, localBinding)).toBe(record);
		expect(toLocalSessionRecord(record, zeroOffsetSshBinding)).toBe(record);
		expect(
			toLocalSessionRecord(record, { kind: "ssh", remote: undefined }),
		).toBe(record);
	});
});

describe("toLocalMessages", () => {
	it("shifts ts and createdAt while preserving other fields and non-objects", () => {
		const messages = [
			{ role: "user", content: "hi", ts: 1000, createdAt: 1000 },
			null,
			"raw",
			{ role: "assistant", content: "yo", ts: "2000", extra: { a: 1 } },
		];
		const original = structuredClone(messages);
		const result = toLocalMessages(messages, sshBinding);
		expect(result).toEqual([
			{
				role: "user",
				content: "hi",
				ts: 1000 + OFFSET,
				createdAt: 1000 + OFFSET,
			},
			null,
			"raw",
			{
				role: "assistant",
				content: "yo",
				ts: String(2000 + OFFSET),
				extra: { a: 1 },
			},
		]);
		expect(result).not.toBe(messages);
		expect(result[0]).not.toBe(messages[0]);
		expect(messages).toEqual(original);
	});

	it("returns the input as-is when no offset applies", () => {
		const messages = [{ role: "user", content: "hi", ts: 1000 }];
		expect(toLocalMessages(messages, localBinding)).toBe(messages);
		expect(toLocalMessages(messages, zeroOffsetSshBinding)).toBe(messages);
		expect(toLocalMessages(messages, { kind: "ssh" })).toBe(messages);
	});
});
