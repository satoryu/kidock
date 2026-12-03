# Issue #27 — Requirements: Copy the open file's Markdown source

## Problem Statement

A typical flow:
1. An agent's report arrives in the Inbox.
2. The owner reads it in Kidock.
3. The owner pastes its Markdown somewhere else: a chat, an issue, a PR description, or another agent's prompt.

Today the owner has to find the file in Finder or Explorer, open it in an editor, select everything, and copy. Copying from the rendered preview gives formatted text, not Markdown.

## Requirements

### Functional

- **F1 — Button**: while a document is shown, the preview area has a copy button with a copy icon in its **top-right corner**.
  - The button stays at the top-right of the visible pane while the document scrolls.
  - There is no button when no file is open or when the file failed to load.
- **F2 — Copy**: clicking the button writes the document's **Markdown source** to the system clipboard. That means the file's text exactly as Kidock read it to render the current view: no rendered HTML, no changes to line endings or the trailing newline.
  - While a changed file is reloading (#9), the previous version stays on screen, and the button copies the version that is shown.
- **F3 — Feedback effect**: right after the click, a confirmation appears **around the center of the visible preview area**, in front of the document.
  - It shows a check icon and "Markdown copied". On failure it shows "Copy failed", styled as an error.
  - It fades and scales in, stays about 1.5 s, then fades out. With `prefers-reduced-motion`, it appears and disappears without the motion.
  - Clicking again while it is shown restarts its timer.
  - It never blocks clicks or scrolling on the document underneath.
- **F4 — Accessibility**:
  - The button is a real `<button>` with the accessible name "Copy Markdown", reachable with Tab.
  - The confirmation is announced through `role="status"`.
- **F5 — Read-only**: copying never touches the file, never re-reads it from disk, and never marks anything read or unread.

### Non-Functional

- **N1 — Security**: copying goes through the existing write-only `copy_text` command (#21). There is no new permission and no Rust change. The button and the effect are React elements, outside the sanitized document HTML.
- **N2 — Performance**: the source is already in memory from rendering, so a click costs one IPC call. Large files (several MB) copy without freezing the UI.

## Constraints

- The UI is in English, like the rest of Kidock.
- A keyboard shortcut and copying the rendered rich text are out of scope.

## Acceptance Criteria

- **AC1**: With a file open, a copy button is visible at the top-right of the preview pane, and it is still there after scrolling to the bottom of a long file.
- **AC2**: Clicking it puts the file's exact Markdown source on the clipboard, including front matter, raw HTML, Mermaid fences, and CRLF line endings. It also shows "Markdown copied" around the middle of the visible pane, which then disappears.
- **AC3**: If the copy fails, "Copy failed" is shown instead.
- **AC4**: After the open file changes on disk and re-renders, the button copies the new content.
- **AC5**: There is no button on the placeholder or on the error view.

## User Stories

- As the owner, after reading an agent's report in Kidock, I copy its Markdown in one click and paste it into a chat or another agent's prompt.
