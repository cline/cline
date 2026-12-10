import path from "node:path";
import { describe, expect, it } from "vitest";
import { describeLmsFailure, isNestedDir } from "./lmstudio";

describe("describeLmsFailure", () => {
	it("keeps the reason lms gives and drops the rest of its output", () => {
		expect(
			describeLmsFailure({
				stderr:
					"Starting local model service...\nError: No running LM Studio or Bionic app, and no valid installation was found.\nError: Failed to connect to a local app.\n",
			}),
		).toBe(
			"LM Studio couldn't start: No running LM Studio or Bionic app, and no valid installation was found. Open LM Studio yourself, then try again.",
		);
		expect(describeLmsFailure(new Error("spawn EACCES"))).toBe(
			"LM Studio couldn't start. Open LM Studio yourself, then try again.",
		);
	});
});

describe("isNestedDir", () => {
	const models = path.join(path.sep, "home", "me", ".lmstudio", "models");

	it("accepts folders exactly at the given depth", () => {
		expect(
			isNestedDir(
				models,
				path.join(models, "lmstudio-community", "Qwen3-8B-GGUF"),
				2,
			),
		).toBe(true);
	});

	it("rejects the models folder itself, shallower, deeper, and escaping paths", () => {
		expect(isNestedDir(models, models, 2)).toBe(false);
		expect(isNestedDir(models, path.join(models, "qwen"), 2)).toBe(false);
		expect(isNestedDir(models, path.join(models, "a", "b", "c"), 2)).toBe(
			false,
		);
		expect(isNestedDir(models, path.join(models, "..", "..", "x"), 2)).toBe(
			false,
		);
		expect(isNestedDir(models, path.join(models, "qwen", ".."), 2)).toBe(false);
	});
});
