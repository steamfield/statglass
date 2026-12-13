import { type ReactNode, useEffect, useRef, useState } from "react";
import styles from "./phone.module.css";

interface Row {
  id: string;
  name: string;
  body: ReactNode;
}

/** Keep the original slots in layout while a card travels across its neighbors. */
export function MovableList({
  rows,
  onOrder,
  modules,
}: {
  rows: Row[];
  onOrder: (ids: string[]) => void;
  modules?: boolean;
}) {
  const list = useRef<HTMLUListElement>(null);
  const [menu, setMenu] = useState<string>();
  const [message, setMessage] = useState("");
  const suppress = useRef(false);
  const move = (from: number, to: number) => {
    const row = rows[from];
    if (!row) return;
    setMenu(undefined);
    const control =
      list.current?.children[from]?.querySelector("button[data-move]");
    if (from !== to) {
      const ids = rows.map((r) => r.id);
      ids.splice(from, 1);
      ids.splice(to, 0, row.id);
      onOrder(ids);
      setMessage(`${row.name}, ${to + 1} of ${rows.length}`);
    }
    requestAnimationFrame(() => {
      if (control instanceof HTMLElement) {
        control.focus({ preventScroll: true });
        control.scrollIntoView?.({ block: "nearest" });
      }
    });
  };
  const latest = useRef({ move, modules });
  latest.current = { move, modules };
  const order = rows.map((row) => row.id).join(",");
  useEffect(() => {
    const root = list.current;
    const view = root?.closest<HTMLElement>("." + styles.scroll);
    if (!root || !view) return;
    const items = Array.from(root.querySelectorAll<HTMLElement>(":scope > li"));
    let stop: (() => void) | undefined;
    const start = (event: PointerEvent) => {
      stop?.();
      suppress.current = false;
      const target = event.target;
      if (
        !(target instanceof Element) ||
        event.button !== 0 ||
        !event.isPrimary ||
        target.closest("[data-move], [aria-expanded], [data-actions]")
      )
        return;
      const item = target.closest<HTMLElement>("." + styles.movable);
      if (!item) return;
      const from = items.indexOf(item);
      const bounds = view.getBoundingClientRect();
      const scale = bounds.height / view.offsetHeight || 1;
      if (
        from < 0 ||
        (latest.current.modules && event.clientX - bounds.left <= 28 * scale)
      )
        return;
      setMenu(undefined);
      let lifted = false;
      let moved = false;
      let to = from;
      let y = event.clientY;
      let frame = 0;
      const scroll = view.scrollTop;
      // The lifted row's transform can extend scrollHeight on every frame.
      const maxScroll = Math.max(0, view.scrollHeight - view.clientHeight);
      const draw = () => {
        const dy = (y - event.clientY) / scale + view.scrollTop - scroll;
        const center = item.offsetTop + item.offsetHeight / 2 + dy;
        to = items.filter(
          (other) =>
            other !== item && other.offsetTop + other.offsetHeight / 2 < center
        ).length;
        const gap = parseFloat(getComputedStyle(root).rowGap) || 0;
        items.forEach((other, i) => {
          const shift = i > from && i <= to ? -1 : i < from && i >= to ? 1 : 0;
          other.style.transform = `translateY(${other === item ? dy : shift * (item.offsetHeight + gap)}px)`;
        });
        const speed =
          y < bounds.top + 145 * scale
            ? -6
            : y > bounds.bottom - 55 * scale
              ? 6
              : 0;
        if (speed && moved) {
          const before = view.scrollTop;
          view.scrollTop = Math.max(0, Math.min(maxScroll, before + speed));
          if (view.scrollTop !== before) frame = requestAnimationFrame(draw);
        }
      };
      const timer = setTimeout(() => {
        lifted = true;
        suppress.current = true;
        item.dataset.lifted = "";
        item.setPointerCapture?.(event.pointerId);
      }, 400);
      const preventScroll = (e: TouchEvent) => {
        if (e.touches.length > 1) cancel();
        else if (lifted && e.cancelable) e.preventDefault();
      };
      const drag = (e: PointerEvent) => {
        if (e.pointerId !== event.pointerId) return;
        y = e.clientY;
        const dx = e.clientX - event.clientX;
        const dy = y - event.clientY;
        if (Math.hypot(dx, dy) > 6 * scale) moved = true;
        if (lifted) {
          cancelAnimationFrame(frame);
          draw();
        } else if (moved) {
          clearTimeout(timer);
          suppress.current = true;
          if (Math.abs(dy) > Math.abs(dx)) cancel();
        }
      };
      const end = (e: PointerEvent) => {
        if (e.pointerId !== event.pointerId) return;
        cancel();
        if (lifted) {
          if (moved && from !== to) latest.current.move(from, to);
          else if (!moved && latest.current.modules) setMenu(rows[from]?.id);
        }
      };
      const escape = (e: KeyboardEvent) => {
        if (e.key === "Escape") cancel();
      };
      const cancel = () => {
        stop = undefined;
        clearTimeout(timer);
        cancelAnimationFrame(frame);
        delete item.dataset.lifted;
        for (const other of items) other.style.transform = "";
        root.removeEventListener("touchmove", preventScroll);
        window.removeEventListener("pointermove", drag);
        window.removeEventListener("pointerup", end);
        window.removeEventListener("pointercancel", cancel);
        window.removeEventListener("blur", cancel);
        window.removeEventListener("keydown", escape);
        document.removeEventListener("visibilitychange", cancel);
      };
      stop = cancel;
      root.addEventListener("touchmove", preventScroll, { passive: false });
      window.addEventListener("pointermove", drag);
      window.addEventListener("pointerup", end);
      window.addEventListener("pointercancel", cancel);
      window.addEventListener("blur", cancel);
      window.addEventListener("keydown", escape);
      document.addEventListener("visibilitychange", cancel);
    };
    root.addEventListener("pointerdown", start);
    return () => {
      stop?.();
      root.removeEventListener("pointerdown", start);
    };
  }, [order]);
  return (
    <>
      <ul
        ref={list}
        className="relative flex flex-col gap-3"
        onContextMenu={(e) => e.preventDefault()}
        onClickCapture={(e) => {
          if (suppress.current && e.detail) {
            e.preventDefault();
            e.stopPropagation();
          }
        }}
      >
        {rows.map(({ id, name, body }, i) => (
          <li
            className={styles.movable}
            key={id}
            onBlur={(e) => {
              if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget))
                setMenu(undefined);
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape" && menu === id) move(i, i);
            }}
          >
            {body}
            <button
              type="button"
              data-move=""
              className="absolute top-0 right-0 z-10 size-14 rounded-full text-muted-foreground"
              aria-label={`Move ${name}`}
              aria-expanded={menu === id}
              onClick={() => setMenu(menu === id ? undefined : id)}
            >
              •••
            </button>
            {menu === id && (
              <div
                data-actions=""
                className={`absolute ${i === rows.length - 1 ? "bottom-full" : "top-14"} right-2 z-20 grid rounded-card border border-border bg-background p-1 text-[15px] shadow-md`}
              >
                {(
                  [
                    [0, "Move to top"],
                    [i - 1, "Move up"],
                    [i + 1, "Move down"],
                  ] as const
                ).map(
                  ([to, label]) =>
                    to >= 0 &&
                    to < rows.length &&
                    to !== i && (
                      <button
                        key={label}
                        type="button"
                        className="min-h-14 px-4 text-left hover:bg-card"
                        onClick={() => move(i, to)}
                      >
                        {label}
                      </button>
                    )
                )}
                <button
                  type="button"
                  className="min-h-14 px-4 text-left"
                  onClick={() => move(i, i)}
                >
                  Cancel
                </button>
              </div>
            )}
          </li>
        ))}
      </ul>
      <span className="sr-only" role="status">
        {message}
      </span>
    </>
  );
}
