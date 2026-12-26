import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { Target } from "../markdown/changes";
import { ChangeBar } from "./ChangeBar";

const scroll = vi.fn();
const button = (name: string) => screen.getByRole("button", { name });
const targets = (n: number): Target[] =>
  Array.from({ length: n }, (_, i) => ({ el: document.createElement("p"), align: i === n - 1 ? "end" : "start" }));

describe("ChangeBar", () => {
  // jsdom has no scrollIntoView.
  beforeEach(() => {
    scroll.mockReset();
    Element.prototype.scrollIntoView = scroll;
  });
  afterEach(() => {
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  });

  it("announces the number of changes", () => {
    const { rerender } = render(<ChangeBar marks={{ status: "some", targets: targets(1) }} onSeen={() => {}} />);
    expect(screen.getByRole("status")).toHaveTextContent(/^1 change$/);
    rerender(<ChangeBar marks={{ status: "some", targets: targets(3) }} onSeen={() => {}} />);
    expect(screen.getByRole("status")).toHaveTextContent(/^3 changes$/);
    expect(scroll).not.toHaveBeenCalled();
  });

  it("steps forward from the first change and wraps at the end", () => {
    const t = targets(2);
    render(<ChangeBar marks={{ status: "some", targets: t }} onSeen={() => {}} />);
    const seen = ["1 of 2", "2 of 2", "1 of 2"].map((text) => {
      fireEvent.click(button("Next change"));
      expect(screen.getByRole("status")).toHaveTextContent(text);
      return scroll.mock.contexts.at(-1);
    });
    expect(seen).toEqual([t[0].el, t[1].el, t[0].el]);
    expect(scroll.mock.calls.map(([options]) => options.block)).toEqual(["start", "end", "start"]);
  });

  it("steps back from the last change and wraps at the start", () => {
    const t = targets(3);
    render(<ChangeBar marks={{ status: "some", targets: t }} onSeen={() => {}} />);
    for (const text of ["3 of 3", "2 of 3", "1 of 3", "3 of 3"]) {
      fireEvent.click(button("Previous change"));
      expect(screen.getByRole("status")).toHaveTextContent(text);
    }
    expect(scroll.mock.contexts).toEqual([t[2].el, t[1].el, t[0].el, t[2].el]);
  });

  it("offers only 'Mark as seen' for a rewritten document", () => {
    const onSeen = vi.fn();
    render(<ChangeBar marks={{ status: "rewritten" }} onSeen={onSeen} />);
    expect(screen.getByRole("status")).toHaveTextContent("Mostly rewritten");
    expect(screen.getAllByRole("button")).toHaveLength(1);
    fireEvent.click(button("Mark as seen"));
    expect(onSeen).toHaveBeenCalledOnce();
  });
});
