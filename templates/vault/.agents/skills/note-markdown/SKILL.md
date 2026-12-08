---
name: note-markdown
version: 1
description: Markdown, HTML, and KaTeX the Agentero note editor keeps. Use when writing or editing NOTES.md, concept notes, or any Markdown the note editor will round-trip.
---

# Note Markdown

Write notes the editor can open and save without changing the text. The user-facing table is the in-app page **笔记能写什么**.

## Keep

- CommonMark plus tables, task lists, and `~~strikethrough~~`.
- Fenced code. Prefer fences over a four-space indent.
- Highlight with `==text==`.
- Math: inline `$...$`, display `$$` on its own line above and below the formula. `\(...\)` and `\[...\]` are kept on save. Do not wrap ordinary prose in dollars.
- Inside math, write `{` `}` `<` as themselves. Never write `&#123;`, `&#125;`, or `&lt;` in a formula.
- Inline HTML only for `<u>`, `<mark>`, `<kbd>`, `<sub>`, `<sup>`, and `<br>`.
- Layout HTML only for `<div>`, `<center>`, `<iframe>`, and `<p align>`. Keep the tag source as written, including nested `<img>`.
- Wiki links `[[note]]` and callouts `> [!note]` or `<callout variant="...">`.
- KaTeX commands KaTeX itself ships. Use `\mathbf` / `\boldsymbol`. Do not invent `\b`-prefixed macros.

A formula may be indented under a list item, may break across lines, and may share its opening `$$` with words on the same line. Those shapes are still math.

## Leave as plain text

- MDX or JSX expressions in prose, such as `{name}`. A closed `<div>` is kept as layout HTML; do not put script in its attributes.
- Any tag not listed above (`<Constraints>`, `<x>`, …). Write it as text. Do not escape it to `\<x>`.
- HTML comments. They stay in the file; do not strip them.

## What a save rewrites

The editor normalizes these on save. Do not rely on the original spelling:

- indented code blocks become fences
- `---` becomes `***`
- Setext headings become `#` headings
- a single-line `$$...$$` that occupies its own line becomes a fenced display block
