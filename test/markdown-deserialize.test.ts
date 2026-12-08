import { MarkdownPlugin } from "@platejs/markdown";
import { createSlateEditor, createSlatePlugin, KEYS, NodeApi } from "platejs";
import { afterEach, describe, expect, it, vi } from "vitest";

import { MarkdownKit } from "@/components/editor/plugins/markdown-kit";
import {
	prepareMarkdownForDeserialize,
	preserveExtraBlankLines,
} from "@/lib/markdown/deserialize";
import { deserializeMarkdownBody } from "@/lib/markdown/deserialize-md";

const ParagraphPlugin = createSlatePlugin({
	key: KEYS.p,
	node: { isElement: true },
});

const ZWSP = "\u200B";

describe("preserveExtraBlankLines", () => {
	it("rewrites extra blanks into Plate empty-paragraph placeholders", () => {
		expect(preserveExtraBlankLines("A\n\n\n\nB\n")).toBe(
			`A\n\n${ZWSP}\n\n${ZWSP}\n\nB\n`,
		);
		expect(preserveExtraBlankLines("A\n\nB\n")).toBe("A\n\nB\n");
	});

	it("does not touch blanks inside fenced code or math", () => {
		const code = "```\nA\n\n\n\nB\n```\n";
		expect(preserveExtraBlankLines(code)).toBe(code);
		const math = "$$\nA\n\n\n\nB\n$$\n";
		expect(preserveExtraBlankLines(math)).toBe(math);
	});

	it("leaves existing ZWSP placeholders alone", () => {
		const already = `A\n\n${ZWSP}\n\n${ZWSP}\n\nB\n`;
		expect(preserveExtraBlankLines(already)).toBe(already);
	});
});

describe("prepareMarkdownForDeserialize", () => {
	it("preserves extra blank paragraphs through Plate deserialize", () => {
		const editor = createSlateEditor({ plugins: MarkdownKit });
		const value = editor
			.getApi(MarkdownPlugin)
			.markdown.deserialize(prepareMarkdownForDeserialize("A\n\n\n\nB\n"));
		// remark drops the ZWSP glyph but keeps the empty paragraph nodes.
		const texts = value.map((node) => {
			const child = node.children?.[0] as { text?: string } | undefined;
			return child?.text ?? "";
		});
		expect(texts).toEqual(["A", "", "", "B"]);
		const roundTrip = createSlateEditor({
			plugins: MarkdownKit,
			value,
		})
			.getApi(MarkdownPlugin)
			.markdown.serialize();
		expect(roundTrip).toBe(`A\n\n${ZWSP}\n\n${ZWSP}\n\nB\n`);
	});

	it("escapes an unclosed block-math fence", () => {
		const source = "before\n$$\nbad _ {\n\nafter\n# heading";

		// The repaired `$$` is no longer a math fence. The `{` stays a brace:
		// the note pipeline does not entity-escape prose for MDX.
		expect(prepareMarkdownForDeserialize(source)).toBe(
			"before\n\\$$\nbad _ {\n\nafter\n# heading",
		);
	});

	it("only repairs the unmatched fence", () => {
		const source = "$$\nvalid\n$$\n\n$$\nunclosed";

		expect(prepareMarkdownForDeserialize(source)).toBe(
			"$$\nvalid\n$$\n\n\\$$\nunclosed",
		);
	});

	it("leaves paired fences and inline math unchanged", () => {
		const source = "inline $x$ and\n$$\nE=mc^2\n$$";

		expect(prepareMarkdownForDeserialize(source)).toBe(source);
	});

	it("ignores math-looking lines inside fenced code", () => {
		const source = "```\n$$\nnot math\n```\n\n$$\nunclosed";

		expect(prepareMarkdownForDeserialize(source)).toBe(
			"```\n$$\nnot math\n```\n\n\\$$\nunclosed",
		);
	});

	it("ignores indented code that looks like a math fence", () => {
		const source = "    $$\n    not math";

		expect(prepareMarkdownForDeserialize(source)).toBe(source);
	});

	it("skips the blank/math passes when their syntax is absent", () => {
		// No double newline and no `$$`: both full scans are skipped, output is
		// byte-identical to the input.
		expect(prepareMarkdownForDeserialize("A\nB")).toBe("A\nB");
		expect(prepareMarkdownForDeserialize("A\n \nB")).toBe("A\n \nB");
		expect(prepareMarkdownForDeserialize("plain title")).toBe("plain title");
	});

	it("keeps Markdown after an invalid unclosed equation parseable", () => {
		const editor = createSlateEditor({
			plugins: [ParagraphPlugin, MarkdownPlugin],
			value: [{ type: "p", children: [{ text: "" }] }],
		});
		const source = "before\n$$\nbad _ {\n\nafter\n# heading";
		const value = editor
			.getApi(MarkdownPlugin)
			.markdown.deserialize(prepareMarkdownForDeserialize(source));

		expect(value).toMatchObject([
			{ type: "p", children: [{ text: "before\n$$\nbad _ {" }] },
			{ type: "p", children: [{ text: "after" }] },
			{ type: "h1", children: [{ text: "heading" }] },
		]);
	});
});

describe("whitelist HTML without MDX", () => {
	function roundTrip(source: string) {
		const value = deserializeMarkdownBody(
			createSlateEditor({ plugins: MarkdownKit }),
			source,
		);
		return {
			value,
			text: value.map((node) => NodeApi.string(node as never)).join("\n"),
			serialized: createSlateEditor({ plugins: MarkdownKit, value })
				.getApi(MarkdownPlugin)
				.markdown.serialize(),
		};
	}

	it("keeps comparisons and unknown tags as the characters that were written", () => {
		const { text, serialized } = roundTrip(
			"网络（<0.5B，NPU）上\n\nfollow <Constraints> and <x>",
		);
		expect(text).toContain("<0.5B");
		expect(text).toContain("<Constraints>");
		expect(text).toContain("<x>");
		expect(serialized).not.toContain("&lt;");
		expect(serialized).not.toContain("\\<x>");
		expect(serialized).toContain("<x>");
	});

	it("turns paired inline tags into marks and keeps layout HTML verbatim", () => {
		const { value, serialized } = roundTrip("a <u>b</u> <kbd>c</kbd>");
		expect(JSON.stringify(value)).toContain('"underline":true');
		expect(JSON.stringify(value)).toContain('"kbd":true');
		expect(serialized).toContain("<u>b</u>");
		expect(serialized).toContain("<kbd>c</kbd>");
		const layout = '<div align="center">Centered</div>';
		expect(roundTrip(layout).serialized.trim()).toBe(layout);
	});

	it("keeps indented code, comments, and unknown tags beside a layout block", () => {
		const source = [
			'<div align="center">x</div>',
			"",
			"    indented",
			"",
			"<!-- note -->",
			"",
			"see <x> tail",
		].join("\n");
		const { value, serialized } = roundTrip(source);
		expect(value.map((node) => (node as { type?: string }).type)).toContain(
			"code_block",
		);
		expect(JSON.stringify(value)).toContain("<!-- note -->");
		expect(serialized).toContain("<!-- note -->");
		expect(serialized).toContain("<x>");
		expect(serialized).toContain('<div align="center">x</div>');
		expect(serialized).not.toContain("\\<");
	});

	it("does not let an unclosed div swallow the following paragraph", () => {
		const { text } = roundTrip("<div>hello\n\nafter");
		expect(text).toContain("<div>hello");
		expect(text).toContain("after");
	});
});

describe("#533 note truncated at prose `<` comparison", () => {
	const ISSUE_BODY = `## Problem Definition

**目标问题**：在单个紧凑网络（<0.5B，可跑在手机 NPU 上）内统一支持 T2I 生成与指令式图像编辑，并保持可接受的延迟（$1024\\times1024$ < 1s）。

**为什么重要**：
- 服务端统一模型（FLUX、BAGEL 等）动辄 4B–12B，端侧不可部署；

**已有路线及其瓶颈**：
1. **InstructPix2Pix 式通道拼接**：破坏预训练 T2I 模型的生成先验。
2. **大模型上下文范式**：统一但需要大 backbone，端侧放不下。
`;

	function deserialize(source: string) {
		return createSlateEditor({ plugins: MarkdownKit })
			.getApi(MarkdownPlugin)
			.markdown.deserialize(prepareMarkdownForDeserialize(source));
	}

	function allText(nodes: unknown[]): string {
		return (
			JSON.stringify(nodes)
				.match(/"text":"[^"]*"/g)
				?.join(" ") ?? ""
		);
	}

	it("keeps every block after the paragraph containing `<0.5B`", () => {
		const flat = allText(deserialize(ISSUE_BODY));
		expect(flat).toContain("<0.5B");
		expect(flat).toContain("Problem Definition");
		expect(flat).toContain("为什么重要");
		expect(flat).toContain("InstructPix2Pix");
		expect(flat).toContain("大模型上下文范式");
	});

	it("keeps the note after an unsupported prose tag", () => {
		const source = [
			"use `<input>.pdf <output>` here",
			"",
			"## Workflow",
			"",
			"As an <AI Paper Analyst>, follow <Constraints>.",
			"",
			"tail",
		].join("\n");
		const flat = allText(deserialize(source));
		expect(flat).toContain("<output>");
		expect(flat).toContain("Workflow");
		expect(flat).toContain("<AI Paper Analyst>");
		expect(flat).toContain("tail");
	});

	it("round-trips: the escaped `<` survives a serialize → deserialize cycle", () => {
		const value = deserialize("A（<0.5B）x\n\nafter");
		const serialized = createSlateEditor({ plugins: MarkdownKit, value })
			.getApi(MarkdownPlugin)
			.markdown.serialize();
		expect(allText(deserialize(serialized))).toContain("<0.5B");
	});
});

describe("prose braces stay literal", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	function deserializeBody(source: string) {
		const editor = createSlateEditor({ plugins: MarkdownKit });
		const value = deserializeMarkdownBody(editor, source);
		return {
			value,
			text: value.map((node) => NodeApi.string(node as never)).join("\n"),
		};
	}

	it("does not entity-escape braces before parse", () => {
		expect(prepareMarkdownForDeserialize("集合 {a,b} 与 } 收尾")).toBe(
			"集合 {a,b} 与 } 收尾",
		);
		expect(prepareMarkdownForDeserialize("\\max\\{\\rho_z\\}")).toBe(
			"\\max\\{\\rho_z\\}",
		);
	});

	it("leaves code fences, `$$` math, inline code and inline math untouched", () => {
		const source = [
			"```",
			"const x = { a: 1 };",
			"```",
			"$$",
			"\\max\\{\\rho_z\\}",
			"$$",
			"code `{x}` and math $\\{x\\}$ stay",
		].join("\n");
		expect(prepareMarkdownForDeserialize(source)).toBe(source);
	});

	it("keeps the literal braces visible after deserialize", () => {
		const { text } = deserializeBody("前文 $x$ 后文 \\max\\{\\rho_z\\} 收尾");
		expect(text).toContain("{");
		expect(text).toContain("}");
		expect(text).not.toContain("&#123;");
	});

	it("does not truncate a note whose LaTeX braces need MDX for a table break", () => {
		// `\(...\)` is editor math (normalized to `$…$` before deserialize), so
		// `\{` inside it never reaches acorn; before the normalization it was
		// plain text whose `{` threw. Plate's recovery then cut the source at
		// `$\rho<1$` and dropped the rest.
		const source = [
			"# title",
			"",
			"| a | b |",
			"| - | - |",
			"| x<br/>y | z |",
			"",
			"* 列表一",
			"* 列表二",
			"",
			"以及 \\(\\mathcal E^{t+1}\\le\\max\\{\\rho_z,\\rho_G\\}\\,\\mathcal E^t\\)。",
			"",
			"## after",
			"",
			"后面的内容应当完整保留。",
		].join("\n");
		const { value, text } = deserializeBody(source);
		expect(text).toContain("列表二");
		expect(text).toContain("后面的内容应当完整保留。");
		expect(JSON.stringify(value)).toContain("inline_equation");
		const inline = value
			.flatMap((node) => ("children" in node ? node.children : []))
			.find(
				(child) => (child as { type?: string }).type === "inline_equation",
			) as { texExpression?: string } | undefined;
		expect(inline?.texExpression).toBe(
			"\\mathcal E^{t+1}\\le\\max\\{\\rho_z,\\rho_G\\}\\,\\mathcal E^t",
		);
	});

	it("keeps the paragraph after a div whose attribute is not HTML", () => {
		const source =
			'<div style={{color:"red"}}>x</div>\n\nafter paragraph stays';
		const { text } = deserializeBody(source);
		expect(text).toContain("after paragraph stays");
	});
});

describe("#1171 note TeX delimiters survive an edit", () => {
	const roundTrip = (source: string) => {
		const parser = createSlateEditor({ plugins: MarkdownKit });
		const value = deserializeMarkdownBody(parser, source);
		return createSlateEditor({ plugins: MarkdownKit, value })
			.getApi(MarkdownPlugin)
			.markdown.serialize();
	};

	it("writes bracket and paren formulas back with their own delimiters", () => {
		const source = `行内 \\(x^2\\) 后文\n\n\\[\n\\tilde{v}_l) = g\\phi(v)\n\\]\n\n$y$ 仍是美元公式\n`;
		expect(roundTrip(source)).toBe(source);
	});

	it("keeps bracket display math inside a blockquote", () => {
		expect(roundTrip(`> \\[\n> c^2\n> \\]\n`)).toBe(`> \\[\n> c^2\n> \\]\n`);
	});

	it("leaves delimiters in code literal and never leaks its markers", () => {
		const source = "```\n\\[x\\]\n```\n\n\\[\ny\n\\]\n";
		const value = deserializeMarkdownBody(
			createSlateEditor({ plugins: MarkdownKit }),
			source,
		);
		expect(JSON.stringify(value)).not.toMatch(/[\uE000\uE001]/);
		expect(roundTrip(source)).toBe(source);
	});
});

describe("#1360 math delimiters the mask misses", () => {
	function texOf(source: string): string[] {
		const value = deserializeMarkdownBody(
			createSlateEditor({ plugins: MarkdownKit }),
			source,
		);
		const found: string[] = [];
		const walk = (node: unknown) => {
			if (!node || typeof node !== "object") return;
			const current = node as { texExpression?: string; children?: unknown[] };
			if (typeof current.texExpression === "string")
				found.push(current.texExpression);
			for (const child of current.children ?? []) walk(child);
		};
		for (const node of value) walk(node);
		return found;
	}

	function expectCleanTex(source: string, needle: string) {
		const tex = texOf(source);
		expect(tex.join("\n")).toContain(needle);
		expect(tex.join("\n")).not.toContain("&#123;");
		expect(tex.join("\n")).not.toContain("&lt;");
		const serialized = createSlateEditor({
			plugins: MarkdownKit,
			value: deserializeMarkdownBody(
				createSlateEditor({ plugins: MarkdownKit }),
				source,
			),
		})
			.getApi(MarkdownPlugin)
			.markdown.serialize();
		expect(serialized).not.toContain("&#123;");
	}

	it("keeps braces in a list item indented four spaces", () => {
		const source = [
			"1. 全局似然可以分解：",
			"",
			"    $$\\log p_\\theta(\\mathbf{x}) = \\sum_{b=1}^{B} \\log p_\\theta(\\mathbf{x}^b \\mid \\mathbf{x}^{<b})$$",
			"",
			"2. 下一步",
		].join("\n");
		expectCleanTex(source, "\\mathbf{x}");
		expect(texOf(source).join("\n")).toContain("^{<b}");
	});

	it("keeps braces in a formula that breaks across lines", () => {
		const source = [
			"$\\log p_\\theta(\\mathbf{x}) = \\sum_{b=1}^{B}",
			"\\log p_\\theta(\\mathbf{x}^b \\mid \\mathbf{x}^{<b})$",
		].join("\n");
		expectCleanTex(source, "\\mathbf{x}");
		expect(texOf(source).join("\n")).toContain("<b");
	});

	it("keeps braces when $$ shares its line with text and then breaks", () => {
		const source = [
			"其中：$$\\log p_\\theta(\\mathbf{x}) = \\sum_{b=1}^{B}",
			"\\log p_\\theta(\\mathbf{x}^{<b})$$",
		].join("\n");
		expectCleanTex(source, "\\mathbf{x}");
		expect(texOf(source).join("\n")).toContain("<b");
	});

	it("restores entities already written into a formula", () => {
		const source = "$$\\mathbf&#123;x&#125;^{&lt;b}$$";
		expectCleanTex(source, "\\mathbf{x}");
		expect(texOf(source).join("\n")).toContain("^{<b}");
	});
});
