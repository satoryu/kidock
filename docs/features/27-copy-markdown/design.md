# Issue #27 — Design

## Architecture Overview

```mermaid
flowchart LR
  R[api.readMarkdown] -->|source| V[Viewer state<br/>html + source]
  V --> A[article.markdown-body]
  V --> O[viewer-overlay<br/>sticky, zero height]
  O --> B[button.viewer-copy]
  O --> T[div.viewer-toast role=status]
  B -->|click| C[api.copyText source]
  C -->|copy_text #21| CB[(System clipboard)]
  C --> T
```

This is a frontend-only change. It reuses `KidockApi.copyText`, which calls the write-only `copy_text` command (#21). There is no Rust or capability change.

## Component Design

### Viewer state

The `ok` and `loading` states carry `source` (the text passed to `renderMarkdown`) next to `html`. A reload keeps both from the previous document while loading, so the button always copies what is shown (F2). Nothing is read again on click.

### Overlay (`Viewer`)

The overlay is a React-rendered `div.viewer-overlay`, placed before the `<article>` while a document is shown:

- **Placement**: `position: sticky; top: 0; height: 0; z-index: 2`.
  - Sticky against the scrolling `.pane-main`, so its children stay pinned to the visible pane without changing the pane's layout or the scroll-restore logic (#9).
  - Zero height, so it takes no space and does not cover the document. It has `pointer-events: none`; only the button re-enables pointer events.
- **`button.viewer-copy`** (`type="button"`, `aria-label`/`title` "Copy Markdown"):
  - Absolutely positioned at the overlay's top-right.
  - Shows the same two-squares icon as the code-block button, as JSX SVG.
  - Uses the theme tokens, and stays faint until hovered or focused.
- **`div.viewer-toast`** (`role="status"`):
  - Absolutely positioned. Horizontally centered with `left: 50%`.
  - Vertically, `top` is set when the toast is shown, to half of the scroller's `clientHeight`, so it lands in the middle of the *visible* pane whatever the scroll position.
  - Holds a check icon (or a cross on failure) and the text.
  - `.visible` runs a fade + scale-in transition. `@media (prefers-reduced-motion: reduce)` drops the transform and transition.
  - `pointer-events: none` throughout (F3).

### Copy flow

```ts
const [toast, setToast] = useState<{ ok: boolean; top: number; seq: number } | null>(null);
async function copyMarkdown() {
  let ok = true;
  try { await api.copyText(source); } catch { ok = false; }
  setToast({ ok, top: (scroller()?.clientHeight ?? 0) / 2, seq: n + 1 });
}
```

- A timer clears the toast after `COPY_MESSAGE_MS` (1500 ms, shared with #21's `codeCopy.ts`).
- A new click restarts the timer. The timer is cleared on unmount and when the file changes.
- `seq` restarts the animation on repeated clicks.

### What is not copied

- The source is exactly what `readMarkdown` returned. `renderMarkdown` does not modify it; it only reads it.
- Front matter, raw HTML, and Mermaid fences are copied as written (AC2). Kidock never executes them; the clipboard holds plain text.

## Data Flow

```mermaid
sequenceDiagram
  participant U as Owner
  participant V as Viewer
  participant API as KidockApi
  participant R as Rust copy_text
  U->>V: click Copy Markdown
  V->>API: copyText(source of shown document)
  API->>R: invoke("copy_text", { text })
  R-->>API: Ok / Err(Io)
  API-->>V: resolve / reject
  V->>V: show toast "Markdown copied" / "Copy failed" (1.5 s)
```

## Domain Models

None. `ViewState` gains a `source: string` field.
