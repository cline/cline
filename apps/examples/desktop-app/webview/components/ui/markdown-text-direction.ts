type MarkdownNode = {
	type: string;
	value?: string;
	alt?: string;
	children?: MarkdownNode[];
	data?: Record<string, unknown>;
};

type DirectionCounts = {
	first: "ltr" | "rtl" | null;
	ltr: number;
	rtl: number;
};

const RTL_SCRIPTS =
	/[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}\p{Script=Adlam}]/u;
const LETTER = /\p{Letter}/u;

const BLOCK_NODES = new Set([
	"blockquote",
	"heading",
	"list",
	"listItem",
	"paragraph",
	"table",
	"tableCell",
]);

const OPAQUE_NODES = new Set(["code", "definition", "html", "inlineCode"]);

function addText(counts: DirectionCounts, text: string): void {
	for (const character of text) {
		if (!LETTER.test(character)) continue;
		const direction = RTL_SCRIPTS.test(character) ? "rtl" : "ltr";
		counts.first ??= direction;
		counts[direction] += 1;
	}
}

function countText(node: MarkdownNode, counts: DirectionCounts): void {
	if (OPAQUE_NODES.has(node.type)) return;
	if (node.type === "text") {
		addText(counts, node.value ?? "");
		return;
	}
	if (node.type === "image") addText(counts, node.alt ?? "");
	for (const child of node.children ?? []) countText(child, counts);
}

function directionOf(node: MarkdownNode): "ltr" | "rtl" | null {
	const counts: DirectionCounts = { first: null, ltr: 0, rtl: 0 };
	countText(node, counts);
	if (counts.ltr === 0 && counts.rtl === 0) return null;
	if (counts.ltr === counts.rtl) return counts.first;
	return counts.rtl > counts.ltr ? "rtl" : "ltr";
}

function setDirection(node: MarkdownNode, direction: "ltr" | "rtl"): void {
	const data = node.data ?? {};
	const existingProperties = data.hProperties;
	const hProperties =
		existingProperties && typeof existingProperties === "object"
			? (existingProperties as Record<string, unknown>)
			: {};
	node.data = { ...data, hProperties: { ...hProperties, dir: direction } };
}

/**
 * Resolve text direction for each Markdown block instead of letting one
 * first-strong character set the direction for the whole streamed message.
 * Inline and fenced code are always isolated LTR; they do not affect the
 * direction chosen for the surrounding prose.
 */
export function remarkMarkdownTextDirection() {
	return (tree: MarkdownNode) => {
		const walk = (node: MarkdownNode) => {
			if (OPAQUE_NODES.has(node.type)) {
				if (node.type === "code" || node.type === "inlineCode") {
					setDirection(node, "ltr");
				}
				return;
			}

			if (BLOCK_NODES.has(node.type) || node.type === "link") {
				const direction = directionOf(node);
				if (direction) setDirection(node, direction);
			}

			for (const child of node.children ?? []) walk(child);
		};

		walk(tree);
	};
}
