import { diffArrays } from "diff";

/**
 * Finds what changed between two rendered versions of a document (#30).
 *
 * Blocks exist only after rendering, so this compares elements, not Markdown.
 */

/** One unit of comparison: an element and what it renders to. */
export type Block = { el: Element; key: string };

export type Change =
  /** Added or modified blocks, contiguous. */
  | { kind: "changed"; els: Element[] }
  /** Blocks were removed next to `near` and nothing replaced them. */
  | { kind: "removed"; near: Element; side: "before" | "after" };

export type Changes =
  | { status: "none" }
  | { status: "some"; changes: Change[] }
  | { status: "rewritten" };

/** A document is "rewritten" when at least this share, and this many, of its blocks changed. */
const REWRITTEN_SHARE = 0.8;
const REWRITTEN_MIN_BLOCKS = 5;
/**
 * So is one whose blocks moved around more than this (insertions plus
 * deletions): the time to diff grows with the square, and would block the UI.
 */
const MAX_MOVES = 5000;

/** Elements whose children are blocks of their own. */
const CONTAINERS = new Set(["UL", "OL", "TABLE", "THEAD", "TBODY", "TFOOT", "BLOCKQUOTE"]);

/** Copies are made here, because a copied image in the live page is fetched again. */
const inert = document.implementation.createHTMLDocument();

/** The blocks under `root`, in document order. Text outside any element is wrapped in a `span`. */
export function blocksOf(root: Element): Block[] {
  const blocks: Block[] = [];
  // `path` makes the same text in a quote, or in another kind of list, a different block.
  const walk = (parent: Element, path: string) => {
    wrapLooseText(parent);
    for (const el of parent.children) {
      if (CONTAINERS.has(el.tagName)) {
        walk(el, `${path}${el.tagName}>`);
        continue;
      }
      blocks.push({ el, key: path + ownHtml(el) });
      for (const list of nestedLists(el)) walk(list, `${path}LI>${list.tagName}>`);
    }
  };
  walk(root, "");
  return blocks;
}

/** Compares two rendered documents. The changes refer to elements of `after`. */
export function compare(before: Element, after: Element): Changes {
  const old = blocksOf(before);
  const now = blocksOf(after);
  const pairs = matches(old, now);
  if (!pairs) return { status: "rewritten" };
  const changes: Change[] = [];
  let changedBlocks = 0;

  // Each pair of matching blocks closes the gap of unmatched blocks before it.
  let oldFrom = 0;
  let nowFrom = 0;
  for (const [oldTo, nowTo] of [...pairs, [old.length, now.length]]) {
    if (nowTo > nowFrom) {
      changes.push({ kind: "changed", els: now.slice(nowFrom, nowTo).map((b) => b.el) });
      changedBlocks += nowTo - nowFrom;
    } else if (oldTo > oldFrom) {
      const next = now[nowTo]?.el;
      const last = now.at(-1)?.el;
      changes.push(
        !next && last
          ? { kind: "removed", near: last, side: "after" }
          : { kind: "removed", near: next ?? after, side: "before" },
      );
    }
    oldFrom = oldTo + 1;
    nowFrom = nowTo + 1;
  }

  if (changes.length === 0) return { status: "none" };
  if (changedBlocks >= REWRITTEN_MIN_BLOCKS && changedBlocks >= now.length * REWRITTEN_SHARE) {
    return { status: "rewritten" };
  }
  return { status: "some", changes };
}

/** Index pairs of the blocks that both versions share, in order; `null` over `MAX_MOVES`. */
function matches(old: Block[], now: Block[]): Array<[number, number]> | null {
  // A block that only one side has cannot match. Leaving those out keeps the
  // diff, which is quadratic in the number of differences, fast on large documents.
  const shared = (blocks: Block[], others: Block[]) => {
    const keys = new Set(others.map((b) => b.key));
    return blocks.flatMap((b, index) => (keys.has(b.key) ? [{ key: b.key, index }] : []));
  };
  const a = shared(old, now);
  const b = shared(now, old);

  const runs = diffArrays(
    a.map((x) => x.key),
    b.map((x) => x.key),
    { maxEditLength: MAX_MOVES },
  );
  if (!runs) return null;

  const pairs: Array<[number, number]> = [];
  let i = 0;
  let j = 0;
  for (const run of runs) {
    if (run.removed) i += run.count;
    else if (run.added) j += run.count;
    else for (let n = 0; n < run.count; n++) pairs.push([a[i++].index, b[j++].index]);
  }
  return pairs;
}

/**
 * The element's HTML, reduced to what the reader sees: no generated heading
 * ids, no difference between line breaks and spaces outside `pre`, and for a
 * list item no nested lists (they are blocks of their own).
 */
function ownHtml(el: Element): string {
  const copy = inert.importNode(el, true);
  for (const list of nestedLists(copy)) list.remove();
  for (const h of [copy, ...copy.querySelectorAll("h1, h2, h3, h4, h5, h6")]) {
    if (/^H[1-6]$/.test(h.tagName)) h.removeAttribute("id");
  }
  if (copy.tagName === "PRE") return copy.outerHTML;

  // One blank line makes markdown-it wrap every item of the list in a `p`.
  const paragraph = copy.tagName === "LI" && copy.querySelector(":scope > p");
  if (paragraph) paragraph.replaceWith(...paragraph.childNodes);

  copy.normalize();
  const texts = document.createTreeWalker(copy, NodeFilter.SHOW_TEXT);
  while (texts.nextNode()) {
    const text = texts.currentNode as Text;
    if (!text.parentElement?.closest("pre")) text.data = text.data.replace(/[ \t\r\n\f]+/g, " ");
  }
  const tag = copy.cloneNode() as Element;
  return `${tag.outerHTML} ${copy.innerHTML.trim()}`;
}

function nestedLists(el: Element): Element[] {
  return el.tagName === "LI" ? [...el.children].filter((c) => c.tagName === "UL" || c.tagName === "OL") : [];
}

/** Raw HTML can leave text directly in a container. A `span` lets it be compared and marked. */
function wrapLooseText(parent: Element) {
  for (const node of [...parent.childNodes]) {
    if (node.nodeType !== Node.TEXT_NODE || !node.textContent?.trim()) continue;
    const span = document.createElement("span");
    node.replaceWith(span);
    span.append(node);
  }
}

/** Where to scroll for one change. */
export type Target = { el: Element; align: "start" | "end" };

const MARK = "change-mark";
const REMOVED = { before: "change-removed-before", after: "change-removed-after" } as const;

/**
 * Marks the changes in the page. Returns one target per change, in order; the
 * targets stay in the page when a diagram or a copy button replaces a block.
 */
export function mark(changes: Change[]): Target[] {
  // A block can be next to two removals; it gets one wrapper.
  const hosts = new Map<Element, Element>();
  const host = (el: Element) => {
    const known = hosts.get(el) ?? hostFor(el);
    hosts.set(el, known);
    return known;
  };
  return changes.map((change) => {
    if (change.kind === "removed") {
      const el = host(tableAtEdge(change) ?? change.near);
      el.classList.add(REMOVED[change.side]);
      return { el, align: change.side === "after" ? "end" : "start" };
    }
    const els = change.els.map(host);
    for (const el of els) el.classList.add(MARK);
    return { el: els[0], align: "start" };
  });
}

export function clearMarks(root: Element): void {
  const classes = [MARK, REMOVED.before, REMOVED.after];
  for (const el of [root, ...root.querySelectorAll(classes.map((c) => `.${c}`).join())]) {
    el.classList.remove(...classes);
  }
}

/** The table, when blocks were removed next to it. It clips a marker on its own edge. */
function tableAtEdge({ near, side }: Extract<Change, { kind: "removed" }>): Element | null {
  const table = near.tagName === "TR" ? near.closest("table") : null;
  const rows = [...(table?.querySelectorAll("tr") ?? [])];
  return near === (side === "before" ? rows[0] : rows.at(-1)) ? table : null;
}

/** The element that can show the mark for `el`. */
function hostFor(el: Element): Element {
  // A row cannot hold a mark in every WebView; its first cell can.
  if (el.tagName === "TR") return el.firstElementChild ?? el;
  // These clip or cannot have generated content, or are replaced later (codeCopy.ts, mermaid.ts).
  const wrapper = { PRE: "div", HR: "div", TABLE: "div", IMG: "span" }[el.tagName];
  if (!wrapper) return el;
  const block = document.createElement(wrapper);
  block.className = "change-block";
  el.replaceWith(block);
  block.append(el);
  return block;
}
