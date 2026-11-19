# Weekly review with *inline* `code` and a [link](https://example.com)

Plain paragraph with **bold**, *italic*, ***bold italic***, ~~strikethrough~~, `inline code`, <u>underlined</u>, <font color="#c2410c">orange text</font>, and a [note reference](aq://note/42). Bold **with *nested italic* inside** and a <u><font color="teal">coloured underline</font></u>.

## Second level heading with **bold** and <u>underline</u>

A long paragraph to check word wrapping at phone width. Aquamarine keeps notes as Markdown files in the workspace folder so they stay readable in any editor, and the read view renders them with Slint elements instead of a web view.

### Right-to-left and emoji

مرحبا بالعالم، هذه **ملاحظة** باللغة العربية مع *تأكيد* ورابط [هنا](aq://note/7).

שלום עולם, זו **הערה** בעברית עם `קוד` ו־~~מחיקה~~.

Mixed direction: the word שלום sits inside English, and English sits inside العربية here.

Emoji: 🎉 party, 👩🏽‍💻 technologist (ZWJ with skin tone), 🇳🇿 flag, ❤️ heart, and **bold 🔥 emoji**.

> A block quote with **bold** and a [link](https://slint.dev).
> Second line of the same quote paragraph.
>
> > Nested quote with *italics* and `code`.

```rust
fn main() {
    println!("code block, monospace, no wrapping: a long line that should run past the edge on a phone");
}
```

![Aquamarine icon](public/icon.png)

| Column | Inline styles | Notes |
| --- | --- | --- |
| **Bold** | *italic* and `code` | [link](aq://note/1) |
| ~~old~~ | <font color="crimson">red</font> | <u>under</u> |
| مرحبا | 🎉 emoji | long cell text that has to wrap inside a narrow column |

- Unordered item with **bold**
- Second item
  - Nested item with `code`
1. Ordered one
2. Ordered two

- [ ] Task list item (not supported by StyledText)
- [x] Done task

---

Paragraph with an inline image ![icon](public/icon.png) and <sup>superscript</sup>, which StyledText rejects.

Line one of a paragraph
line two after a soft break.
