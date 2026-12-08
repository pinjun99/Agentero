/**
 * Literal ranges taken from the markdown parser, not from a line regex.
 *
 * `inlineMath` / `math` / `code` / `inlineCode` / `html` offsets come from
 * `mdast-util-from-markdown` with the same GFM, math, and wiki extensions the
 * note deserializer uses, so a table cell boundary is a cell boundary here too.
 * Wiki aliases can contain `\[`, which is also a TeX delimiter; those spans are
 * recorded again from the source and treated as literal.
 */

import wikiLink from "@flowershow/remark-wiki-link";
import { fromMarkdown } from "mdast-util-from-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { remarkWikiLinkLiteralPaths } from "@/lib/wiki/wikilink-model";

/**
 * The note deserializer always enables GFM (tables, strikethrough, footnotes)
 * and math, and wiki links when the source has `[[`. Range finding has to use
 * that same syntax: math-only parsing treats `| $a &lt; | b$ |` inside a table
 * as one formula and rewrites both cells.
 */
type SyntaxHost = {
	data: () => Record<string, unknown[] | undefined>;
};

type MarkdownSyntax = {
	extensions: unknown[];
	mdastExtensions: unknown[];
};

function attachSyntax(
	plugins: Array<{
		plugin: (this: SyntaxHost, ...args: never[]) => void;
		args?: unknown[];
	}>,
): MarkdownSyntax {
	const data: Record<string, unknown[] | undefined> = {};
	const host: SyntaxHost = { data: () => data };
	for (const { plugin, args } of plugins) {
		plugin.call(host, ...((args ?? []) as never[]));
	}
	return {
		extensions: data.micromarkExtensions ?? [],
		mdastExtensions: data.fromMarkdownExtensions ?? [],
	};
}

const noteSyntax = attachSyntax([
	{ plugin: remarkMath as (this: SyntaxHost) => void },
	{ plugin: remarkGfm as (this: SyntaxHost) => void },
	{
		plugin: wikiLink as unknown as (
			this: SyntaxHost,
			options: { aliasDivider: string },
		) => void,
		args: [{ aliasDivider: "|" }],
	},
	{ plugin: remarkWikiLinkLiteralPaths as (this: SyntaxHost) => void },
]);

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
			extensions: noteSyntax.extensions,
			mdastExtensions: noteSyntax.mdastExtensions,
		} as Parameters<typeof fromMarkdown>[1]) as ParsedNode;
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
