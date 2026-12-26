import { spawnSync } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { AgentToolContext } from "@cline/shared";
import { describe, expect, it } from "vitest";
import { MAX_SEARCH_OUTPUT_CHARS } from "./output-limits";
import { createSearchExecutor } from "./search";

const ctx: AgentToolContext = {
	agentId: "agent-1",
	conversationId: "conv-1",
	iteration: 1,
};

describe("createSearchExecutor", () => {
	it.skipIf(spawnSync("rg", ["--version"], { windowsHide: true }).status !== 0)(
		"preserves UTF-8 across ripgrep stdout chunks",
		async () => {
			const dir = await fs.mkdtemp(path.join(os.tmpdir(), "agents-search-"));
			try {
				// Exceed 128 KiB on the wire while staying below the character cap.
				const line = "文".repeat(1400);
				const rows = Array.from({ length: 32 }, (_, i) => `${i} ${line}`);
				await fs.writeFile(
					path.join(dir, "text.fixture"),
					["needle", ...rows].join("\n"),
				);

				const search = createSearchExecutor({ contextLines: rows.length });
				const result = await search("needle", dir, ctx);

				expect(result.match(/文/g)?.length).toBe(rows.length * line.length);
			} finally {
				await fs.rm(dir, { recursive: true, force: true });
			}
		},
	);

	it("finds PHP source and template files in the fallback scan", async () => {
		const dir = await fs.mkdtemp(path.join(os.tmpdir(), "agents-search-"));
		const files = [
			"User.php",
			"Model.phtml",
			"include.inc",
			"view.twig",
			"index.blade.php",
			"Uppercase.PHP",
			"README.md",
		];

		try {
			await Promise.all(
				files.map((file) =>
					fs.writeFile(path.join(dir, file), "getFullNameAttribute", "utf-8"),
				),
			);
			// Lookahead is unsupported by ripgrep, forcing the fallback scan.
			const result = await createSearchExecutor()(
				"(?=getFullNameAttribute)getFullNameAttribute",
				dir,
				ctx,
			);
			expect(result).toContain(`Found ${files.length} results for pattern`);
			for (const file of files) {
				expect(result).toContain(`${file}:1:1`);
			}
		} finally {
			await fs.rm(dir, { recursive: true, force: true });
		}
	});

	it("excludes the Composer vendor directory from the fallback scan", async () => {
		const dir = await fs.mkdtemp(path.join(os.tmpdir(), "agents-search-"));
		try {
			await fs.writeFile(
				path.join(dir, "User.php"),
				"getFullNameAttribute",
				"utf-8",
			);
			await fs.mkdir(path.join(dir, "vendor"));
			await fs.writeFile(
				path.join(dir, "vendor", "Package.php"),
				"getFullNameAttribute",
				"utf-8",
			);
			const result = await createSearchExecutor()(
				"(?=getFullNameAttribute)getFullNameAttribute",
				dir,
				ctx,
			);
			expect(result).toContain("Found 1 result for pattern");
			expect(result).toContain("User.php:1:1");
			expect(result).not.toContain("Package.php");
		} finally {
			await fs.rm(dir, { recursive: true, force: true });
		}
	});

	it("middle-truncates oversized search output with recovery guidance", async () => {
		const dir = await fs.mkdtemp(path.join(os.tmpdir(), "agents-search-"));
		const filePath = path.join(dir, "large.ts");
		// Many matching lines so the joined output exceeds the cap even though
		// each line stays under the per-line truncation limit.
		const rows = Array.from(
			{ length: 200 },
			(_, i) => `needle ${"x".repeat(900)} row-${i}`,
		);
		await fs.writeFile(filePath, rows.join("\n"), "utf-8");

		try {
			const search = createSearchExecutor({ contextLines: 0 });
			// Lookahead is unsupported by ripgrep, forcing the fallback scan.
			const result = await search("(?=needle)", dir, ctx);

			expect(result.length).toBeGreaterThan(MAX_SEARCH_OUTPUT_CHARS);
			expect(result.length).toBeLessThanOrEqual(50_000);
			expect(result).toContain("Found 100 results for pattern");
			expect(result).toContain("search output truncated");
			expect(result).toContain("Narrow the pattern or scope");
		} finally {
			await fs.rm(dir, { recursive: true, force: true });
		}
	});

	it("returns bounded output when a match lands in a giant single-line file", async () => {
		const dir = await fs.mkdtemp(path.join(os.tmpdir(), "agents-search-"));
		// Simulates a serialized trace dump. Buffering ripgrep's --json events
		// for such files unbounded previously crashed the host process once
		// accumulated stdout passed the engine's max string length.
		await fs.writeFile(
			path.join(dir, "trace.json"),
			`{"trace": "${"x".repeat(20 * 1024 * 1024)}"}`,
			"utf-8",
		);
		await fs.writeFile(
			path.join(dir, "small.ts"),
			"const trace = 1;\n",
			"utf-8",
		);

		try {
			const search = createSearchExecutor();
			const result = await search("trace", dir, ctx);

			expect(result.length).toBeLessThanOrEqual(50_000);
			expect(result).toContain("small.ts");
		} finally {
			await fs.rm(dir, { recursive: true, force: true });
		}
	});
});
