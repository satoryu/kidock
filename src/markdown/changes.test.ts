import { describe, expect, it, vi } from "vitest";
import { blocksOf, clearMarks, compare, mark, type Changes } from "./changes";
import { addCopyButtons } from "./codeCopy";
import { renderDiagrams } from "./mermaid";
import { renderMarkdown } from "./render";

vi.mock("mermaid", () => ({
  default: { initialize: () => {}, render: async () => ({ svg: "<svg><text>drawn</text></svg>" }) },
}));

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

  it("calls a very large reordering rewritten instead of blocking the UI", () => {
    const page = (order: number[]) => {
      const root = document.createElement("div");
      for (const n of order) root.append(Object.assign(document.createElement("p"), { textContent: `line ${n}` }));
      return root;
    };
    // Swapping the halves changes 50% of the blocks, so the 80% rule does not apply.
    const order = Array.from({ length: 5200 }, (_, i) => i);
    const swapped = [...order.slice(2600), ...order.slice(0, 2600)];
    expect(compare(page(order), page(swapped))).toEqual({ status: "rewritten" });
  });

  it("does not call a document rewritten when most of it was only removed", async () => {
    expect(await diff(paragraphs(20, 0), "old 0\n\nold 19")).toEqual(['removed before "old 19"']);
  });
});

describe("mark", () => {
  /** Marks the change from `before` to `after`, as the Viewer does. */
  async function marked(before: string, after: string) {
    const article = document.createElement("article");
    article.innerHTML = await renderMarkdown(after);
    const changes = compare(await parse(before), article);
    return { article, targets: changes.status === "some" ? mark(changes.changes) : [] };
  }
  const labels = (root: Element, selector: string) => [...root.querySelectorAll(selector)].map(label);

  it("marks changed paragraphs and items, and returns one target per change", async () => {
    const { article, targets } = await marked("a\n\nb\n\nc\n\n- x\n  - y", "A\n\nB\n\nc\n\n- x\n  - Y");
    expect(labels(article, ".change-mark")).toEqual(["A", "B", "Y"]);
    expect(targets.map((t) => label(t.el))).toEqual(["A", "Y"]);
  });

  it("marks a table row on its first cell", async () => {
    const table = (x: string) => `| h | i |\n|---|---|\n| 1 | ${x} |\n| 3 | 4 |`;
    const { article } = await marked(table("2"), table("20"));
    expect(labels(article, ".change-mark")).toEqual(["1"]);
    expect(article.querySelector(".change-mark")?.tagName).toBe("TD");
  });

  it("marks the block next to a removal", async () => {
    const middle = await marked("a\n\nx\n\nb", "a\n\nb");
    expect(labels(middle.article, ".change-removed-before")).toEqual(["b"]);
    const end = await marked("a\n\nb\n\nx", "a\n\nb");
    expect(labels(end.article, ".change-removed-after")).toEqual(["b"]);
    expect(middle.article.querySelector(".change-mark")).toBeNull();
  });

  it("shows a removal at the edge of a table outside it, because a table clips", async () => {
    const table = "| h |\n|---|\n| r |";
    for (const [before, side] of [[`x\n\n${table}`, "before"], [`${table}\n\nx`, "after"]]) {
      const { article, targets } = await marked(before, table);
      const host = article.querySelector(`.change-removed-${side}`);
      expect(host).toBe(targets[0].el);
      expect(host?.querySelector(":scope > table")).not.toBeNull();
    }
    const inside = await marked("| h |\n|---|\n| x |\n| r |", table);
    expect(inside.targets[0].el.tagName).toBe("TD");
  });

  it("keeps the mark and the target when a code block or a diagram is replaced", async () => {
    const doc = (n: number) => `\`\`\`js\nf(${n})\n\`\`\`\n\ntext\n\n\`\`\`mermaid\ngraph TD; A-->B${n}\n\`\`\``;
    const { article, targets } = await marked(doc(1), doc(2));
    addCopyButtons(article);
    await renderDiagrams(article, { dark: false, isCurrent: () => true });
    const [code, diagram] = article.querySelectorAll(".change-mark");
    expect(code.querySelector("pre.shiki")).not.toBeNull();
    expect(diagram.querySelector("figure.mermaid")).not.toBeNull();
    expect(targets.map((t) => t.el)).toEqual([code, diagram]);
  });

  it("wraps a code block once when blocks were removed on both sides of it", async () => {
    const { article, targets } = await marked("x\n\n```\ncode\n```\n\ny", "```\ncode\n```");
    expect(targets).toHaveLength(2);
    expect(targets[0].el).toBe(targets[1].el);
    expect(targets[0].el).toHaveClass("change-removed-before", "change-removed-after");
    expect(article.children).toHaveLength(1);
  });

  it("clears every mark and keeps the content", async () => {
    const { article } = await marked("a\n\nx\n\n```\n1\n```", "a\n\n```\n2\n```\n\nb");
    expect(article.querySelector(".change-mark")).not.toBeNull();
    clearMarks(article);
    expect(article.querySelector("[class*=change-mark], [class*=change-removed]")).toBeNull();
    expect(blocksOf(article).map((b) => label(b.el))).toEqual(["a", "2", "b"]);

    const emptied = await marked("a", "");
    expect(emptied.article).toHaveClass("change-removed-before");
    clearMarks(emptied.article);
    expect(emptied.article).not.toHaveClass("change-removed-before");
  });
});
