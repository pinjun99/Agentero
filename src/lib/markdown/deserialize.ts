/**
 * Markdown → Plate deserialize prep.
 *
 * 1. Normalize TeX math delimiters (`\[…\]` / `\(…\)`, single-line `$$…$$`)
 *    to the dollar forms `remark-math` parses, recording the original
 *    delimiter so saving writes it back.
 * 2. Restore `{` / `<` entities already written inside a formula that KaTeX
 *    can no longer parse (#1360).
 * 3. Preserve extra blank lines that CommonMark would otherwise collapse.
 * 4. Prevent an unclosed block-math fence from consuming the rest of a document.
 *
 * Formula, code, and HTML spans come from the parser (`markdownLiteralRanges`).
 * `{` and `<` outside those spans are left alone: the note pipeline does not
 * run MDX, so they are not expressions or JSX.
 */

import { markdownLiteralRanges } from "@/lib/markdown/literal-ranges";
import {
	normalizeNoteMarkdownMath,
	repairBrokenMathEntities,
} from "@/lib/markdown/math-normalize";

/** Matches Plate's empty-paragraph serialize placeholder. */
const BLANK_PARAGRAPH_PLACEHOLDER = "\u200B";

type Span = { start: number; end: number };

/**
 * Code and math spans whose blank lines must not become empty paragraphs.
 * A failed parse protects the whole document: collapsing blanks there could
 * rewrite a formula we failed to see. Display only; the file is unchanged
 * when nothing is collapsed.
 */
function blankProtectedSpans(source: string): Span[] {
	if (!/```|~~~|\$\$/.test(source)) return [];
	const ranges = markdownLiteralRanges(source);
	if (!ranges) return [{ start: 0, end: source.length }];
	return ranges.filter(
		(range) =>
			range.kind === "code" ||
			range.kind === "math" ||
			range.kind === "inlineMath",
	);
}

function overlaps(
	start: number,
	end: number,
	ranges: readonly Span[],
): boolean {
	for (const range of ranges) {
		if (range.end <= start) continue;
		if (range.start >= end) return false;
		return true;
	}
	return false;
}

/**
 * `remark` / CommonMark collapse 2+ blank lines between blocks into one break.
 * Plate keeps extra empty paragraphs on disk as ZWSP-only lines; rewrite raw
 * extra blanks into that shape before deserialize so external edits and
 * Agent writes round-trip with the same spacing.
 *
 * Skips fenced code and math the parser reports. Already-placeholder lines
 * are left alone so Agentero-saved files are not double-wrapped.
 */
export function preserveExtraBlankLines(source: string): string {
	const protectedRanges = blankProtectedSpans(source);
	const lines = source.split("\n");
	const out: string[] = [];
	let offset = 0;
	let i = 0;

	while (i < lines.length) {
		const line = lines[i] ?? "";
		const lineStart = offset;
		const lineEnd = offset + line.length;
		if (
			overlaps(lineStart, lineEnd, protectedRanges) ||
			!isCollapsibleBlankLine(line)
		) {
			out.push(line);
			offset = lineEnd + 1;
			i += 1;
			continue;
		}

		let j = i;
		let scan = lineStart;
		while (j < lines.length && isCollapsibleBlankLine(lines[j] ?? "")) {
			const current = lines[j] ?? "";
			const currentEnd = scan + current.length;
			if (overlaps(scan, currentEnd, protectedRanges)) break;
			scan = currentEnd + 1;
			j += 1;
		}
		const blankCount = j - i;
		if (blankCount <= 1) {
			for (let k = i; k < j; k += 1) out.push(lines[k] ?? "");
		} else {
			// One blank separates blocks; each extra blank → empty paragraph.
			out.push("");
			for (let extra = 0; extra < blankCount - 1; extra += 1) {
				out.push(BLANK_PARAGRAPH_PLACEHOLDER);
				out.push("");
			}
		}
		offset = scan;
		i = j;
	}

	return out.join("\n");
}

/** Empty / whitespace-only; ZWSP placeholders count as content. */
function isCollapsibleBlankLine(line: string): boolean {
	return line.replace(/\r$/, "").trim() === "";
}

/**
 * `remark-math` treats a standalone `$$` as a block fence. When its closing
 * fence is missing, the parser puts all following Markdown into the equation
 * node. Escape that opening `$$` so the rest of the note stays Markdown.
 * A math node whose source still ends in `$$` is closed and left alone.
 */
function escapeUnclosedBlockMath(source: string): string {
	const ranges = markdownLiteralRanges(source);
	if (!ranges) return source;
	const unclosed = ranges.filter(
		(range) =>
			range.kind === "math" &&
			!/\$\$\s*$/.test(source.slice(range.start, range.end)),
	);
	if (unclosed.length === 0) return source;
	let out = source;
	for (const range of [...unclosed].reverse()) {
		const dollar = out.indexOf("$$", range.start);
		if (dollar < 0 || dollar >= range.end) continue;
		out = `${out.slice(0, dollar)}\\${out.slice(dollar)}`;
	}
	return out;
}

export function prepareMarkdownForDeserialize(source: string): string {
	// Normalize math delimiters first: `\[…\]` / `\(…\)` become dollar math and
	// a standalone single-line `$$…$$` becomes a display fence, so the passes
	// below see the canonical `$` shape.
	const normalized = repairBrokenMathEntities(
		normalizeNoteMarkdownMath(source),
	);
	// Cheap applicability guards so a document that cannot contain the pattern
	// skips the full scan entirely (the common plain-note case).
	let out = normalized;
	if (COLLAPSIBLE_BLANK_SEQUENCE.test(out)) {
		out = preserveExtraBlankLines(out);
	}
	if (out.includes("$$")) {
		out = escapeUnclosedBlockMath(out);
	}
	return out;
}

/** Two blank-ish lines in a row: the only shape `preserveExtraBlankLines` rewrites. */
const COLLAPSIBLE_BLANK_SEQUENCE = /\n[ \t\r]*\n/;
