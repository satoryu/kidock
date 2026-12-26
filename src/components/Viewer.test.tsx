import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ApiProvider } from "../api/context";
import { createMockApi } from "../api/mockApi";
import { KidockError, type KidockApi } from "../api/types";
import { COPY_MESSAGE_MS } from "../markdown/codeCopy";
import { renderDiagrams } from "../markdown/mermaid";
import { renderWithApi, spyApi } from "../test/utils";
import { Viewer } from "./Viewer";

// Diagram rendering is covered by src/markdown/mermaid.test.ts. Loading the
// real Mermaid bundle here only slows the first test that has a diagram (it
// timed out on the Windows runner), so the Viewer tests use a no-op.
vi.mock("../markdown/mermaid", () => ({ renderDiagrams: vi.fn(async () => {}) }));

const files = {
  "a.md": "# Hello\n\n[link](https://example.com)\n\n<script>window.__pwned = true</script>",
  "b.md": "# Second",
};

const api = () => createMockApi({ projects: [{ name: "reports", path: "/mock/reports", files }] });
const open = (relPath: string) => ({ projectId: 1, relPath });

describe("Viewer", () => {
  it("shows the placeholder when no file is open", () => {
    renderWithApi(<Viewer file={null} placeholder="Select a Markdown file." />, api());
    expect(screen.getByText("Select a Markdown file.")).toBeInTheDocument();
  });

  it("renders the selected file as sanitized HTML", async () => {
    renderWithApi(<Viewer file={open("a.md")} placeholder="" />, api());
    expect(await screen.findByRole("heading", { name: "Hello" })).toBeInTheDocument();
    expect(document.querySelector("script")).toBeNull();
    expect((window as unknown as { __pwned?: boolean }).__pwned).toBeUndefined();
  });

  it("re-renders when the selection changes", async () => {
    const a = api();
    const { rerender } = renderWithApi(<Viewer file={open("a.md")} placeholder="" />, a);
    await screen.findByRole("heading", { name: "Hello" });
    rerender(<Viewer file={open("b.md")} placeholder="" />);
    expect(await screen.findByRole("heading", { name: "Second" })).toBeInTheDocument();
  });

  it("reloads when the same path is opened in another project", async () => {
    const two = createMockApi({
      projects: [
        { name: "a", path: "/mock/a", files: { "README.md": "# From A" } },
        { name: "b", path: "/mock/b", files: { "README.md": "# From B" } },
      ],
    });
    const { rerender } = renderWithApi(
      <Viewer file={{ projectId: 1, relPath: "README.md" }} placeholder="" />,
      two,
    );
    await screen.findByRole("heading", { name: "From A" });
    rerender(<Viewer file={{ projectId: 2, relPath: "README.md" }} placeholder="" />);
    expect(await screen.findByRole("heading", { name: "From B" })).toBeInTheDocument();
  });

  describe("reloading in place", () => {
    afterEach(() => document.querySelectorAll("main.pane-main").forEach((el) => el.remove()));
    /** Renders the viewer as a direct child of a scrollable pane (as in App). */
    function renderInPane(ui: React.ReactElement, mock: ReturnType<typeof createMockApi>) {
      const pane = document.createElement("main");
      pane.className = "pane pane-main";
      document.body.appendChild(pane);
      const r = render(ui, {
        container: pane,
        wrapper: ({ children }) => <ApiProvider api={mock}>{children}</ApiProvider>,
      });
      return { ...r, pane };
    }

    it("re-renders the same file on a new version and keeps the scroll offset", async () => {
      const mock = api();
      const file = open("a.md");
      const { rerender, pane } = renderInPane(<Viewer file={file} version={0} placeholder="" />, mock);
      await screen.findByRole("heading", { name: "Hello" });
      pane.scrollTop = 240;

      mock.emitChanges([{ projectId: 1, relPath: "a.md", kind: "updated", content: "# Hello again" }]);
      rerender(<Viewer file={file} version={1} placeholder="" />);
      expect(await screen.findByRole("heading", { name: "Hello again" })).toBeInTheDocument();
      expect(pane.scrollTop).toBe(240);
    });

    it("starts a different file at the top", async () => {
      const mock = api();
      const { rerender, pane } = renderInPane(<Viewer file={open("a.md")} placeholder="" />, mock);
      await screen.findByRole("heading", { name: "Hello" });
      pane.scrollTop = 240;
      rerender(<Viewer file={open("b.md")} placeholder="" />);
      await screen.findByRole("heading", { name: "Second" });
      expect(pane.scrollTop).toBe(0);
    });

    it("shows that a deleted file no longer exists", async () => {
      const mock = api();
      const file = open("a.md");
      const { rerender } = renderWithApi(<Viewer file={file} version={0} placeholder="" />, mock);
      await screen.findByRole("heading", { name: "Hello" });
      mock.emitChanges([{ projectId: 1, relPath: "a.md", kind: "deleted" }]);
      rerender(<Viewer file={file} version={1} placeholder="" />);
      expect(await screen.findByRole("alert")).toHaveTextContent(/no longer exists/i);
    });

    it("ignores a stale response when a newer version finishes first", async () => {
      const mock = api();
      let releaseFirst!: () => void;
      let calls = 0;
      const slowFirst = {
        ...mock,
        readMarkdown: async (p: number, r: string) => {
          calls++;
          if (calls === 2) {
            await new Promise<void>((res) => (releaseFirst = res));
            return "# Stale";
          }
          return mock.readMarkdown(p, r);
        },
      };
      const file = open("a.md");
      const { rerender } = renderWithApi(<Viewer file={file} version={0} placeholder="" />, slowFirst);
      await screen.findByRole("heading", { name: "Hello" });
      rerender(<Viewer file={file} version={1} placeholder="" />); // slow, will be stale
      mock.emitChanges([{ projectId: 1, relPath: "a.md", kind: "updated", content: "# Fresh" }]);
      rerender(<Viewer file={file} version={2} placeholder="" />);
      expect(await screen.findByRole("heading", { name: "Fresh" })).toBeInTheDocument();
      releaseFirst();
      await new Promise((r) => setTimeout(r, 20));
      expect(screen.queryByRole("heading", { name: "Stale" })).not.toBeInTheDocument();
    });
  });

  describe("links", () => {
    // jsdom has no scrollIntoView; the tests below stub it.
    afterEach(() => {
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    });
    const linkFiles = {
      "docs/report.md":
        "# Report\n\n[next](next.md#steps) [web](https://example.com) [mail](mailto:a@b.c) [data](data.csv) [jump](#later)\n\n## Later",
      "docs/next.md": "# Next",
    };
    const linkApi = () =>
      createMockApi({ projects: [{ name: "p", path: "/mock/p", files: linkFiles }] });

    it("routes .md links to onOpenLink with the resolved path and anchor", async () => {
      const onOpenLink = vi.fn();
      renderWithApi(
        <Viewer file={{ projectId: 1, relPath: "docs/report.md" }} placeholder="" onOpenLink={onOpenLink} />,
        linkApi(),
      );
      const link = await screen.findByRole("link", { name: "next" });
      expect(fireEvent.click(link)).toBe(false); // navigation prevented
      expect(onOpenLink).toHaveBeenCalledWith("docs/next.md", "steps");
    });

    it("opens http(s) and mailto links externally and leaves other local files inert", async () => {
      const mock = linkApi();
      const onOpenLink = vi.fn();
      renderWithApi(
        <Viewer file={{ projectId: 1, relPath: "docs/report.md" }} placeholder="" onOpenLink={onOpenLink} />,
        mock,
      );
      fireEvent.click(await screen.findByRole("link", { name: "web" }));
      fireEvent.click(screen.getByRole("link", { name: "mail" }));
      expect(fireEvent.click(screen.getByRole("link", { name: "data" }))).toBe(false);
      await new Promise((r) => setTimeout(r, 0));
      expect(mock.openedUrls).toEqual(["https://example.com", "mailto:a@b.c"]);
      expect(onOpenLink).not.toHaveBeenCalled();
    });

    it("scrolls to in-document anchors", async () => {
      const scroll = vi.fn();
      Element.prototype.scrollIntoView = scroll;
      renderWithApi(<Viewer file={{ projectId: 1, relPath: "docs/report.md" }} placeholder="" />, linkApi());
      fireEvent.click(await screen.findByRole("link", { name: "jump" }));
      expect(scroll).toHaveBeenCalledOnce();
      expect(scroll.mock.contexts[0]).toBe(screen.getByRole("heading", { name: "Later" }));
    });

    it("scrolls to the anchor of a newly opened file", async () => {
      const scroll = vi.fn();
      Element.prototype.scrollIntoView = scroll;
      renderWithApi(
        <Viewer file={{ projectId: 1, relPath: "docs/report.md", anchor: "later" }} placeholder="" />,
        linkApi(),
      );
      await screen.findByRole("heading", { name: "Later" });
      expect(scroll.mock.contexts[0]).toBe(screen.getByRole("heading", { name: "Later" }));
    });
  });

  it("makes link clicks inert (no WebView navigation)", async () => {
    renderWithApi(<Viewer file={open("a.md")} placeholder="" />, api());
    const link = await screen.findByRole("link", { name: "link" });
    const notPrevented = fireEvent.click(link);
    expect(notPrevented).toBe(false);
  });

  it.each([
    ["NotFound", /no longer exists/i],
    ["PermissionDenied", /permission/i],
    ["NotUtf8", /utf-8/i],
    ["OutsideRoot", /outside/i],
  ] as const)("shows a specific message for %s", async (kind, text) => {
    const failing = { ...api(), readMarkdown: () => Promise.reject(new KidockError(kind, "x")) };
    renderWithApi(<Viewer file={open("a.md")} placeholder="" />, failing);
    expect(await screen.findByRole("alert")).toHaveTextContent(text);
  });

  describe("code block copy buttons", () => {
    const code = { "c.md": "# Code\n\n```sh\nnpm test\n```\n\nafter" };
    const codeApi = () => createMockApi({ projects: [{ name: "p", path: "/mock/p", files: code }] });

    it("copies the block's source and shows 'Copied' over that block", async () => {
      const mock = codeApi();
      renderWithApi(<Viewer file={open("c.md")} placeholder="" />, mock);
      const button = await screen.findByRole("button", { name: "Copy code" });
      fireEvent.click(button);
      expect(await screen.findByRole("status")).toHaveTextContent("Copied");
      expect(mock.copiedTexts).toEqual(["npm test"]);
      expect(screen.getByRole("status").closest(".code-block")).toBe(button.closest(".code-block"));
    });

    it("shows 'Copy failed' when the clipboard is unavailable", async () => {
      const mock = codeApi();
      mock.failCopy = true;
      renderWithApi(<Viewer file={open("c.md")} placeholder="" />, mock);
      fireEvent.click(await screen.findByRole("button", { name: "Copy code" }));
      expect(await screen.findByRole("status")).toHaveTextContent("Copy failed");
    });

    it("adds the button again after the file re-renders", async () => {
      const mock = codeApi();
      const file = open("c.md");
      const { rerender } = renderWithApi(<Viewer file={file} version={0} placeholder="" />, mock);
      await screen.findByRole("button", { name: "Copy code" });
      mock.emitChanges([{ projectId: 1, relPath: "c.md", kind: "updated", content: "```\nls -la\n```" }]);
      rerender(<Viewer file={file} version={1} placeholder="" />);
      await screen.findByText("ls -la");
      fireEvent.click(await screen.findByRole("button", { name: "Copy code" }));
      // By text: the change bar is a second status message here (#30).
      expect(await screen.findByText("Copied")).toHaveAttribute("role", "status");
      expect(mock.copiedTexts).toEqual(["ls -la"]);
    });
  });
  describe("copy Markdown (#27)", () => {
    const SOURCE = "---\r\ntitle: Report\r\n---\r\n# Report\r\n\r\n<b>raw</b>\r\n\r\n```mermaid\r\ngraph TD; A-->B\r\n```\r\n";
    const mdApi = () =>
      createMockApi({ projects: [{ name: "reports", path: "/mock/reports", files: { "r.md": SOURCE, "b.md": "# Second" } }] });
    const copyButton = () => screen.findByRole("button", { name: "Copy Markdown" });
    const toast = () => document.querySelector<HTMLElement>(".viewer-toast");

    afterEach(() => {
      vi.useRealTimers();
    });

    it("has no button on the placeholder or the error view", async () => {
      const mock = mdApi();
      const { rerender } = renderWithApi(<Viewer file={null} placeholder="Select a file." />, mock);
      expect(screen.queryByRole("button", { name: "Copy Markdown" })).toBeNull();
      rerender(<Viewer file={open("missing.md")} placeholder="" />);
      await screen.findByRole("alert");
      expect(screen.queryByRole("button", { name: "Copy Markdown" })).toBeNull();
    });

    it("copies the exact source and shows 'Markdown copied'", async () => {
      const mock = mdApi();
      renderWithApi(<Viewer file={open("r.md")} placeholder="" />, mock);
      fireEvent.click(await copyButton());
      expect(await screen.findByText("Markdown copied")).toBeInTheDocument();
      expect(mock.copiedTexts).toEqual([SOURCE]);
      expect(toast()).toHaveAttribute("role", "status");
      expect(toast()).toHaveClass("visible");
      expect(toast()).not.toHaveClass("error");
    });

    it("shows 'Copy failed' when the clipboard is unavailable", async () => {
      const mock = mdApi();
      mock.failCopy = true;
      renderWithApi(<Viewer file={open("r.md")} placeholder="" />, mock);
      fireEvent.click(await copyButton());
      expect(await screen.findByText("Copy failed")).toBeInTheDocument();
      expect(toast()).toHaveClass("error");
    });

    it("hides the message after a while, and a second click restarts the timer", async () => {
      renderWithApi(<Viewer file={open("r.md")} placeholder="" />, mdApi());
      const button = await copyButton();
      vi.useFakeTimers();
      const click = async () => {
        fireEvent.click(button);
        await act(() => vi.advanceTimersByTimeAsync(1)); // let the mock copy resolve
      };
      await click();
      expect(toast()).toHaveClass("visible");
      await act(() => vi.advanceTimersByTimeAsync(COPY_MESSAGE_MS - 100));
      await click();
      await act(() => vi.advanceTimersByTimeAsync(COPY_MESSAGE_MS - 100));
      expect(toast()).toHaveClass("visible");
      await act(() => vi.advanceTimersByTimeAsync(200));
      expect(toast()).not.toHaveClass("visible");
    });

    it("copies the new content after the file re-renders", async () => {
      const mock = mdApi();
      const file = open("r.md");
      const { rerender } = renderWithApi(<Viewer file={file} version={0} placeholder="" />, mock);
      await copyButton();
      mock.emitChanges([{ projectId: 1, relPath: "r.md", kind: "updated", content: "# Updated\n" }]);
      rerender(<Viewer file={file} version={1} placeholder="" />);
      await screen.findByRole("heading", { name: "Updated" });
      fireEvent.click(await copyButton());
      await screen.findByText("Markdown copied");
      expect(mock.copiedTexts).toEqual(["# Updated\n"]);
    });

    it("drops the message when another file opens", async () => {
      const mock = mdApi();
      const { rerender } = renderWithApi(<Viewer file={open("r.md")} placeholder="" />, mock);
      fireEvent.click(await copyButton());
      await screen.findByText("Markdown copied");
      rerender(<Viewer file={open("b.md")} placeholder="" />);
      await screen.findByRole("heading", { name: "Second" });
      expect(toast()?.classList.contains("visible") ?? false).toBe(false);
    });
  });

  describe("changes since the last read (#30)", () => {
    const V1 = "# T\n\none\n\ntwo\n\nthree";
    const file = open("r.md");
    const docApi = (content = V1) =>
      createMockApi({ projects: [{ name: "p", path: "/mock/p", files: { "r.md": content, "b.md": "# Second" } }] });
    type Mock = ReturnType<typeof docApi>;

    const marked = () => [...document.querySelectorAll(".change-mark")].map((el) => el.textContent);
    const seen = () => screen.findByRole("button", { name: "Mark as seen" });
    const bar = () => screen.queryByRole("button", { name: "Mark as seen" });
    const settle = () => act(() => new Promise((r) => setTimeout(r, 20)));

    /** Renders the viewer; `save` changes the file on disk and reloads it, like App. */
    function start(mock: Mock, viewerApi: KidockApi = mock) {
      let version = 0;
      const ui = (f: typeof file) => <Viewer file={f} version={version} placeholder="" />;
      const { rerender } = renderWithApi(ui(file), viewerApi);
      return {
        show: (f: typeof file) => rerender(ui(f)),
        save(content: string) {
          mock.emitChanges([{ projectId: 1, relPath: "r.md", kind: "updated", content }]);
          version++;
          rerender(ui(file));
        },
      };
    }
    /** A mock whose stored version is V1 and whose file has `content`. */
    async function readBefore(content: string) {
      const mock = docApi(content);
      await mock.setLastRead(1, "r.md", V1);
      return mock;
    }

    it("stores the shown version on the first open and marks nothing", async () => {
      const mock = docApi();
      start(mock);
      await screen.findByText("two");
      await settle();
      expect(await mock.lastRead(1, "r.md")).toBe(V1);
      expect(marked()).toEqual([]);
      expect(bar()).toBeNull();
    });

    it("marks a live update, and adds up several saves", async () => {
      const mock = docApi();
      const { save } = start(mock);
      await screen.findByText("two");
      save("# T\n\nONE\n\ntwo\n\nthree");
      await screen.findByText("ONE");
      save("# T\n\nONE\n\ntwo\n\nTHREE");
      await screen.findByText("THREE");
      expect(marked()).toEqual(["ONE", "THREE"]);
      expect(screen.getByRole("status")).toHaveTextContent("2 changes");
      expect(await mock.lastRead(1, "r.md")).toBe(V1);
    });

    it("marks changes made before the file was opened, and keeps them after another file was open", async () => {
      const mock = await readBefore(V1.replace("two", "TWO"));
      const { show } = start(mock);
      await screen.findByText("TWO");
      expect(marked()).toEqual(["TWO"]);
      show(open("b.md"));
      await screen.findByRole("heading", { name: "Second" });
      expect(bar()).toBeNull();
      show(file);
      await screen.findByText("TWO");
      expect(marked()).toEqual(["TWO"]);
    });

    it("clears the marks on 'Mark as seen'; the next update shows only what is new", async () => {
      const mock = await readBefore(V1.replace("one", "ONE"));
      const { save } = start(mock);
      fireEvent.click(await seen());
      await waitFor(() => expect(bar()).toBeNull());
      expect(marked()).toEqual([]);
      expect(await mock.lastRead(1, "r.md")).toBe(V1.replace("one", "ONE"));

      save("# T\n\nONE\n\ntwo\n\nTHREE");
      await screen.findByText("THREE");
      expect(marked()).toEqual(["THREE"]);
    });

    it("compares a fresh article when a reload renders the same HTML", async () => {
      // Copy buttons and diagrams change the article after it is shown.
      const doc = "one\n\n```sh\nnpm test\n```\n\n```mermaid\ngraph TD; A-->B\n```";
      vi.mocked(renderDiagrams).mockImplementation(async (root) => {
        root.querySelector("pre.mermaid-src")?.replaceWith(document.createElement("figure"));
      });
      try {
        const mock = docApi(doc);
        await mock.setLastRead(1, "r.md", doc.replace("one", "zero"));
        const { save } = start(mock);
        await screen.findByRole("button", { name: "Copy code" });
        expect(marked()).toEqual(["one"]);
        save(`${doc}\n`); // other source, same HTML
        await settle();
        expect(marked()).toEqual(["one"]);
        expect(screen.getAllByRole("button", { name: "Copy code" })).toHaveLength(1);
      } finally {
        vi.mocked(renderDiagrams).mockImplementation(async () => {});
      }
    });

    it("shows no marks when only the source differs", async () => {
      start(await readBefore(V1.replace("one", "one  ") + "\n"));
      await screen.findByText("two");
      expect(bar()).toBeNull();
    });

    it("shows a rewritten document without marks", async () => {
      start(await readBefore("a\n\nb\n\nc\n\nd\n\ne"));
      await seen();
      expect(screen.getByRole("status")).toHaveTextContent("Mostly rewritten");
      expect(marked()).toEqual([]);
    });

    it("ignores marks that the document brings along", async () => {
      start(docApi('<p class="change-mark change-removed-before">fake</p>'));
      await screen.findByText("fake");
      expect(document.querySelector(".change-mark, .change-removed-before")).toBeNull();
    });

    it("never puts the last-read text in the page", async () => {
      const mock = docApi("new");
      await mock.setLastRead(1, "r.md", "SECRET <img src=x onerror=alert(1)>");
      start(mock);
      await seen();
      expect(document.body.innerHTML).not.toMatch(/SECRET|onerror/);
    });

    /** Holds the calls to one method until they are released. */
    function hold(api: Mock, method: "readMarkdown" | "lastRead" | "setLastRead") {
      const waiting: Array<() => void> = [];
      let holding = false;
      const original = api[method] as (...args: unknown[]) => Promise<unknown>;
      const held = {
        ...api,
        [method]: async (...args: unknown[]) => {
          const result = holding && method !== "setLastRead" ? await original(...args) : undefined;
          if (holding) await new Promise<void>((r) => waiting.push(r));
          return result === undefined ? original(...args) : result;
        },
      } as Mock;
      return {
        api: held,
        hold: () => (holding = true),
        release: () => {
          holding = false;
          waiting.splice(0).forEach((r) => r());
        },
      };
    }

    it("compares a load in flight with the version that was marked as seen meanwhile", async () => {
      const v2 = V1.replace("one", "ONE");
      const mock = await readBefore(v2);
      const slow = hold(mock, "lastRead");
      const { save } = start(mock, slow.api);
      const button = await seen();
      slow.hold();
      save(v2.replace("three", "THREE")); // has read V1 as the last-read version
      await settle();
      fireEvent.click(button);
      await settle();
      expect(marked()).toEqual([]); // v2 is still on screen, and seen
      slow.release();
      await screen.findByText("THREE");
      await settle();
      expect(marked()).toEqual(["THREE"]);
    });

    it("compares again when a newer version appears before the save finishes", async () => {
      const v2 = V1.replace("one", "ONE");
      const mock = await readBefore(v2);
      const slow = hold(mock, "setLastRead");
      const reads = hold(slow.api, "readMarkdown");
      const { save } = start(mock, reads.api);
      const button = await seen();
      slow.hold();
      reads.hold();
      save(v2.replace("three", "THREE"));
      fireEvent.click(button);
      await settle();
      slow.release();
      reads.release();
      await screen.findByText("THREE");
      await settle();
      expect(marked()).toEqual(["THREE"]);
      expect(await mock.lastRead(1, "r.md")).toBe(v2);
    });

    it("stores nothing for a first load that was superseded", async () => {
      const mock = docApi();
      const slow = hold(mock, "readMarkdown");
      const spy = spyApi(slow.api);
      slow.hold();
      const { save } = start(mock, spy.api);
      await settle();
      save("# Newer");
      slow.release();
      await screen.findByRole("heading", { name: "Newer" });
      await settle();
      expect(spy.calls.filter((c) => c.method === "setLastRead").map((c) => c.args)).toEqual([
        [1, "r.md", "# Newer"],
      ]);
    });

    it("marks an update that arrives while the first version is still being stored", async () => {
      const mock = docApi();
      const slow = hold(mock, "setLastRead");
      slow.hold();
      const { save } = start(mock, slow.api);
      await screen.findByText("two");
      save(V1.replace("two", "TWO"));
      await settle();
      slow.release();
      await screen.findByText("TWO");
      expect(marked()).toEqual(["TWO"]);
    });

    it("keeps the marks when saving fails", async () => {
      const mock = await readBefore(V1.replace("one", "ONE"));
      start(mock, { ...mock, setLastRead: () => Promise.reject(new KidockError("Storage", "locked")) });
      fireEvent.click(await seen());
      await settle();
      expect(marked()).toEqual(["ONE"]);
      expect(bar()).not.toBeNull();
    });

    it("opens the document when the last-read version cannot be read, and does not replace it", async () => {
      const mock = await readBefore(V1.replace("one", "ONE"));
      start(mock, { ...mock, lastRead: () => Promise.reject(new KidockError("Storage", "locked")) });
      await screen.findByText("ONE");
      await settle();
      expect(bar()).toBeNull();
      expect(await mock.lastRead(1, "r.md")).toBe(V1);
    });
  });
});
