---
title: Spike corpus
tags: [rewrite, editor]
created: 2026-11-11
---

# Heading one

A paragraph with a [[Wiki page]] link, an aliased [[target page|shown label]],
an ==important highlight==, and a %%hidden comment%% inline.
It has **bold**, *italic*, ~~strike~~, `code`, and a [link](https://example.com).

Setext heading
--------------

%%
A block comment.

It spans a blank line and holds a [[link]].
%%

- first item
- second item with `code`
  - nested item
    - deeper item
  - nested again
- [ ] open task
- [x] done task
  continuation line of the done task

1. one
2. two
   1. two point one
3. three

> A quote with **bold**
> over two lines.
>
> And a second paragraph.

> [!note] A callout
> Callout body text.

| Column A | Column B |
|----------|:--------:|
| a1       | b1       |
| [[x|y]]  | `c|d`    |

```rust
fn main() {
    println!("[[not a link]] ==not highlight==");
}
```

    indented code block

---

<div class="raw">
HTML block
</div>

Text with a footnote[^1] and trailing spaces for a hard break  
next line.

[^1]: The footnote.

[ref]: https://example.com/reference "Reference definition"
