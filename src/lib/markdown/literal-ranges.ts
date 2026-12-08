/**
 * Literal ranges taken from the markdown parser, not from a line regex.
 *
 * `inlineMath` / `math` / `code` / `inlineCode` / `html` offsets come from
 * `mdast-util-from-markdown` plus the math extension, so they match the tree
 * Plate deserializes. Wiki links are not nodes in that parser; their aliases
 * can contain `\[`, which is also a TeX delimiter, so those spans are scanned
 * separately and treated as literal too.
 */

import { fromMarkdown } from "mdast-util-from-markdown";
import { mathFromMarkdown } from "mdast-util-math";
import { math } from "micromark-extension-math";

const mathSyntax = math();
const mathMdast = mathFromMarkdown();

/** A complete wiki link / embed. Alias escapes are `\[` and `\]`. */
const WIKI_LINK = /!?\[\[(?:\\.|[^\]\\\n])+\]\]/g;

export type MarkdownLiteralKind =
	| "math"
	| "inlineMath"
	| "code"
	| "inlineCode"
	| "html"
	| "wiki";

export type MarkdownLiteralRange = {
	start: number;
	end: number;
	kind: MarkdownLiteralKind;
};

type ParsedNode = {
	type: string;
	children?: ParsedNode[];
	position?: {
		start?: { offset?: number };
		end?: { offset?: number };
	};
};

const LITERAL_KINDS = new Set<MarkdownLiteralKind>([
	"math",
	"inlineMath",
	"code",
	"inlineCode",
	"html",
]);

function isLiteralKind(type: string): type is MarkdownLiteralKind {
	return LITERAL_KINDS.has(type as MarkdownLiteralKind);
}

function collect(node: ParsedNode, ranges: MarkdownLiteralRange[]): void {
	if (isLiteralKind(node.type)) {
		const start = node.position?.start?.offset;
		const end = node.position?.end?.offset;
		if (start !== undefined && end !== undefined && end > start) {
			ranges.push({ start, end, kind: node.type });
		}
	}
	for (const child of node.children ?? []) collect(child, ranges);
}

/**
 * Parse `source` once. Returns null when the parser throws; callers then skip
 * the rewrite that needed the ranges (display only, the file is left as-is).
 */
export function parseNoteMarkdown(source: string): ParsedNode | null {
	try {
		return fromMarkdown(source, {
			extensions: [mathSyntax],
			mdastExtensions: [mathMdast],
		}) as ParsedNode;
	} catch {
		return null;
	}
}

/** Sorted literal ranges for `source`, or null when parsing throws. */
export function markdownLiteralRanges(
	source: string,
): MarkdownLiteralRange[] | null {
	const tree = parseNoteMarkdown(source);
	if (!tree) return null;
	const ranges: MarkdownLiteralRange[] = [];
	collect(tree, ranges);
	for (const match of source.matchAll(WIKI_LINK)) {
		const start = match.index ?? 0;
		ranges.push({ start, end: start + match[0].length, kind: "wiki" });
	}
	ranges.sort((a, b) => a.start - b.start || a.end - b.end);
	return ranges;
}
