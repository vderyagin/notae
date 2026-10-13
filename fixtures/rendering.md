# Notæ rendering fixture

This page exercises the browser-side enhancements. Jump to [the diagram](#diagram),
open the [nested document](linked.md#destination), or inspect the local image below.

![A local Notæ test card](sample.svg)

## Typography

Plain text with **bold**, _italic_, ~~strikethrough~~, `inline code`, and a
[remote link](https://example.com). The page deliberately has enough sections
to exercise active and visible table-of-contents states.

> A block quotation with a nested list:
>
> - first item
> - second item

<details>
<summary>Rendering notes</summary>

The drawer should have a bordered surface and a distinct summary bar.

</details>

<details>
<summary>Wide drawer</summary>

A drawer holding a wide table grows to fit it when opened, while this paragraph
keeps wrapping inside the drawer instead of stretching it.

| Identifier | Description                                                         | Owner         | Status      | Created    | Updated    | Tags                      |
| :--------- | :------------------------------------------------------------------ | :------------ | :---------- | :--------- | :--------- | :------------------------ |
| NT-003     | A deliberately long description that keeps the column from wrapping | Documentation | In progress | 2026-01-04 | 2026-09-12 | rendering, tables, layout |

</details>

## Sortable and resizable table

| Name  | Count | Language   |
| :---- | ----: | :--------- |
| gamma |   300 | Rust       |
| alpha |    10 | JavaScript |
| beta  |     2 | Python     |

The headers sort in both directions. Their right edges can be dragged or moved
with the arrow keys while the separator has focus.

## Wide table

| Identifier | Description                                                         | Owner         | Status      | Created    | Updated    | Tags                      | Notes                                                  |
| :--------- | :------------------------------------------------------------------ | :------------ | :---------- | :--------- | :--------- | :------------------------ | :----------------------------------------------------- |
| NT-001     | A deliberately long description that keeps the column from wrapping | Documentation | In progress | 2026-01-04 | 2026-09-12 | rendering, tables, layout | Tables wider than the text column use the viewer width |
| NT-002     | Short                                                               | Tooling       | Done        | 2026-02-17 | 2026-03-01 | build                     | Still centered on the text column                      |

## Highlighted code

```javascript
const documents = ["notes.md", "journal.md"];
console.log(documents.map((name) => name.toUpperCase()));
```

```python
from pathlib import Path

markdown_files = sorted(Path.cwd().rglob("*.md"))
```

## Diagram

```mermaid
flowchart LR
    Notes[Markdown notes] --> Parse[Bun Markdown]
    Parse --> Enhance{Enhance}
    Enhance -->|code| Highlight[Highlight.js]
    Enhance -->|diagram| Mermaid[Mermaid]
    Enhance -->|structure| Toc[Visible TOC]
```

## A long section heading that wraps instead of being truncated

This section provides vertical space so several headings can enter and leave
the viewport independently. The TOC uses a pale marker for every visible
heading and a stronger marker for the current section.

Lorem ipsum dolor sit amet, consectetur adipiscing elit. Integer posuere erat
a ante venenatis dapibus posuere velit aliquet. Donec ullamcorper nulla non
metus auctor fringilla. Vestibulum id ligula porta felis euismod semper.

Curabitur blandit tempus porttitor. Maecenas faucibus mollis interdum. Nullam
quis risus eget urna mollis ornare vel eu leo. Aenean lacinia bibendum nulla
sed consectetur.

### Nested section

Repeated heading names must still receive stable, unique anchors.

### Nested section

This second heading should end in a numeric suffix.

## Final section

The end of the rendering fixture.
