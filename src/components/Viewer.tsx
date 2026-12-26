import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import { useApi } from "../api/context";
import { clearMarks, compare, mark } from "../markdown/changes";
import { COPY_MESSAGE_MS, addCopyButtons, copyFromButton } from "../markdown/codeCopy";
import { renderDiagrams } from "../markdown/mermaid";
import { slugify } from "../markdown/paths";
import { HEADING_ID_PREFIX, renderMarkdown } from "../markdown/render";
import { ChangeBar, type Marks } from "./ChangeBar";
import { messageFor } from "./errors";

export type OpenFile = {
  projectId: number;
  relPath: string;
  /** Heading to scroll to once the file is shown (from a `file.md#anchor` link). */
  anchor?: string;
};

type ViewerProps = {
  file: OpenFile | null;
  /** Bump to reload the same file in place (it changed on disk). */
  version?: number;
  /** Shown when no file is open. */
  placeholder: string;
  /** A link to another `.md` file in the same project was clicked. */
  onOpenLink?: (relPath: string, anchor?: string) => void;
};

/** One loaded version of a file. */
type Doc = {
  /** Different for every load, also when a reload gives the same HTML. */
  load: number;
  projectId: number;
  relPath: string;
  html: string;
  source: string;
  /** The last-read version as HTML, when its text differs. Compared with, never inserted. */
  before: string | null;
  /** No last-read version was stored yet, so this one becomes it. */
  firstOpen: boolean;
};

type ViewState =
  | { status: "idle" }
  /** `doc` is the previous document, shown until the next one is ready. */
  | { status: "loading"; doc?: Doc }
  | { status: "ok"; doc: Doc }
  | { status: "error"; error: unknown };

const docOf = (view: ViewState) => ("doc" in view ? view.doc : undefined);
const keyOf = (projectId: number, relPath: string) => `${projectId}\n${relPath}`;

export function Viewer({ file, version = 0, placeholder, onOpenLink }: ViewerProps) {
  const api = useApi();
  const [view, setView] = useState<ViewState>({ status: "idle" });
  const rootRef = useRef<HTMLDivElement>(null);
  /** Scroll offset to apply once the next document is in the DOM. */
  const restoreTo = useRef<number | null>(null);
  const shownKey = useRef<string | null>(null);
  /** The "Markdown copied" message (#27); `null` until the first copy. */
  const [toast, setToast] = useState<{ ok: boolean; top: number; visible: boolean; seq: number } | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  /** The change bar's content; `null` when nothing changed since the last read. */
  const [marks, setMarks] = useState<Marks | null>(null);
  /** Bumped to load again because the last-read version advanced. */
  const [recompare, setRecompare] = useState(0);
  const loads = useRef(0);
  /** Settles when the last-read versions queued so far are stored. */
  const saving = useRef<Promise<unknown>>(Promise.resolve());

  const projectId = file?.projectId;
  const relPath = file?.relPath;
  const anchor = file?.anchor;
  /** Anchor to scroll to once the next document is in the DOM. */
  const pendingAnchor = useRef<string | null>(null);

  // The scrollable pane that holds the viewer (`.pane-main` in the app).
  const scroller = () => rootRef.current?.parentElement ?? null;

  useEffect(() => {
    if (projectId === undefined || relPath === undefined) {
      setView({ status: "idle" });
      shownKey.current = null;
      return;
    }
    const key = keyOf(projectId, relPath);
    let cancelled = false; // set when a newer load starts: stale results are dropped
    // Keep showing the previous document while the next one loads (no flash).
    setView((prev) => ({ status: "loading", doc: docOf(prev) }));
    const context = { projectId, relPath, assetUrl: (p: number, r: string) => api.assetUrl(p, r) };
    api
      .readMarkdown(projectId, relPath)
      .then(async (source): Promise<Doc> => {
        const html = await renderMarkdown(source, context);
        const doc = { load: ++loads.current, projectId, relPath, html, source, before: null, firstOpen: false };
        try {
          await saving.current;
          const lastRead = await api.lastRead(projectId, relPath);
          if (lastRead === null) return { ...doc, firstOpen: true };
          if (lastRead === source) return doc;
          return { ...doc, before: await renderMarkdown(lastRead, context) };
        } catch {
          return doc; // the document opens without marks
        }
      })
      .then(
        (doc) => {
          if (cancelled) return;
          // Same file reloaded: keep the reading position. Another file: start at
          // the top, or at the requested anchor.
          const reload = shownKey.current === key;
          restoreTo.current = reload ? (scroller()?.scrollTop ?? 0) : 0;
          pendingAnchor.current = reload ? null : (anchor ?? null);
          if (!reload) hideToast();
          shownKey.current = key;
          setView({ status: "ok", doc });
        },
        (error: unknown) => {
          if (cancelled) return;
          shownKey.current = null;
          hideToast();
          setView({ status: "error", error });
        },
      );
    return () => {
      cancelled = true;
    };
    // `anchor` is read only when a new file opens; it must not trigger a reload.
  }, [api, projectId, relPath, version, recompare]);

  useEffect(() => () => clearTimeout(toastTimer.current), []);

  function hideToast() {
    clearTimeout(toastTimer.current);
    setToast((t) => (t && t.visible ? { ...t, visible: false } : t));
  }

  /** Copies the shown document's Markdown source (#27). */
  async function copyMarkdown(source: string) {
    let ok = true;
    try {
      await api.copyText(source);
    } catch {
      ok = false;
    }
    // Centered in the visible part of the scrolling pane.
    const top = (scroller()?.clientHeight ?? 0) / 2;
    setToast((t) => ({ ok, top, visible: true, seq: (t?.seq ?? 0) + 1 }));
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(hideToast, COPY_MESSAGE_MS);
  }

  const viewRef = useRef(view);
  viewRef.current = view;
  const requested = useRef<string | null>(null);
  requested.current = projectId === undefined || relPath === undefined ? null : keyOf(projectId, relPath);

  /** Stores `doc` as the last-read version, after the ones already queued. */
  function save(doc: Doc): Promise<unknown> {
    const saved = saving.current.then(() => api.setLastRead(doc.projectId, doc.relPath, doc.source));
    saving.current = saved.catch(() => {});
    return saved;
  }

  // The first version ever shown of a file becomes its last-read version.
  useEffect(() => {
    if (view.status === "ok" && view.doc.firstOpen) save(view.doc).catch(() => {});
  }, [view]);

  /** "Mark as seen": the version on screen becomes the last-read version. */
  async function markAsSeen(doc: Doc) {
    try {
      await save(doc);
    } catch {
      return; // nothing was accepted, so the marks stay
    }
    const now = viewRef.current;
    if (docOf(now) === doc) {
      const article = findArticle();
      if (article) clearMarks(article);
      setMarks(null);
      if (now.status === "ok") return;
    }
    // A newer version is loading, or appeared meanwhile, and was compared with the old one.
    if (requested.current === keyOf(doc.projectId, doc.relPath)) setRecompare((n) => n + 1);
  }

  const findArticle = () => rootRef.current?.querySelector<HTMLElement>("article.markdown-body");

  useLayoutEffect(() => {
    const el = scroller();
    if (view.status !== "ok" || !el) return;
    const target = restoreTo.current;
    if (target !== null) {
      el.scrollTop = target;
      restoreTo.current = null;
    }
    const anchorToShow = pendingAnchor.current;
    if (anchorToShow !== null) {
      scrollToAnchor(anchorToShow);
      pendingAnchor.current = null;
    }
    // Diagrams render after insertion and change heights: re-apply the
    // position once they are done (if this document is still the one shown).
    const shown = view;
    const article = findArticle();
    if (!article) return;
    // Before the steps below, which replace code blocks and diagrams.
    setMarks(markChanges(article, view.doc.before));
    addCopyButtons(article);
    void renderDiagrams(article, {
      dark: window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false,
      isCurrent: () => viewRef.current === shown,
    }).then(() => {
      if (viewRef.current !== shown) return;
      if (anchorToShow !== null) scrollToAnchor(anchorToShow);
      else if (target !== null && target > 0) el.scrollTop = target;
    });
  }, [view]);

  // A same-file anchor change (e.g. two links into one file) scrolls without reloading.
  useEffect(() => {
    if (anchor && view.status === "ok") scrollToAnchor(anchor);
  }, [anchor]);

  function scrollToAnchor(raw: string) {
    let name = raw;
    try {
      name = decodeURIComponent(raw);
    } catch {
      // keep the raw form
    }
    const root = rootRef.current;
    const target =
      root?.querySelector(`[id="${CSS.escape(HEADING_ID_PREFIX + name)}"]`) ??
      root?.querySelector(`[id="${CSS.escape(HEADING_ID_PREFIX + slugify(name))}"]`);
    target?.scrollIntoView?.({ block: "start" });
  }

  // The WebView never navigates: links are routed by the attributes that
  // `sanitizeHtml` set (see src/markdown/sanitize.ts). Copy buttons on code
  // blocks are added after insertion (src/markdown/codeCopy.ts).
  const onClick = (e: MouseEvent) => {
    const copyButton = (e.target as Element).closest<HTMLElement>("button.code-copy");
    if (copyButton) {
      void copyFromButton(copyButton, (text) => api.copyText(text));
      return;
    }
    const a = (e.target as Element).closest("a");
    if (!a) return;
    e.preventDefault();
    const md = a.getAttribute("data-md-link");
    const linkAnchor = a.getAttribute("data-anchor") ?? undefined;
    if (md) {
      onOpenLink?.(md, linkAnchor);
    } else if (linkAnchor !== undefined) {
      scrollToAnchor(linkAnchor);
    } else if (a.hasAttribute("data-external")) {
      const href = a.getAttribute("href");
      if (href) void api.openExternal(href).catch(() => {});
    }
    // Anything else (other local files) stays inert.
  };

  return (
    <div ref={rootRef} className="viewer">
      {body()}
    </div>
  );

  function body() {
    if (!file) return <EmptyState>{placeholder}</EmptyState>;
    if (view.status === "error") {
      return (
        <div className="viewer-message viewer-error" role="alert">
          {messageFor(view.error)}
        </div>
      );
    }
    const doc = docOf(view);
    if (!doc) return <div className="viewer-message">Loading…</div>;

    return (
      <>
        <div className="viewer-overlay">
          {marks && <ChangeBar key={doc.load} marks={marks} onSeen={() => void markAsSeen(doc)} />}
          <button
            type="button"
            className="viewer-copy"
            aria-label="Copy Markdown"
            title="Copy Markdown"
            onClick={() => void copyMarkdown(doc.source)}
          >
            <CopyIcon />
          </button>
          {toast && (
            <div
              key={toast.seq}
              role="status"
              className={`viewer-toast${toast.visible ? " visible" : ""}${toast.ok ? "" : " error"}`}
              style={{ top: toast.top }}
            >
              {toast.ok ? <CheckIcon /> : <CrossIcon />}
              <span>{toast.ok ? "Markdown copied" : "Copy failed"}</span>
            </div>
          )}
        </div>
        <article
          // A new article for every load: marks, copy buttons, and diagrams change
          // this one, and React keeps it when a reload gives the same HTML.
          key={doc.load}
          className="markdown-body"
          onClick={onClick}
          // Safe: `doc.html` comes only from renderMarkdown, which sanitizes with DOMPurify.
          dangerouslySetInnerHTML={{ __html: doc.html }}
        />
      </>
    );
  }
}

/** Marks what changed in the fresh `article` since the last-read version. */
function markChanges(article: HTMLElement, before: string | null): Marks | null {
  // A separate document: it runs no scripts and loads no images.
  const changes =
    before !== null && compare(new DOMParser().parseFromString(before, "text/html").body, article);
  clearMarks(article); // the document can bring the same classes along
  if (!changes || changes.status === "none") return null;
  if (changes.status === "rewritten") return changes;
  return { status: "some", targets: mark(changes.changes) };
}

/** Two overlapping rounded squares, like the code-block button (codeCopy.ts). */
function CopyIcon() {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
      <path d="M2.5 10.5v-7a1 1 0 0 1 1-1h7" />
      <rect x="5.5" y="5.5" width="9" height="9" rx="1.5" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg viewBox="0 0 24 24" width="28" height="28" aria-hidden="true" focusable="false">
      <path d="M5 12.5l4.5 4.5L19 7.5" />
    </svg>
  );
}

function CrossIcon() {
  return (
    <svg viewBox="0 0 24 24" width="28" height="28" aria-hidden="true" focusable="false">
      <path d="M6.5 6.5l11 11M17.5 6.5l-11 11" />
    </svg>
  );
}

function EmptyState({ children }: { children: string }) {
  return <div className="viewer-message">{children}</div>;
}
