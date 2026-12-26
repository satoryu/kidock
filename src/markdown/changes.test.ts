import { describe, expect, it } from "vitest";
import { blocksOf, compare, type Changes } from "./changes";
import { renderMarkdown } from "./render";

const parse = async (src: string) =>
  new DOMParser().parseFromString(await renderMarkdown(src), "text/html").body;

/** Text of an element without its nested lists, to name blocks in assertions. */
function label(el: Element): string {
  const copy = el.cloneNode(true) as Element;
  for (const list of copy.querySelectorAll("li ul, li ol, :scope > ul, :scope > ol")) list.remove();
  return (copy.textContent ?? "").replace(/\s+/g, " ").trim();
}

const summary = (changes: Changes) =>
  changes.status === "some"
    ? changes.changes.map((c) =>
        c.kind === "changed" ? c.els.map(label) : `removed ${c.side} "${label(c.near)}"`,
      )
    : changes.status;

const diff = async (before: string, after: string) => summary(compare(await parse(before), await parse(after)));

describe("blocksOf", () => {
  it("splits lists, tables, and quotes into items, rows, and paragraphs", async () => {
    const root = await parse(
      "# T\n\ntext\n\n- a\n  - a1\n- b\n\n> q1\n>\n> q2\n\n| h |\n|---|\n| r1 |\n| r2 |\n\n```\ncode\n```",
    );
    expect(blocksOf(root).map((b) => [b.el.tagName, label(b.el)])).toEqual([
      ["H1", "T"],
      ["P", "text"],
      ["LI", "a"],
      ["LI", "a1"],
      ["LI", "b"],
      ["P", "q1"],
      ["P", "q2"],
      ["TR", "h"],
      ["TR", "r1"],
      ["TR", "r2"],
      ["PRE", "code"],
    ]);
  });
});

describe("compare", () => {
  it("finds a changed paragraph and nothing else", async () => {
    expect(await diff("# T\n\none\n\ntwo\n\nthree", "# T\n\none\n\nTWO\n\nthree")).toEqual([["TWO"]]);
  });

  it("reports no change for the same document", async () => {
    const doc = "# T\n\n- a\n- b\n\n| h |\n|---|\n| r |";
    expect(await diff(doc, doc)).toBe("none");
    expect(await diff("", "")).toBe("none");
  });

  it("counts neighboring changed blocks as one change, and separate ones apart", async () => {
    expect(await diff("a\n\nb\n\nc\n\nd\n\ne", "A\n\nB\n\nc\n\nd\n\nE")).toEqual([["A", "B"], ["E"]]);
  });

  it("finds an added block", async () => {
    expect(await diff("a\n\nb", "a\n\nnew\n\nb")).toEqual([["new"]]);
  });

  it("finds one changed item in a list", async () => {
    expect(await diff("- a\n- b\n- c", "- a\n- B\n- c")).toEqual([["B"]]);
  });

  it("tells a list item from its nested items", async () => {
    expect(await diff("- a\n  - a1\n  - a2\n- b", "- a\n  - a1\n  - A2\n- b")).toEqual([["A2"]]);
    expect(await diff("- a\n  - a1\n- b", "- A\n  - a1\n- b")).toEqual([["A"]]);
    // A first nested item leaves its parent alone.
    expect(await diff("- a\n- b", "- a\n  - a1\n- b")).toEqual([["a1"]]);
  });

  it("marks only the edited item when the edit makes the whole list loose", async () => {
    expect(await diff("- a\n- b\n- c", "- a\n- b\n\n  more\n- c")).toEqual([["b more"]]);
  });

  it("finds one changed row in a table", async () => {
    const table = (x: string) => `| h | i |\n|---|---|\n| 1 | 2 |\n| 3 | ${x} |\n| 5 | 6 |`;
    expect(await diff(table("4"), table("40"))).toEqual([["3 40"]]);
  });

  it("finds changed code, including whitespace inside it", async () => {
    expect(await diff("```ts\nlet a = 1;\n```", "```ts\nlet a = 2;\n```")).toEqual([["let a = 2;"]]);
    expect(await diff("```\na b\n```", "```\na  b\n```")).toEqual([["a b"]]);
    expect(await diff("<pre>x</pre>", "<pre>  x</pre>")).toEqual([["x"]]);
  });

  it("finds a changed link target and a ticked checkbox", async () => {
    expect(await diff("[l](https://a.example)", "[l](https://b.example)")).toEqual([["l"]]);
    expect(await diff("- [ ] a\n- [ ] b", "- [ ] a\n- [x] b")).toEqual([["b"]]);
  });

  it("finds text that became a quote or another kind of list", async () => {
    expect(await diff("a\n\nb", "a\n\n> b")).toEqual([["b"]]);
    expect(await diff("a\n\n- b", "a\n\n1. b")).toEqual([["b"]]);
  });

  it("finds changed text outside any element", async () => {
    // The sanitizer keeps the text of a dropped tag; it lands directly in its parent.
    expect(await diff("<form>one</form>\n\nb", "<form>two</form>\n\nb")).toEqual([["two"]]);
    expect(await diff("<blockquote>one</blockquote>", "<blockquote>two</blockquote>")).toEqual([["two"]]);
  });

  it("ignores re-wrapped text", async () => {
    expect(await diff("one two\nthree four", "one\ntwo three\nfour")).toBe("none");
    expect(await diff("- one two\n- b", "- one\n  two\n- b")).toBe("none");
  });

  it("ignores heading ids that shift when an equal heading is added", async () => {
    expect(await diff("## Other\n\n## Notes\n\na", "## Notes\n\nnew\n\n## Other\n\n## Notes\n\na")).toEqual([
      ["Notes", "new"],
    ]);
  });

  it("reports where blocks were removed: at the start, in the middle, and at the end", async () => {
    expect(await diff("x\n\na\n\nb", "a\n\nb")).toEqual(['removed before "a"']);
    expect(await diff("a\n\nx\n\ny\n\nb", "a\n\nb")).toEqual(['removed before "b"']);
    expect(await diff("a\n\nb\n\nx", "a\n\nb")).toEqual(['removed after "b"']);
    expect(await diff("- a\n- x\n- b", "- a\n- b")).toEqual(['removed before "b"']);
  });

  it("reports a removal in a document that became empty", async () => {
    const after = await parse("");
    expect(compare(await parse("a"), after)).toEqual({
      status: "some",
      changes: [{ kind: "removed", near: after, side: "before" }],
    });
  });

  const paragraphs = (n: number, changed: number) =>
    Array.from({ length: n }, (_, i) => (i < changed ? `new ${i}` : `old ${i}`)).join("\n\n");

  it("calls a document rewritten from 80% changed blocks", async () => {
    expect(await diff(paragraphs(10, 0), paragraphs(10, 8))).toBe("rewritten");
    expect(await diff(paragraphs(10, 0), paragraphs(10, 7))).toHaveLength(1);
  });

  it("calls a document rewritten only from 5 changed blocks", async () => {
    expect(await diff(paragraphs(5, 0), paragraphs(5, 5))).toBe("rewritten");
    expect(await diff(paragraphs(4, 0), paragraphs(4, 4))).toHaveLength(1);
  });

  it("does not call a document rewritten when most of it was only removed", async () => {
    expect(await diff(paragraphs(20, 0), "old 0\n\nold 19")).toEqual(['removed before "old 19"']);
  });
});
