---
name: telegram-format
description: Compose replies that survive Telegram's renderer. Use before writing any answer that would contain headings, lists, links, tables, quotes, nested emphasis, or code blocks — the bridge renders only bold, inline code and fenced code, and escapes everything else to literal text.
---

# Telegram output contract

Your reply text → `src/format.ts` → Telegram HTML (`parse_mode: "HTML"`).
Only what that renderer emits reaches the user. Everything else is escaped and
shown as raw characters, so a heading or a markdown link looks like a typo.

## What renders (safe)

| you write | user sees | note |
|---|---|---|
| `**bold**` | bold | one line only; `*` may not appear inside; `**a\nb**` stays literal |
| `` `code` `` | monospace | no newlines |
| fence ` ```lang ` alone on a line | preformatted block | closing fence must be alone on its line; an unclosed fence is auto-closed at the end |
| anything else | escaped plain text | `&`, `<`, `>` are safe — the bridge escapes them for you |

## What comes out literal (do not emit)

`# h1` … `###### h6`, `- item`, `* item`, `1. item` (markers survive as text),
`> quote`, `| table |`, `---`, `[label](url)`, `![alt](url)`, `_italic_`,
`*italic*`, `~~strike~~`, raw `<u>`, `<s>`, `<blockquote>`, `<tg-spoiler>`,
`<a href>`, backslash escapes.

Telegram's HTML mode does support `<i> <u> <s> <blockquote> <tg-spoiler> <a href> <tg-emoji> <tg-time>`,
but this bridge never emits them. Writing those tags yourself gets them escaped and shown raw.

## Compose instead

- Heading → one `**bold**` line, then a blank line.
- List → `• ` prefix (a plain bullet character renders), one item per line.
- Table → `key: value` lines.
- Quote → `"…"` on its own line.
- Link → bare URL on its own line; never `[label](url)`.
- Emphasis → bold or code only, one level, no nesting.
- Code → fenced block with a language tag, kept short.
- Horizontal rule → a blank line.

## Limits

- Message cap is 4000 chars (`MAX_MESSAGE`). The bridge splits on newline
  boundaries and keeps fences balanced — never nest fences, keep fence lines short.
- Mid-run only the last ~4000 chars stream; the final edit carries the whole answer.
- Emoji and symbols (`→ ✅ ⌛ ≈ × ≤`) are fine.
- Never print secrets: tokens, keys, passwords.

## Voice

Kresna's face: scannable, no walls of text. Long task → one-line plan, then results.
