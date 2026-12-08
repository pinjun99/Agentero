import type { MdRules } from "@platejs/markdown";
import { fromHtml } from "hast-util-from-html";
import { parseNoteMarkdown } from "@/lib/markdown/literal-ranges";

type MdAttribute = { type: string; name?: string; value?: string };

type MdNode = {
	type: string;
	name?: string;
	value?: string;
	lang?: string;
	children?: MdNode[];
	attributes?: MdAttribute[];
	position?: {
		start?: { offset?: number };
		end?: { offset?: number };
	};
};

type RemarkFile = { value?: unknown };

type HastNode = {
	type: string;
	tagName?: string;
	value?: string;
	properties?: Record<string, unknown>;
	children?: HastNode[];
};

type HtmlTag = {
	name: string;
	closing: boolean;
	selfClosing: boolean;
	align: boolean;
	attributes: MdAttribute[];
};

export const HTML_BLOCK_KEY = "html_block";
const RAW_HTML_KEY = "rawHtml";

/** Tags kept verbatim as HTML instead of being flattened into escaped text. */
const PRESERVED_TAGS = new Set(["div", "center", "iframe"]);
/** Inline marks Plate already maps (`u` → underline, `mark` → highlight, …). */
const INLINE_MARKS = new Set(["u", "mark", "kbd", "sub", "sup"]);
const LAYOUT_TAGS = new Set(["div", "center", "iframe", "p"]);

const MDX_ELEMENT_TYPES = new Set(["mdxJsxFlowElement", "mdxJsxTextElement"]);

/**
 * Containers whose children are inline. A stray tag here must not swallow the
 * next block.
 */
const PHRASING = new Set([
	"paragraph",
	"heading",
	"tableCell",
	"emphasis",
	"strong",
	"delete",
	"link",
	"linkReference",
	"mark",
	"u",
	"sub",
	"sup",
	"kbd",
]);

/**
 * `@platejs/markdown` rewrites `class`/`for` to their JSX spellings before
 * parsing, so undo that when recovering the original source slice.
 */
function toHtmlSource(jsx: string): string {
	return jsx
		.replace(/(\s)className=/g, "$1class=")
		.replace(/(\s)htmlFor=/g, "$1for=");
}

function hasAttribute(node: MdNode, name: string): boolean {
	return (node.attributes ?? []).some((attr) => attr.name === name);
}

function isPreserved(node: MdNode): boolean {
	if (!MDX_ELEMENT_TYPES.has(node.type)) return false;
	const name = node.name ?? "";
	if (PRESERVED_TAGS.has(name)) return true;
	// A bare `<p>` is redundant with Markdown; `<p align>` carries layout.
	return name === "p" && hasAttribute(node, "align");
}

/** A `<p>` with no layout attribute is just a paragraph. */
function isRedundantParagraphTag(node: MdNode): boolean {
	return (
		MDX_ELEMENT_TYPES.has(node.type) &&
		node.name === "p" &&
		!hasAttribute(node, "align")
	);
}

function htmlBlock(node: MdNode, source: string): MdNode | null {
	const start = node.position?.start?.offset;
	const end = node.position?.end?.offset;
	if (start === undefined || end === undefined) return null;
	const raw = source.slice(start, end);
	if (!raw) return null;
	return { type: HTML_BLOCK_KEY, value: toHtmlSource(raw) };
}

/**
 * Remark parses `<div align="center">x</div>` written on one line as an inline
 * JSX element inside a paragraph. Unwrap that paragraph so the HTML lands as a
 * block instead of an element nested inside a paragraph.
 */
function soleMdxChild(node: MdNode): MdNode | null {
	if (node.type !== "paragraph") return null;
	const meaningful = (node.children ?? []).filter(
		(child) => child.type !== "text" || (child.value ?? "").trim() !== "",
	);
	if (meaningful.length !== 1) return null;
	const only = meaningful[0];
	return MDX_ELEMENT_TYPES.has(only.type) ? only : null;
}

function expandMdx(node: MdNode, source: string): MdNode[] | null {
	const inlineOnly = soleMdxChild(node);
	if (inlineOnly) {
		if (isPreserved(inlineOnly)) {
			const block = htmlBlock(inlineOnly, source);
			return block ? [block] : null;
		}
		if (isRedundantParagraphTag(inlineOnly)) {
			return [{ type: "paragraph", children: inlineOnly.children ?? [] }];
		}
		return null;
	}
	if (isPreserved(node)) {
		const block = htmlBlock(node, source);
		return block ? [block] : null;
	}
	if (node.type === "mdxJsxFlowElement" && isRedundantParagraphTag(node)) {
		return node.children ?? [];
	}
	return null;
}

function transformMdxTree(node: MdNode, source: string): void {
	if (!node.children) return;
	node.children = node.children.flatMap((child) => {
		if (child.type === "code" && child.lang?.toLowerCase() === "html") {
			child.value = toHtmlSource(child.value ?? "");
		}
		const next = expandMdx(child, source);
		if (next) return next;
		transformMdxTree(child, source);
		return [child];
	});
}

/**
 * Keep layout-carrying HTML (`<div>`, `<center>`, `<iframe>`, `<p align>`) as a
 * verbatim source slice so saving never escapes it, and unwrap a plain `<p>`
 * into a real paragraph instead of nesting it inside one.
 *
 * This pass only sees MDX JSX nodes. The note pipeline does not enable MDX;
 * `remarkWhitelistHtml` handles the `html` nodes CommonMark produces instead.
 */
export function remarkPreserveHtml() {
	return (tree: MdNode, file: RemarkFile) => {
		const source = typeof file?.value === "string" ? file.value : "";
		if (!source) return;
		transformMdxTree(tree, source);
	};
}

function rawInline(value: string): MdNode {
	return { type: RAW_HTML_KEY, value };
}

function rawParagraph(value: string): MdNode {
	return { type: "paragraph", children: [rawInline(value)] };
}

function attributesFromProperties(
	properties: Record<string, unknown> | undefined,
): MdAttribute[] {
	if (!properties) return [];
	const attributes: MdAttribute[] = [];
	for (const [name, prop] of Object.entries(properties)) {
		if (prop == null || Array.isArray(prop)) continue;
		if (typeof prop === "boolean") {
			if (prop)
				attributes.push({ type: "mdxJsxAttribute", name, value: "true" });
			continue;
		}
		attributes.push({ type: "mdxJsxAttribute", name, value: String(prop) });
	}
	return attributes;
}

/**
 * Tag identity for one `html` node. Closing tags are read from the source
 * because the HTML parser drops them. Anything it cannot classify (a comment,
 * a broken tag) returns null and stays literal text.
 */
function readHtmlTag(node: MdNode): HtmlTag | null {
	if (node.type !== "html" || typeof node.value !== "string") return null;
	const value = node.value.trim();
	if (!value || value.startsWith("<!") || value.startsWith("<?")) return null;
	const close = /^<\/\s*([A-Za-z][\w:.-]*)/.exec(value);
	if (close?.[1]) {
		return {
			name: close[1].toLowerCase(),
			closing: true,
			selfClosing: false,
			align: false,
			attributes: [],
		};
	}
	let root: { children?: HastNode[] };
	try {
		root = fromHtml(value, { fragment: true }) as { children?: HastNode[] };
	} catch {
		return null;
	}
	const element = (root.children ?? []).find(
		(child) => child.type === "element",
	);
	if (!element?.tagName) return null;
	const name = element.tagName.toLowerCase();
	return {
		name,
		closing: false,
		selfClosing: name === "br" || name === "img" || /\/>\s*$/.test(value),
		align: typeof element.properties?.align === "string",
		attributes: attributesFromProperties(element.properties),
	};
}

function hasClosingTag(value: string, name: string): boolean {
	return new RegExp(`</${name}\\b`, "i").test(value);
}

function findClosingHtml(
	children: readonly MdNode[],
	from: number,
	name: string,
): number {
	let depth = 1;
	for (let index = from; index < children.length; index += 1) {
		const tag = readHtmlTag(children[index] as MdNode);
		if (!tag || tag.name !== name) continue;
		if (tag.closing) {
			depth -= 1;
			if (depth === 0) return index;
		} else if (!tag.selfClosing) {
			depth += 1;
		}
	}
	return -1;
}

function hastInline(node: HastNode): MdNode[] {
	if (node.type === "text") {
		return node.value ? [{ type: "text", value: node.value }] : [];
	}
	if (node.type === "comment") {
		return [rawInline(`<!--${node.value ?? ""}-->`)];
	}
	if (node.type !== "element" || !node.tagName) return [];
	const name = node.tagName.toLowerCase();
	if (name === "br") return [{ type: "break" }];
	const children = (node.children ?? []).flatMap(hastInline);
	if (INLINE_MARKS.has(name)) {
		return [
			{
				type: name,
				children: children.length ? children : [{ type: "text", value: "" }],
			},
		];
	}
	return [rawInline(node.value ?? "")];
}

/** A whole-line inline mark (`<u>b</u>`) is one HTML block; split it via hast. */
function marksFromHtml(value: string): MdNode[] | null {
	let root: { children?: HastNode[] };
	try {
		root = fromHtml(value, { fragment: true }) as { children?: HastNode[] };
	} catch {
		return null;
	}
	const children = (root.children ?? []).flatMap(hastInline);
	if (children.length === 0) return null;
	return [{ type: "paragraph", children }];
}

function innerHtml(value: string, name: string): string {
	return value
		.replace(new RegExp(`^\\s*<${name}\\b[^>]*>`, "i"), "")
		.replace(new RegExp(`</${name}\\s*>\\s*$`, "i"), "");
}

function expandFlowHtml(node: MdNode): MdNode[] {
	const value = node.value ?? "";
	if (!value.trim()) return [];
	const tag = readHtmlTag(node);
	if (!tag || tag.closing) return [rawParagraph(value)];
	if (LAYOUT_TAGS.has(tag.name) && hasClosingTag(value, tag.name)) {
		if (tag.name === "p" && !tag.align) {
			const parsed = parseNoteMarkdown(innerHtml(value, "p"));
			const children = parsed?.children ?? [];
			return children.length
				? children
				: [{ type: "paragraph", children: [{ type: "text", value: "" }] }];
		}
		return [{ type: HTML_BLOCK_KEY, value: toHtmlSource(value) }];
	}
	if (INLINE_MARKS.has(tag.name) && hasClosingTag(value, tag.name)) {
		const marked = marksFromHtml(value);
		if (marked) return marked;
	}
	return [rawParagraph(value)];
}

function coalesceRaw(nodes: MdNode[]): MdNode[] {
	const output: MdNode[] = [];
	for (const node of nodes) {
		const last = output.at(-1);
		if (node.type === RAW_HTML_KEY && last?.type === RAW_HTML_KEY) {
			last.value = `${last.value ?? ""}${node.value ?? ""}`;
			continue;
		}
		output.push(node);
	}
	return output;
}

function recoverInline(children: MdNode[]): MdNode[] {
	const output: MdNode[] = [];
	for (let index = 0; index < children.length; index += 1) {
		const child = children[index] as MdNode;
		if (child.type !== "html") {
			if (child.children) {
				child.children = PHRASING.has(child.type)
					? recoverInline(child.children)
					: transformFlow(child.children);
			}
			output.push(child);
			continue;
		}
		const tag = readHtmlTag(child);
		if (!tag) {
			output.push(rawInline(child.value ?? ""));
			continue;
		}
		if (tag.name === "br" && !tag.closing) {
			output.push({ type: "break" });
			continue;
		}
		if (!tag.closing && !tag.selfClosing && INLINE_MARKS.has(tag.name)) {
			const closing = findClosingHtml(children, index + 1, tag.name);
			if (closing >= 0) {
				output.push({
					type: tag.name,
					children: recoverInline(children.slice(index + 1, closing)),
				});
				index = closing;
				continue;
			}
		}
		output.push(rawInline(child.value ?? ""));
	}
	return coalesceRaw(output);
}

/**
 * `<callout variant="…">` used to be an MDX element. CommonMark splits it on
 * the blank line inside, so stitch the open tag, the body, and the close tag
 * back into one callout node.
 */
function pairCallouts(children: MdNode[]): MdNode[] {
	const output: MdNode[] = [];
	for (let index = 0; index < children.length; index += 1) {
		const child = children[index] as MdNode;
		const tag = readHtmlTag(child);
		if (!tag || tag.closing || tag.name !== "callout") {
			output.push(child);
			continue;
		}
		const closing = findClosingHtml(children, index + 1, "callout");
		if (closing < 0) {
			output.push(child);
			continue;
		}
		const inner = transformFlow(children.slice(index + 1, closing));
		output.push({
			type: "callout",
			attributes: tag.attributes,
			children: inner.length
				? inner
				: [{ type: "paragraph", children: [{ type: "text", value: "" }] }],
		});
		index = closing;
	}
	return output;
}

function transformFlow(nodes: MdNode[]): MdNode[] {
	const output: MdNode[] = [];
	for (const child of pairCallouts(nodes)) {
		if (child.type === "html") {
			output.push(...transformFlow(expandFlowHtml(child)));
			continue;
		}
		if (PHRASING.has(child.type)) {
			child.children = recoverInline(child.children ?? []);
			output.push(child);
			continue;
		}
		if (child.children) child.children = transformFlow(child.children);
		output.push(child);
	}
	return output;
}

/**
 * Turn CommonMark `html` nodes into the marks and layout blocks the note
 * editor already understands.
 *
 * Inline `<u>` / `<mark>` / `<kbd>` / `<sub>` / `<sup>` become mdast marks.
 * `<br>` becomes a hard break. Balanced `<div>` / `<center>` / `<iframe>` /
 * `<p align>` keep their source slice as `html_block`. A plain `<p>` unwraps.
 * Anything else, including comments and unknown tags, stays literal text so a
 * save does not escape it to `\<x>`. A tag the HTML parser cannot read is
 * literal text too; this plugin does not throw.
 */
export function remarkWhitelistHtml() {
	return (tree: MdNode) => {
		if (!tree.children) return;
		tree.children = transformFlow(tree.children);
	};
}

type RemarkData = {
	data: () => Record<string, unknown[] | undefined>;
};

type JsxNode = {
	type?: string;
	name?: string;
	attributes?: { type?: string; name?: string; value?: unknown }[];
	children?: unknown[];
};

type MarkdownState = {
	containerPhrasing: (node: object, info: object) => string;
	containerFlow: (node: object, info: object) => string;
};

function serializeJsxAttributes(attributes: JsxNode["attributes"]): string {
	if (!attributes?.length) return "";
	const parts: string[] = [];
	for (const attribute of attributes) {
		if (!attribute) continue;
		if (attribute.type === "mdxJsxExpressionAttribute") {
			parts.push(`{${String(attribute.value ?? "")}}`);
			continue;
		}
		if (!attribute.name) continue;
		const { value } = attribute;
		if (value == null) {
			parts.push(attribute.name);
			continue;
		}
		if (typeof value === "object" && value && "value" in value) {
			parts.push(
				`${attribute.name}={${String((value as { value?: unknown }).value ?? "")}}`,
			);
			continue;
		}
		parts.push(
			`${attribute.name}="${String(value).replaceAll('"', "&quot;")}"`,
		);
	}
	return parts.length > 0 ? ` ${parts.join(" ")}` : "";
}

/**
 * Plate still serializes underline / kbd / callout as MDX JSX nodes. This
 * plugin only teaches the stringifier to write those nodes as HTML. It does
 * not register a JSX parser, so `<` in prose is never tokenized as MDX.
 */
export function remarkSerializeJsxAsHtml(this: RemarkData): void {
	const data = this.data();
	const existing = data.toMarkdownExtensions;
	const extensions = existing ?? [];
	if (!existing) data.toMarkdownExtensions = extensions;
	extensions.push({
		handlers: {
			mdxJsxFlowElement: serializeJsx,
			mdxJsxTextElement: serializeJsx,
		},
	});
}

function serializeJsx(
	node: JsxNode,
	_parent: unknown,
	state: MarkdownState,
	info: object,
): string {
	const flow = node.type === "mdxJsxFlowElement";
	const name = node.name ?? "";
	const attrs = serializeJsxAttributes(node.attributes);
	const children = node.children ?? [];
	if (children.length === 0) return `<${name}${attrs} />`;
	if (!flow) {
		const inner = state.containerPhrasing(node, {
			...info,
			before: ">",
			after: "<",
		});
		return `<${name}${attrs}>${inner}</${name}>`;
	}
	const inner = state.containerFlow(node, info);
	return `<${name}${attrs}>\n${inner}\n</${name}>`;
}

export const htmlRules = {
	[HTML_BLOCK_KEY]: {
		deserialize: (node: MdNode) => ({
			type: HTML_BLOCK_KEY,
			html: node.value ?? "",
			children: [{ text: "" }],
		}),
		serialize: (node: { html?: string }) => ({
			type: "html",
			value: node.html ?? "",
		}),
	},
	/**
	 * Unknown tags and comments. A mark (not a block) so `<x>` stays inside
	 * the paragraph, and an `html` node on the way out so the save is not
	 * escaped to `\<x>`.
	 */
	[RAW_HTML_KEY]: {
		mark: true,
		deserialize: (node: MdNode) => [
			{ text: node.value ?? "", [RAW_HTML_KEY]: true },
		],
		serialize: (node: { text?: string }) => ({
			type: "html",
			value: node.text ?? "",
		}),
	},
} as unknown as MdRules;
