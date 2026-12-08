import { splitHighlightText } from "@/lib/markdown/highlight-scan";

/**
 * Markdown has no native highlight syntax. `remarkHighlightMark` turns
 * `==文字==` prose into highlight marks on open (#1168/#1170); before it, a
 * saved `==…==` reopened as literal text and was escaped as `\==` on the next
 * save. Inline HTML marks (`<u>`, `<mark>`, …) are rewritten by
 * `remarkWhitelistHtml`, not here.
 */

type MdNode = {
	type: string;
	value?: string;
	children?: MdNode[];
};

function highlightRuns(value: string): MdNode[] {
	return splitHighlightText(value).map((run) =>
		run.highlight
			? { type: "mark", children: [{ type: "text", value: run.text }] }
			: { type: "text", value: run.text },
	);
}

function transformHighlight(node: MdNode): void {
	if (!node.children) return;
	node.children = node.children.flatMap((child) => {
		if (
			child.type === "text" &&
			typeof child.value === "string" &&
			child.value.includes("==")
		) {
			return highlightRuns(child.value);
		}
		transformHighlight(child);
		return [child];
	});
}

/**
 * Parse `==文字==` in text nodes as highlight. Only `text` nodes carry prose;
 * code / inline code / math / raw html are leaf `value` nodes, so the
 * children walk never touches them.
 */
export function remarkHighlightMark() {
	return (tree: MdNode) => {
		transformHighlight(tree);
	};
}
