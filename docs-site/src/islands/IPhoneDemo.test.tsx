import { act, fireEvent, render, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { IPhoneDemo } from "./IPhoneDemo";

let report: (visible: boolean) => void = () => undefined;
class FakeObserver {
  targets: Element[] = [];
  constructor(
    private callback: (
      entries: { isIntersecting: boolean; target: Element }[]
    ) => void
  ) {
    report = (visible) =>
      this.callback(
        this.targets.map((target) => ({ isIntersecting: visible, target }))
      );
  }
  observe(element: Element) {
    this.targets.push(element);
  }
  unobserve() {}
  disconnect() {}
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IntersectionObserver", FakeObserver);
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const layers = () =>
  [...document.querySelectorAll<HTMLElement>("[data-layer]")].map(
    (l) => l.dataset.state
  );
const top = () =>
  document.querySelector<HTMLElement>(
    '[data-layer][data-state="top"]'
  ) as HTMLElement;

it("distinguishes low disk from a machine with its connection off", () => {
  render(<IPhoneDemo />);
  const phone = within(top());
  expect(
    phone.getByRole("button", { name: /^MacBook Pro, live/ })
  ).toBeVisible();
  expect(phone.getByRole("button", { name: /^build, live/ })).toBeVisible();
  expect(
    phone.getByRole("button", {
      name: /^build, live.*Low disk space.*Disk 4 GB free/,
    })
  ).toBeVisible();
  fireEvent.click(
    phone.getByRole("button", { name: "studio, Connection off" })
  );
  expect(within(top()).getByText("Connection off")).toBeVisible();
  expect(within(top()).queryByText("Live")).toBeNull();
});

it("pushes a host, then its CPU page, and goes back a screen at a time", () => {
  render(<IPhoneDemo />);
  fireEvent.click(
    within(top()).getByRole("button", { name: /^MacBook Pro, live/ })
  );
  expect(layers()).toEqual(["below", "top"]);
  // The screen underneath can't be reached while it's covered.
  expect(document.querySelector('[data-state="below"]')).toHaveAttribute(
    "inert"
  );

  fireEvent.click(within(top()).getByRole("button", { name: "CPU" }));
  expect(layers()).toEqual(["below", "below", "top"]);
  expect(
    within(top()).getByRole("group", { name: "Chart range" })
  ).toBeVisible();

  fireEvent.click(
    within(top()).getByRole("button", { name: "Back to MacBook Pro" })
  );
  expect(layers()).toEqual(["below", "top", "leaving"]);
  // Without a transition (as under reduced motion) the fallback drops it.
  act(() => vi.advanceTimersByTime(600));
  expect(layers()).toEqual(["below", "top"]);

  // The host screen comes back from underneath; it doesn't slide in again.
  expect(top()).toHaveTextContent("MacBook Pro");
  expect(top().getAnimations?.() ?? []).toHaveLength(0);

  fireEvent.click(within(top()).getByRole("button", { name: "Back to Hosts" }));
  act(() => vi.advanceTimersByTime(600));
  expect(layers()).toEqual(["top"]);
});

it("keeps keyboard focus inside the phone as screens change", () => {
  render(<IPhoneDemo />);
  const host = within(top()).getByRole("button", {
    name: /^MacBook Pro, live/,
  });
  host.focus();
  fireEvent.click(host);
  const back = within(top()).getByRole("button", { name: "Back to Hosts" });
  expect(back).toHaveFocus();

  fireEvent.click(back);
  act(() => vi.advanceTimersByTime(600));
  expect(
    within(top()).getByRole("button", { name: /^MacBook Pro, live/ })
  ).toHaveFocus();
});

it("switches the CPU chart between the last fifteen minutes and the hour", () => {
  render(<IPhoneDemo />);
  fireEvent.click(within(top()).getByRole("button", { name: /^build, live/ }));
  fireEvent.click(within(top()).getByRole("button", { name: "CPU" }));
  const phone = within(top());
  expect(phone.getByRole("button", { name: "15m" })).toHaveAttribute(
    "aria-pressed",
    "true"
  );
  expect(
    phone.getByRole("img", { name: "CPU total, last 15 minutes" })
  ).toBeInTheDocument();
  fireEvent.click(phone.getByRole("button", { name: "1h" }));
  expect(phone.getByRole("button", { name: "1h" })).toHaveAttribute(
    "aria-pressed",
    "true"
  );
  expect(
    phone.getByRole("img", { name: "CPU total, last hour" })
  ).toBeInTheDocument();
});

it("ticks forward once a second while it's on screen", () => {
  render(<IPhoneDemo />);
  const label = () =>
    within(top())
      .getAllByRole("button", { name: /, live\./ })
      .map((b) => b.getAttribute("aria-label"))
      .join("|");
  const first = label();
  act(() => vi.advanceTimersByTime(3000));
  // Off screen, nothing moves.
  expect(label()).toBe(first);
  act(() => report(true));
  const seen = new Set([first]);
  for (let i = 0; i < 5; i += 1) {
    act(() => vi.advanceTimersByTime(1000));
    seen.add(label());
  }
  expect(seen.size).toBeGreaterThan(1);

  // Scrolled away, it holds its last frame.
  act(() => report(false));
  const held = label();
  act(() => vi.advanceTimersByTime(5000));
  expect(label()).toBe(held);
});

it("keeps a covered screen on its last frame while the top one ticks", () => {
  render(<IPhoneDemo />);
  act(() => report(true));
  fireEvent.click(within(top()).getByRole("button", { name: /^nas, live/ }));
  const below = document.querySelector<HTMLElement>(
    '[data-layer][data-state="below"]'
  ) as HTMLElement;
  const covered = below.innerHTML;
  act(() => vi.advanceTimersByTime(5000));
  expect(below.innerHTML).toBe(covered);
});

const button = (name: string | RegExp) =>
  within(top()).getByRole("button", { name });
const tap = (name: string | RegExp) => fireEvent.click(button(name));
const picker = () =>
  within(top()).getByRole("combobox", { name: "Switch machine" });

it("uses the Hosts order in the picker and shares a separate module order across machines", () => {
  render(<IPhoneDemo />);
  tap("Move build");
  tap("Move to top");
  tap(/^build, live/);
  expect(
    within(picker())
      .getAllByRole("option")
      .map((o) => o.textContent)
  ).toEqual(["build", "MacBook Pro", "studio", "nas"]);
  expect(within(top()).getByText("1 of 4")).toBeVisible();
  tap("Move Network");
  tap("Move to top");
  fireEvent.change(picker(), { target: { value: "macbook-pro" } });
  expect(within(top()).getByText("2 of 4")).toBeVisible();
  expect(
    within(top())
      .getAllByRole("button", { name: /^Move / })
      .map((b) => b.getAttribute("aria-label"))
  ).toEqual([
    "Move Network",
    "Move CPU",
    "Move GPU",
    "Move Power & battery",
    "Move Memory",
  ]);
  tap("CPU");
  expect(button("Back to MacBook Pro")).toBeVisible();
});

it("freezes the inspected sample until cleared and resets the pin when changing range", () => {
  render(<IPhoneDemo />);
  act(() => report(true));
  tap(/^build, live/);
  tap("CPU");
  const plot = within(top()).getByRole("slider", { name: "Inspect CPU" });
  fireEvent.keyDown(plot, { key: "Home" });
  fireEvent.keyDown(plot, { key: "Enter" });
  const held = plot.getAttribute("aria-valuetext");
  expect(held).toMatch(/Pinned .* · .*% · 1s/);
  act(() => vi.advanceTimersByTime(3000));
  expect(plot).toHaveAttribute("aria-valuetext", held);
  tap("Clear pin");
  expect(plot).toHaveAttribute("aria-valuenow", "899");
  fireEvent.keyDown(plot, { key: "Enter" });
  tap("1h");
  expect(within(top()).queryByText("Clear pin")).toBeNull();
  expect(plot).toHaveAttribute("aria-valuenow", "359");
  expect(plot.getAttribute("aria-valuetext")).toMatch(/10s$/);
  tap("Back to build");
  tap("CPU");
  expect(button("1h")).toHaveAttribute("aria-pressed", "true");
});

it("drags a machine and a module without opening them, then swipes through a disconnected host", () => {
  render(<IPhoneDemo />);
  const drag = (node: HTMLElement, dy: number) => {
    // happy-dom has no layout. Give each row a distinct midpoint.
    within(top())
      .getAllByRole("button", { name: /^Move / })
      .forEach((row, i) => {
        Object.defineProperties(row.closest("li")!, {
          offsetTop: { value: i * 100 },
          offsetHeight: { value: 90 },
        });
      });
    const event = {
      isPrimary: true,
      button: 0,
      pointerId: 2,
      clientX: 180,
      clientY: 300,
    };
    fireEvent.pointerDown(node, event);
    act(() => vi.advanceTimersByTime(400));
    fireEvent.pointerMove(node, { ...event, clientY: 300 + dy });
    fireEvent.pointerUp(node, { ...event, clientY: 300 + dy });
  };
  const order = () =>
    within(top())
      .getAllByRole("button", { name: /^Move / })
      .map((b) => b.getAttribute("aria-label"));
  drag(button(/^MacBook Pro, live/), 140);
  expect(order()).toEqual([
    "Move studio",
    "Move MacBook Pro",
    "Move build",
    "Move nas",
  ]);
  tap(/^build, live/);
  drag(within(top()).getByText("Network"), -140);
  expect(order()).toEqual(["Move CPU", "Move Network", "Move Memory"]);
  fireEvent.change(picker(), { target: { value: "studio" } });
  const off = within(top()).getByText("Connection off");
  fireEvent.pointerDown(off, {
    button: 0,
    isPrimary: true,
    clientX: 180,
    clientY: 70,
  });
  fireEvent.pointerUp(off, {
    button: 0,
    isPrimary: true,
    clientX: 50,
    clientY: 70,
  });
  expect(picker()).toHaveValue("macbook-pro");
  expect(order()).toEqual([
    "Move CPU",
    "Move Network",
    "Move GPU",
    "Move Power & battery",
    "Move Memory",
  ]);
});

it("retains a machine's scroll position across a disconnected machine", () => {
  render(<IPhoneDemo />);
  tap(/^MacBook Pro, live/);
  const view = top().firstElementChild as HTMLElement;
  // A browser clamps the offset as soon as the tall list disappears.
  let offset = 0;
  Object.defineProperty(view, "scrollTop", {
    get: () => (view.querySelector("ul") ? offset : 0),
    set: (value: number) => {
      offset = value;
    },
  });
  view.scrollTop = 140;
  fireEvent.scroll(view);
  fireEvent.change(picker(), { target: { value: "studio" } });
  expect(view.scrollTop).toBe(0);
  fireEvent.change(picker(), { target: { value: "macbook-pro" } });
  expect(view.scrollTop).toBe(140);
});

it("stops edge scrolling at the original bottom even when the dragged card adds overflow", () => {
  render(<IPhoneDemo />);
  tap(/^MacBook Pro, live/);
  const view = top().firstElementChild as HTMLElement;
  Object.defineProperties(view, {
    scrollHeight: {
      get: () => (view.querySelector("[data-lifted]") ? 1500 : 900),
    },
    clientHeight: { value: 874 },
    offsetHeight: { value: 874 },
  });
  vi.spyOn(view, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 402, 874)
  );
  const card = within(top()).getByText("Network");
  const event = {
    button: 0,
    isPrimary: true,
    pointerId: 1,
    clientX: 180,
    clientY: 720,
  };
  fireEvent.pointerDown(card, event);
  act(() => vi.advanceTimersByTime(400));
  fireEvent.pointerMove(card, { ...event, clientY: 860 });
  act(() => vi.advanceTimersByTime(500));
  expect(view.scrollTop).toBe(26);
  fireEvent.pointerCancel(card, event);
});

it("describes the full dashboard range and fits both network directions into the phone", () => {
  render(<IPhoneDemo />);
  fireEvent.click(
    within(top()).getByRole("button", { name: /^MacBook Pro, live/ })
  );
  const phone = within(top());
  const chart = phone.getByRole("img", { name: /^Network,/ });
  expect(
    Array.from(
      chart.querySelectorAll("[data-bars] > div"),
      (row) => row.childElementCount
    )
  ).toEqual([60, 60]);
  expect(chart).toHaveAccessibleName(
    "Network, last 15 minutes: upload above, download below"
  );
  for (const name of ["CPU", "GPU"]) {
    expect(
      phone.getByRole("img", {
        name: new RegExp("^" + name + ", last 15 minutes, now"),
      })
    ).toBeVisible();
  }
});
