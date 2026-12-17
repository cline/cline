import { describe, expect, it } from "vitest";
import { buildSafeLocalGitArgs } from "./safe-git";

describe("buildSafeLocalGitArgs", () => {
	it("disables fsmonitor, hooks, recursive submodules, and pager on POSIX", () => {
		expect(buildSafeLocalGitArgs("linux")).toEqual([
			"--no-pager",
			"-c",
			"core.fsmonitor=",
			"-c",
			"core.hooksPath=/dev/null",
			"-c",
			"submodule.recurse=false",
		]);
		expect(buildSafeLocalGitArgs("darwin")).toEqual(
			buildSafeLocalGitArgs("linux"),
		);
	});

	it("uses NUL for core.hooksPath on Windows", () => {
		expect(buildSafeLocalGitArgs("win32")).toEqual([
			"--no-pager",
			"-c",
			"core.fsmonitor=",
			"-c",
			"core.hooksPath=NUL",
			"-c",
			"submodule.recurse=false",
		]);
	});
});
