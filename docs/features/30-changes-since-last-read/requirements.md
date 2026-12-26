# Issue #30 — Requirements: Show what changed since the last read

## Problem Statement

The owner polishes a document with an agent one point at a time. The owner points out one spot, the agent updates the file, and the owner checks the result.

Kidock re-renders the updated file but does not show what changed. The owner reads the whole document again on every round.

## Requirements

### Functional

- **F1 — Last-read version**: Kidock stores the text of the version that the owner last read, for each file.
  - The first time a file is opened, the version on screen becomes the last-read version. Nothing is marked.
  - The last-read version survives a restart.
- **F2 — Marks**: when the open document differs from its last-read version, every added or modified block has a mark in the left margin. A block is a paragraph, a heading, a list item, a table row, a code block, a diagram, or another top-level element.
- **F3 — Deletions**: where blocks were removed and nothing replaced them, a small marker shows that something was removed. The removed text is not shown.
- **F4 — Change bar**: a bar at the top right of the preview shows the number of changes and has buttons for the previous change, the next change, and "Mark as seen". Neighboring changed blocks count as one change. There is no bar when nothing changed.
- **F5 — Advancing the last-read version**: only "Mark as seen" replaces an existing last-read version.
  - The version on screen becomes the last-read version, and the marks disappear.
  - Opening the file, switching files, losing window focus, "Mark all as read", and a re-render do **not** advance it. Several saves therefore add up to one set of changes.
- **F6 — Live updates**: when the open file changes on disk, the marks are recomputed against the same last-read version. The scroll position is kept, as in #9.
- **F7 — Mostly rewritten**: when at least 80% of the blocks changed, and at least 5 blocks changed, the bar says "Mostly rewritten". There are no marks and no previous and next buttons. "Mark as seen" still works.
- **F8 — Deleted files**: when Kidock detects that a file was deleted, it deletes the stored version. A renamed file starts again as in F1.

### Non-Functional

- **N1 — Read-only**: Kidock never writes to the displayed files. The stored versions live in Kidock's own database.
- **N2 — Security**: stored text is untrusted. It goes through the same renderer and sanitizer as the document, and it is never inserted into the page.
- **N3 — Size**: a version larger than 2 MiB is not stored. Such a file opens as it does today, without marks.
- **N4 — Performance**: a file with no changes costs one extra IPC call. The second render happens only when the text differs.
- **N5 — Accessibility**: the bar uses real buttons with accessible names, and the count is announced through `role="status"`. Marks do not depend on color alone.

## Constraints

- No line-by-line or word-by-word diff, and no view of the old text.
- No message to an agent from Kidock.
- Marks compare rendered blocks. A source edit that renders the same, such as re-wrapped lines, is not a change.
- An image whose file changed under the same path is not a change.
- A file that was read before this feature shipped has no stored version. Its first open follows F1.

## Acceptance Criteria

- **AC1**: Open a file, let an agent change one paragraph, and see a mark on that paragraph only.
- **AC2**: Three saves that change three different places give three changes, whether or not Kidock has focus.
- **AC3**: "Next" and "Previous" scroll to each change and wrap at the ends.
- **AC4**: "Mark as seen" clears the marks. After the next update, only the new changes are marked.
- **AC5**: Without "Mark as seen", the marks are still there after the owner opens another file and returns, and after a restart.
- **AC6**: Changing one item in a long list, or one row in a table, marks only that item or row.
- **AC7**: Removing a paragraph shows a removal marker at its position.
- **AC8**: A rewritten document shows "Mostly rewritten" and no marks.
- **AC9**: Deleting a file or removing its project deletes the stored text.

## User Stories

- As the owner, after an agent acts on my feedback, I read only the blocks that changed and give the next piece of feedback.
- As the owner, I look at one of five changes, ask for a fix, and still find the other four marked afterwards.
