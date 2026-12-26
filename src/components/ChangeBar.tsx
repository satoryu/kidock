import { useState } from "react";
import type { Target } from "../markdown/changes";

/** The changes that the page shows, as the bar presents them. */
export type Marks = { status: "some"; targets: Target[] } | { status: "rewritten" };

type ChangeBarProps = {
  marks: Marks;
  onSeen: () => void;
};

/** Counts the changes since the last read, steps through them, and accepts them (#30). */
export function ChangeBar({ marks, onSeen }: ChangeBarProps) {
  /** Index of the change last jumped to. */
  const [current, setCurrent] = useState<number | null>(null);

  return (
    <div className="change-bar">
      <span role="status" className="change-count">
        {marks.status === "rewritten" ? "Mostly rewritten" : countText(marks.targets.length, current)}
      </span>
      {marks.status === "some" && (
        <>
          <button
            type="button"
            aria-label="Previous change"
            title="Previous change"
            onClick={() => jump(marks.targets, (current ?? 0) - 1)}
          >
            <Icon d="M3.5 10l4.5-4.5 4.5 4.5" />
          </button>
          <button
            type="button"
            aria-label="Next change"
            title="Next change"
            onClick={() => jump(marks.targets, (current ?? -1) + 1)}
          >
            <Icon d="M3.5 6l4.5 4.5 4.5-4.5" />
          </button>
        </>
      )}
      <button type="button" className="change-seen" aria-label="Mark as seen" title="Mark as seen" onClick={onSeen}>
        <span>Mark as seen</span>
        {/* Replaces the text in a narrow pane (styles.css). */}
        <Icon d="M3 8.5l3.5 3.5L13 5" />
      </button>
    </div>
  );

  function jump(targets: Target[], to: number) {
    const index = (to + targets.length) % targets.length;
    const { el, align } = targets[index];
    el.scrollIntoView({ block: align });
    setCurrent(index);
  }
}

function countText(count: number, current: number | null): string {
  if (current !== null) return `${current + 1} of ${count}`;
  return count === 1 ? "1 change" : `${count} changes`;
}

function Icon({ d }: { d: string }) {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
      <path d={d} />
    </svg>
  );
}
