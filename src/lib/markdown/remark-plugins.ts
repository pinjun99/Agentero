import wikiLink from "@flowershow/remark-wiki-link";
import { remarkMention } from "@platejs/markdown";
import remarkDirective from "remark-directive";
import remarkEmoji from "remark-emoji";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { remarkObsidianCallout } from "@/lib/markdown/callout";
import { remarkColumns } from "@/lib/markdown/columns";
import { remarkHighlightMark } from "@/lib/markdown/highlight";
import {
	remarkPreserveHtml,
	remarkSerializeJsxAsHtml,
	remarkWhitelistHtml,
} from "@/lib/markdown/html";
import { remarkImageGroup } from "@/lib/markdown/image-group";
import { remarkResearchTable } from "@/lib/research-table/markdown";
import { remarkWikiLinkLiteralPaths } from "@/lib/wiki/wikilink-model";

/**
 * Full remark pipeline for Markdown. Used as the MarkdownPlugin default (so
 * serialization always sees every compiler) and as the deserialize fallback.
 */
export const MARKDOWN_REMARK_PLUGINS = [
	remarkMath,
	remarkGfm,
	remarkHighlightMark,
	[wikiLink, { aliasDivider: "|" }],
	// After flowershow: keep vault `_` paths literal (no `\_` on save).
	remarkWikiLinkLiteralPaths,
	// biome-ignore lint/suspicious/noExplicitAny: remark-emoji's plugin type is incompatible with Plate's remark plugin type
	remarkEmoji as any,
	remarkMention,
	remarkObsidianCallout,
	remarkImageGroup,
	remarkDirective,
	remarkResearchTable,
	remarkColumns,
	remarkWhitelistHtml,
	remarkPreserveHtml,
	// Stringify-only: Plate marks still serialize as MDX JSX nodes.
	remarkSerializeJsxAsHtml,
];

type RemarkPluginList = typeof MARKDOWN_REMARK_PLUGINS;

/**
 * Pick the deserialize-time remark plugins a document actually needs.
 *
 * `remarkEmoji` scans the whole text for `:shortcodes:` and `remarkMath` parses
 * `$…$`; on a plain note (the common case) they are pure overhead. Each plugin
 * is dropped only when its trigger syntax is absent, so parsing behavior is
 * unchanged. Serialization still uses the full pipeline. MDX is not part of
 * either pipeline: whitelist HTML is a tree transform over CommonMark `html`
 * nodes.
 */
export function selectMarkdownRemarkPluginsForDeserialize(
	source: string,
): RemarkPluginList {
	const hasMath = source.includes("$");
	const hasWiki = source.includes("[[");
	const hasColon = source.includes(":");
	const plugins: unknown[] = [];
	if (hasMath) plugins.push(remarkMath);
	plugins.push(remarkGfm);
	// `==文字==` highlight (#1168/#1170). Skipped for documents without `==`:
	// the scanner is a cheap text-node walk, but the guard keeps plain notes on
	// the same minimal pipeline.
	if (source.includes("==")) plugins.push(remarkHighlightMark);
	if (hasWiki) {
		plugins.push([wikiLink, { aliasDivider: "|" }]);
		plugins.push(remarkWikiLinkLiteralPaths);
	}
	if (hasColon) {
		// biome-ignore lint/suspicious/noExplicitAny: remark-emoji's plugin type is incompatible with Plate's remark plugin type
		plugins.push(remarkEmoji as any);
	}
	if (source.includes("@")) plugins.push(remarkMention);
	if (source.includes("[!")) plugins.push(remarkObsidianCallout);
	if (source.includes("!")) plugins.push(remarkImageGroup);
	if (hasColon) {
		plugins.push(remarkDirective);
		plugins.push(remarkResearchTable);
	}
	if (source.includes("::")) plugins.push(remarkColumns);
	if (source.includes("<")) plugins.push(remarkWhitelistHtml);
	plugins.push(remarkPreserveHtml);
	return plugins as RemarkPluginList;
}
