---
name: latex-check-chat
description: Write LaTeX math that renders in replies and documents on claude.ai and in Cowork (not Claude Code). Use whenever a reply or a markdown document there will contain math in $...$ or $$...$$.
allowed-tools: Bash(node *) PowerShell(node *)
license: MIT
---

# Math that renders in Claude's chat

Claude's chat renders almost any `$...$` as math. What goes wrong is invalid TeX, which shows as an
error or with a command spelled out literally, and a few layout mistakes. For the rest of this
session, follow these rules in every reply that contains math.
Markdown files you create that contain math follow them too, plus those in "Documents" below.

## Rules

- Write all math in LaTeX, even single letters, numbers and short expressions: `$\textstyle x$`,
  `$\textstyle 3$`, `$\textstyle n + 1$`, `$\textstyle \eta \colon X \to Y$`. Don't write math
  in plain text or Unicode symbols, such as η: X → Y or x², even when it's short.
- Start every inline formula with `\textstyle `, as in `$\textstyle x^{2} + 1$`. It changes
  nothing visible, and it makes the formula render in stricter viewers too, such as Claude Code's.
- Put each `$$...$$` on lines of its own, never mid-sentence.
- Keep each `$...$` on one line.
- Don't escape brackets in text: write [a, b], not `\[a, b\]`, which shows as a broken formula.
- Use only commands KaTeX knows; give every command all its arguments, and balance braces.

## Writing a reply

Write the reply directly, by the rules above; nothing checks it after it's sent. If the user
says a formula didn't render, rewrite it by the rules, or with a command KaTeX supports.

## Documents

A markdown file you create may also be opened in other viewers, such as Claude Code's, which only
treats a span as math when it looks like a formula, and other editors and sites. Write it by the
rules above, and also:
- Don't put punctuation after a closing `$$`; it goes inside the display. Never use `\(...\)` or `\[...\]`.
- Keep inline formulas short, and don't end one with an operator or a comma. A long one goes in a
  `$$` display.
- No run of four or more letters outside braces: `$\textstyle G \to UFUG$` stays text. Space them,
  `U F U G`, or put them in a command's braces, `\mathrm{UFUG}`.
- Write a hash sign as `\char35`, not `\#`, and row breaks as `\cr`, not `\\`.
- Put a space before each opening `$`, and a space, hyphen or `.,;:!?)` after each closing `$`.
- Never put `*` inside `$...$`, where markdown can pair it with `**bold**` markers: write `\ast`.
  Near bold or italics, put each `_` right after a letter or digit: `x_{i}^{2}`, not `x^{2}_{i}`.
- Write named commands instead of escaped punctuation, which some viewers strip: `\lbrace a \rbrace`
  for `\{a\}`, `\Vert` for `\|`, and `\thinspace`, `\medspace`, `\thickspace`, `\negthinspace` for
  `\,`, `\:`, `\;`, `\!` (so `$2\thinspace x$`, not `$2\,x$`).
- In a table, write `\vert` instead of `|` inside formulas: a `|` can end the cell.
- Keep math out of headings.

Check it with `node ${CLAUDE_SKILL_DIR}/scripts/lint.mjs --fix --doc <file>`. `--fix` rewrites inline
formulas into forms those viewers render where it can (mostly by putting `\textstyle `, which
changes nothing visible, in front) and saves the file. Fix what it still flags by these rules.

Don't mention the check or these rules in replies unless the user asks.
