# Issue #30 — Tasks

Complete in order, with TDD. Each numbered task ends with its tests green and a commit.

## 1. Backend

- [x] 1.1 Store: migration v5, `last_read`, `set_last_read`. Tests: round trip, upsert, cascade on project removal, upgrade from v4.
- [x] 1.2 `record_changes` deletes the stored text on `Deleted`. Tests: deleted, updated keeps it.
- [x] 1.3 Commands `last_read` and `set_last_read` with the 2 MiB limit. Tests in `commands` and `tests/ipc.rs`.

## 2. Frontend

- [x] 2.1 `KidockApi`, `tauriApi`, `mockApi`, with tests.
- [x] 2.2 Add `diff`. `changes.ts`: `blocksOf` and `compare`. Tests: paragraph, list item, nested list, table row, code, link target, checkbox, re-wrapped text, duplicate headings, removal at the start, middle, and end, rewritten.
- [x] 2.3 `mark` and `clearMarks`, including changed code blocks and diagrams.
- [x] 2.4 `Viewer`: load, first open, live update, "Mark as seen", a newer load in flight, failures.
- [x] 2.5 `ChangeBar`: count, previous and next with wrap, rewritten.
- [x] 2.6 Styles: margin marks, removal marker, bar, dark theme, narrow pane, reduced motion.

## 3. Verification and docs

- [x] 3.1 All checks pass (Rust, frontend, typecheck).
- [x] 3.2 Browser check with the mock: AC1 to AC8, light and dark, and the time to open a large changed document. → Headless Chrome, all pass. A document of 3,000 blocks (0.9 MB) opens in 508 ms unchanged and 596 ms with 60 changes, including 300 ms of mock latency.
- [x] 3.3 Real app on macOS: atomic save, three saves in a row, restart, delete, project removal. → All pass in a debug build with its own identifier. This check found that a table cut off the marker of a removal next to it, which is fixed.
- [x] 3.4 README (feature and privacy) and `CLAUDE.md`.
- [ ] 3.5 PR with the `enhancement` label and a Test Plan, self-review, merge through the CI gate, record on #30.
