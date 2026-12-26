# Issue #30 — Design

## Architecture Overview

```mermaid
flowchart LR
  subgraph Rust
    CMD[last_read / set_last_read] --> ST[(last_read table)]
    SINK[record_changes: Deleted] -->|delete row| ST
  end
  subgraph Frontend
    V[Viewer] -->|readMarkdown, lastRead, setLastRead| CMD
    V --> R[renderMarkdown]
    R --> B[changes.ts: blocks and diff]
    B --> M[marks on the article]
    B --> BAR[ChangeBar]
  end
```

Rust stores the text and knows nothing about blocks. The frontend compares, because blocks exist only after rendering.

## Decision: when the last-read version advances

This decision shapes the experience the most.

| Option | Cost to the owner | What goes wrong |
|---|---|---|
| On every re-render while focused | None | Three quick saves leave only the last one marked. |
| When Kidock loses focus or another file opens | None | The owner sees five changes, asks about the first, and the other four lose their marks. Following a link and returning also clears them. |
| **Only on "Mark as seen"** (chosen) | One click per round | Marks pile up if the owner never clicks. |

The automatic options fail by hiding changes that the owner has not checked. The chosen option fails by showing too many. The second failure is visible and takes one click to fix.

The Inbox keeps its own rule. Opening a file still marks its item read (#7).

## Component Design

### Storage (`infra::store`)

Migration v5:

```sql
CREATE TABLE last_read (
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  rel_path   TEXT    NOT NULL,
  content    TEXT    NOT NULL,
  PRIMARY KEY (project_id, rel_path)
);
```

- `last_read(project, rel) -> Option<String>` and `set_last_read(project, rel, content)`, which is an upsert.
- `record_changes` deletes the row for a `Deleted` change in its existing transaction (F8).
- Files that become excluded later keep their row until the project is removed.

### Commands

| Command | Arguments | Result |
|---|---|---|
| `last_read` | `projectId`, `rel` | `string \| null` |
| `set_last_read` | `projectId`, `rel`, `content` | `boolean`, `false` when `content` is over 2 MiB |

The frontend sends the text back because the version on screen may no longer be the one on disk. When `set_last_read` refuses a text, it also deletes the existing row, so an old version never stays behind.

`read_markdown` does not change and has no side effects.

### Comparing (`src/markdown/changes.ts`, new)

```ts
/** One unit of comparison: an element and what it renders to. */
type Block = { el: Element; key: string };

type Change =
  | { kind: "changed"; els: Element[] }                // added or modified, contiguous
  | { kind: "removed"; near: Element; side: "before" | "after" };

type Changes =
  | { status: "none" }
  | { status: "some"; changes: Change[] }
  | { status: "rewritten" };

function blocksOf(root: Element): Block[];
function compare(before: Element, after: Element): Changes;
/** Where to scroll for one change. */
type Target = { el: Element; align: "start" | "end" };

function mark(changes: Change[]): Target[];
function clearMarks(root: Element): void;
```

- `blocksOf` walks the children of the article. It descends into `ul`, `ol`, `table`, and `blockquote`, so list items and rows are separate blocks. An item's key leaves out its nested lists, which are blocks of their own.
- `key` is the element's HTML without heading `id`s, with whitespace collapsed outside `pre`. Keys therefore see changed links, formatting, and checkboxes, and ignore re-wrapped lines.
- A key starts with the containers around the block, so text that became a quote or a numbered item is a change.
- An item's key leaves out the `p` around its first paragraph. One blank line in a list makes markdown-it wrap every item in a `p`, and AC6 asks for a mark on the edited item only.
- Raw HTML can leave text directly in a container. `blocksOf` wraps it in a `span`, so a change there is not missed.
- `compare` runs `diffArrays` from the `diff` package (9.0.0, BSD-3-Clause, bundled types, no dependencies) on the two key lists. It first drops keys that only one side has. They cannot match, and the diff takes quadratic time in the number of differences.
- "Rewritten" (F7) counts the added and modified blocks against the blocks on screen. A document that only lost blocks shows removal markers instead.
- A document whose shared blocks moved around by more than 5,000 insertions and deletions is also "rewritten". Without this limit, reversing a table of 10,000 rows blocked the UI for about 9 s.
- A removed run next to an added run is one `changed`. A removed run alone is `removed`.

The last-read HTML is parsed with `DOMParser` into a separate document, which runs no scripts and loads no images. It is never inserted (N2). Marks are set with DOM APIs on the live article after sanitization, as `codeCopy.ts` does.

### Order of work on the live article

`compare` must run before `addCopyButtons` and `renderDiagrams`, because both replace elements. A changed `pre` is wrapped in `div.change-block` and the wrapper carries the mark. The mark then survives when a diagram replaces its `pre`. An `hr` or an image is wrapped too, because it cannot show a mark itself. A table row shows its mark on the first cell. A removal at the top or bottom edge of a table is shown on a wrapper around the table, which clips its own content.

`mark` returns one scroll target per change. The bar uses these references: a changed `pre` may be gone by the time the owner clicks "Next", and a selector could match a class that the document brought along.

### `Viewer`

- The load effect calls `readMarkdown`, then `lastRead`. It renders the last-read text only when that text differs.
- When `lastRead` is `null`, it calls `setLastRead` after the document is on screen.
- The `ok` view state gains `before: string | null`, the last-read HTML.
- "Mark as seen" calls `setLastRead` with the shown `source`, then clears the marks. If a newer load is in flight, or finished before the save did, the Viewer loads again, so it compares with the new last-read version. If saving fails, the marks stay.
- If `lastRead` fails, the document still opens, without marks. Nothing is stored then, because the current version would replace one that the owner has not checked against.
- Saves run one after another, and a load waits for them before it calls `lastRead`. Commands run on a thread pool, so an update right after the first open could otherwise find no last-read version and become the first one itself.
- The article gets a new React `key` for every load. React keeps the DOM when the HTML is the same, and by then copy buttons and diagrams have replaced blocks in it.
- Mark classes that the document itself contains are removed after comparing.

### `ChangeBar` (new)

A React component in `.viewer-overlay`, to the left of the copy button. It shows "3 changes", or "2 of 3" after a jump, with buttons named "Previous change", "Next change", and "Mark as seen". Opening a file stays at the top and does not jump. In a narrow pane "Mark as seen" shows as a check icon with the same name.

### Mock API

`mockApi` implements both methods with a `Map`, the 2 MiB limit, and deletion in `emitChanges`.

## Data Flow

```mermaid
sequenceDiagram
  participant A as Agent
  participant V as Viewer
  participant B as Backend
  V->>B: readMarkdown, lastRead (null)
  V->>B: setLastRead(v1)
  A->>A: saves v2, then v3
  V->>B: readMarkdown (v3), lastRead (v1)
  V->>V: compare v1 with v3, mark
  Note over V: the owner steps through the changes
  V->>B: "Mark as seen": setLastRead(v3)
  V->>V: clear marks
```

## Domain Models

- Rust: no new domain type. The size limit is a constant next to the command.
- TypeScript: `Block`, `Change`, and `Changes`, as above. `Changes` is a union, so "rewritten, with marks" cannot be expressed.

## Alternatives not chosen

- **Compare the Markdown source.** Source lines do not map to list items and rows, and re-wrapped text looks changed.
- **Compare in Rust.** It needs a second Markdown parser that agrees with markdown-it.
- **Store a hash per block.** It avoids keeping the text, but any change to rendering would invalidate every stored version.

## Privacy

The database holds a plain-text copy of each file that was opened. It sits in the user's app data folder with that folder's permissions. The README says so.
