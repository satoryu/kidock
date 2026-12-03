import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { ApiProvider } from "../api/context";
import { createMockApi } from "../api/mockApi";
import { KidockError } from "../api/types";
import { COPY_MESSAGE_MS } from "../markdown/codeCopy";
import { renderWithApi } from "../test/utils";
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
      expect(await screen.findByRole("status")).toHaveTextContent("Copied");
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
});
