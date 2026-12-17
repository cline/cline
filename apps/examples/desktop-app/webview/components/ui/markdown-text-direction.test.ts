import { describe, expect, test } from "vitest";
import { remarkMarkdownTextDirection } from "./markdown-text-direction";

type TestNode = {
	type: string;
	value?: string;
	children?: TestNode[];
	data?: Record<string, unknown>;
};

function transform(tree: TestNode): void {
	remarkMarkdownTextDirection()(tree);
}

function direction(node: TestNode): string | undefined {
	const properties = node.data?.hProperties;
	return properties && typeof properties === "object"
		? (properties as Record<string, string>).dir
		: undefined;
}

describe("remarkMarkdownTextDirection", () => {
	test("chooses direction per prose block and ignores inline code", () => {
		const persian: TestNode = {
			type: "paragraph",
			children: [
				{ type: "text", value: "React یک کتابخانهٔ محبوب است و " },
				{ type: "inlineCode", value: "text-align: center" },
				{ type: "text", value: " برای متن فارسی مناسب نیست." },
			],
		};
		const english: TestNode = {
			type: "paragraph",
			children: [{ type: "text", value: "Keep ordinary English LTR." }],
		};
		const tree: TestNode = {
			type: "root",
			children: [persian, english],
		};

		transform(tree);

		expect(direction(persian)).toBe("rtl");
		expect(direction(persian.children?.[1] as TestNode)).toBe("ltr");
		expect(direction(english)).toBe("ltr");
		expect(persian.children?.[0]?.value).toBe("React یک کتابخانهٔ محبوب است و ");
	});

	test("keeps fenced code LTR and resolves headings, list items, and links", () => {
		const heading: TestNode = {
			type: "heading",
			children: [{ type: "text", value: "سلام به Cline" }],
		};
		const listItem: TestNode = {
			type: "listItem",
			children: [
				{
					type: "paragraph",
					children: [
						{ type: "text", value: "اجرای " },
						{ type: "inlineCode", value: "npm run build" },
					],
				},
			],
		};
		const link: TestNode = {
			type: "link",
			children: [{ type: "text", value: "صفحهٔ مستندات" }],
		};
		const code: TestNode = { type: "code", value: "const text = 'سلام';" };
		const tree: TestNode = {
			type: "root",
			children: [heading, listItem, link, code],
		};

		transform(tree);

		expect(direction(heading)).toBe("rtl");
		expect(direction(listItem)).toBe("rtl");
		expect(direction(link)).toBe("rtl");
		expect(direction(code)).toBe("ltr");
	});

	test("uses the first strong letter only for a balanced block", () => {
		const block: TestNode = {
			type: "paragraph",
			children: [{ type: "text", value: "ABCD سلام" }],
		};

		transform(block);

		expect(direction(block)).toBe("ltr");
	});
});
