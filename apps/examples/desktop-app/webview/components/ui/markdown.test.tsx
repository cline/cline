import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";
import { createDesktopMarkdownPlugins, MemoizedMarkdown } from "./markdown";

const chipTexts = (html: string) =>
	[...html.matchAll(/<span class="[^"]*inset-ring[^"]*">([^<]*)<\/span>/g)].map(
		(match) => match[1],
	);

describe("MemoizedMarkdown", () => {
	test("renders structured GFM content and blocks remote images", () => {
		const html = renderToStaticMarkup(
			<MemoizedMarkdown
				content={`# Review

| Surface | Status |
| --- | --- |
| Code | Ready |

\`\`\`typescript
const ready = true;
\`\`\`

![remote image](https://example.com/tracker.png)`}
			/>,
		);

		expect(html).toContain('data-streamdown="heading-1"');
		expect(html).toContain('data-streamdown="table-wrapper"');
		expect(html).toContain('data-streamdown="code-block"');
		expect(html).toContain('data-streamdown="blocked-image"');
		expect(html).toContain("External image blocked for privacy");
		expect(html).not.toContain("<img");
	});

	test("preserves static mixed Persian prose and code direction", () => {
		const html = renderToStaticMarkup(
			<MemoizedMarkdown
				content={[
					"React یک کتابخانهٔ جاوااسکریپت محبوب است و `text-align: center` برای فارسی مناسب نیست.",
					"",
					"This paragraph stays in ordinary English and LTR.",
					"",
					"```ts",
					'const greeting = "سلام";',
					"```",
				].join("\n")}
			/>,
		);

		expect(html).toMatch(/<p[^>]*dir="rtl"/);
		expect(html).toMatch(/<p[^>]*dir="ltr"/);
		expect(html).toContain('data-streamdown="inline-code"');
		expect(html).toContain("text-align: center");
		expect(html).toContain('data-streamdown="code-block"');
		expect(html).toContain('dir="ltr"');
		expect(html).toContain("const greeting = &quot;سلام&quot;;");
	});

	test("resolves nested list and table direction while streaming", () => {
		const html = renderToStaticMarkup(
			<MemoizedMarkdown
				content={[
					"- React برای نمایش متن فارسی در این مورد نیاز به جهت درست دارد و این یک جملهٔ طولانی فارسی است.",
					"- This English list item must remain left to right.",
					"- اجرای دستور `npm run build` برای ساخت برنامه و بررسی نتیجهٔ درست ضروری است.",
					"",
					"| عنوان فارسی | English title |",
					"| --- | --- |",
					"| توضیح کوتاه فارسی | English cell |",
					"",
				].join("\n")}
				streaming
			/>,
		);

		const listItems = html.match(/<li\b[^>]*>/g) ?? [];
		expect(listItems).toHaveLength(3);
		expect(listItems[0]).toContain('dir="rtl"');
		expect(listItems[1]).toContain('dir="ltr"');
		expect(listItems[2]).toContain('dir="rtl"');
		expect(
			[...html.matchAll(/<t[hd]\b[^>]*dir="(rtl|ltr)"/g)].map(
				(match) => match[1],
			),
		).toEqual(["rtl", "ltr", "rtl", "ltr"]);
	});

	test("renders app-local images", () => {
		const html = renderToStaticMarkup(
			<MemoizedMarkdown
				content={`![local](/images/local.png)

![second local](/images/second-local.png)`}
			/>,
		);

		expect(html.match(/<img/g)).toHaveLength(2);
		expect(html).toContain('src="/images/local.png"');
		expect(html).toContain('src="/images/second-local.png"');
		expect(html).not.toContain('data-streamdown="blocked-image"');
	});

	test("recognizes Mermaid fences as the owned diagram block instead of plain code", () => {
		const html = renderToStaticMarkup(
			<MemoizedMarkdown
				content={"```mermaid\nflowchart LR\n  A[Text] --> B[SVG]\n```"}
			/>,
		);

		// Diagrams render in the browser, so SSR emits the owned block's shell:
		// a filename header (derived here from the diagram) and a skeleton, never
		// Streamdown's literal "mermaid" label or a plain code-block.
		expect(html).toContain('data-streamdown="mermaid-block"');
		expect(html).toContain("flowchart-text-svg.mmd");
		expect(html).toContain("cline-mermaid__skeleton");
		expect(html).not.toContain('data-streamdown="code-block"');
		expect(html).not.toContain("flowchart LR");
	});

	test("renders chip tokens in prose but not in code or mid-sentence commands", () => {
		const html = renderToStaticMarkup(
			<MemoizedMarkdown
				chipTokens={new Set(["/compact", "@src/app.ts"])}
				content={
					"/compact focus on @src/app.ts, then `@src/app.ts` and /compact"
				}
			/>,
		);

		expect(chipTexts(html)).toEqual(["/compact", "@src/app.ts"]);
		expect(html).toContain("<code");
		expect(html).toContain("and /compact");
	});

	test("chips each message with its own tokens", () => {
		const render = (tokens: string[], content: string) =>
			chipTexts(
				renderToStaticMarkup(
					<MemoizedMarkdown chipTokens={new Set(tokens)} content={content} />,
				),
			);

		expect(render(["/team"], "/team plan it")).toEqual(["/team"]);
		expect(render(["@src/app.ts"], "look at @src/app.ts")).toEqual([
			"@src/app.ts",
		]);
	});

	test("names the diagram from the fence title", () => {
		const html = renderToStaticMarkup(
			<MemoizedMarkdown
				content={
					'```mermaid title="app-infrastructure-architecture"\nflowchart LR\n  A --> B\n```'
				}
			/>,
		);

		expect(html).toContain("app-infrastructure-architecture.mmd");
	});

	test("owns the Mermaid block through a lazy custom renderer", () => {
		const loader = vi.fn(async () => ({
			default: { initialize: vi.fn(), render: vi.fn() },
		}));
		const plugins = createDesktopMarkdownPlugins(loader);

		// Streamdown checks `renderers` before its built-in Mermaid block, so the
		// diagram plugin must not be registered (it would only be dead config).
		expect(plugins).not.toHaveProperty("mermaid");
		expect(plugins.renderers).toHaveLength(1);
		expect(plugins.renderers[0]?.language).toBe("mermaid");
		expect(loader).not.toHaveBeenCalled();
	});

	test("repairs an unfinished code fence while streaming", () => {
		const html = renderToStaticMarkup(
			<MemoizedMarkdown
				content={"```typescript\nconst stillStreaming = true;"}
				streaming
			/>,
		);

		expect(html).toContain('data-streamdown="code-block"');
		expect(html).toContain("stillStreaming");
	});

	test("renders honest external links with their real destination", () => {
		const html = renderToStaticMarkup(
			<MemoizedMarkdown content="[Review](https://example.com/review)" />,
		);

		expect(html).toContain('data-streamdown="link"');
		expect(html).toContain("Review");
		expect(html).toContain('href="https://example.com/review"');
		expect(html).not.toContain('aria-haspopup="dialog"');
	});

	test("keeps external links whose URL text matches the destination direct", () => {
		const html = renderToStaticMarkup(
			<MemoizedMarkdown content="[example.com/review](https://www.example.com/review)" />,
		);

		expect(html).toContain('href="https://www.example.com/review"');
		expect(html).not.toContain('aria-haspopup="dialog"');
	});

	test("routes deceptive URL-text links through confirmation controls", () => {
		const html = renderToStaticMarkup(
			<MemoizedMarkdown content="[github.com/cline](https://evil.example/payload)" />,
		);

		expect(html).toContain('data-streamdown="link"');
		expect(html).toContain('href="#confirm-external-link"');
		expect(html).toContain('aria-haspopup="dialog"');
		expect(html).not.toContain('href="https://evil.example/payload"');
	});

	test("treats fully qualified trailing-dot hostnames like their plain form", () => {
		const deceptiveHtml = renderToStaticMarkup(
			<MemoizedMarkdown content="[github.com.](https://evil.example/payload)" />,
		);
		expect(deceptiveHtml).toContain('href="#confirm-external-link"');
		expect(deceptiveHtml).not.toContain('href="https://evil.example/payload"');

		const honestHtml = renderToStaticMarkup(
			<MemoizedMarkdown content="[github.com.](https://github.com/cline)" />,
		);
		expect(honestHtml).toContain('href="https://github.com/cline"');
		expect(honestHtml).not.toContain('aria-haspopup="dialog"');
	});

	test("treats protocol-relative labels like their https form", () => {
		const deceptiveHtml = renderToStaticMarkup(
			<MemoizedMarkdown content="[//github.com](https://evil.example/payload)" />,
		);
		expect(deceptiveHtml).toContain('href="#confirm-external-link"');
		expect(deceptiveHtml).not.toContain('href="https://evil.example/payload"');

		const honestHtml = renderToStaticMarkup(
			<MemoizedMarkdown content="[//github.com](https://github.com/cline)" />,
		);
		expect(honestHtml).toContain('href="https://github.com/cline"');
		expect(honestHtml).not.toContain('aria-haspopup="dialog"');
	});

	test("sees through inline formatting inside deceptive URL text", () => {
		const html = renderToStaticMarkup(
			<MemoizedMarkdown content="[**github.com**/cline](https://evil.example/payload)" />,
		);

		expect(html).toContain('href="#confirm-external-link"');
		expect(html).not.toContain('href="https://evil.example/payload"');
	});

	test("treats scheme and port mismatches as deceptive", () => {
		const schemeHtml = renderToStaticMarkup(
			<MemoizedMarkdown content="[https://example.com](http://example.com/login)" />,
		);
		expect(schemeHtml).toContain('href="#confirm-external-link"');
		expect(schemeHtml).not.toContain('href="http://example.com/login"');

		const portHtml = renderToStaticMarkup(
			<MemoizedMarkdown content="[example.com](https://example.com:8080/admin)" />,
		);
		expect(portHtml).toContain('href="#confirm-external-link"');
		expect(portHtml).not.toContain('href="https://example.com:8080/admin"');
	});

	test("leaves app-local and fragment links navigable", () => {
		const html = renderToStaticMarkup(
			<MemoizedMarkdown content="[Details](#details) [Home](/)" />,
		);

		expect(html).toContain('href="#details"');
		expect(html).toContain('href="/"');
		expect(html).not.toContain('aria-haspopup="dialog"');
	});

	test("blocks scheme-less hostnames before they reach link rendering", () => {
		const html = renderToStaticMarkup(
			<MemoizedMarkdown content="[Review](example.com/path)" />,
		);

		expect(html).toContain("Review");
		expect(html).toContain("blocked");
		expect(html).not.toContain("<a");
		expect(html).not.toContain('data-streamdown="link"');
	});

	test("does not expose unsafe script URLs or raw scripts", () => {
		const html = renderToStaticMarkup(
			<MemoizedMarkdown
				content={
					'[unsafe](javascript:alert("no"))\n\n![embedded](data:image/png;base64,iVBORw0KGgo=)\n\n![file](file:///etc/passwd)\n\n<script>window.pwned = true</script>'
				}
			/>,
		);

		expect(html).not.toContain("javascript:");
		expect(html).not.toContain("data:image");
		expect(html).not.toContain("file:///etc/passwd");
		expect(html).not.toContain("<script");
	});
});
