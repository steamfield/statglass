import { expect, it } from "vitest";
import {
  githubIntent,
  type OutboundProps,
  watchOutboundClicks,
} from "./outbound";

const repo = "https://github.com/steamfield/statglass";
const source = {
  destination: "github",
  target_repo: "steamfield/statglass",
  product: "statglass",
  surface: "page",
  link_kind: "source",
} satisfies OutboundProps;

function watch(html: string) {
  const doc = document.implementation.createHTMLDocument();
  doc.body.innerHTML = html;
  const sent: OutboundProps[] = [];
  const send = (props: OutboundProps) => sent.push(props);
  watchOutboundClicks(doc, send);
  return { doc, sent, send };
}

function activate(target: Element, type = "click", button = 0) {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    button,
  });
  target.dispatchEvent(event);
  return event;
}

it("reports a header star button when an icon inside it is clicked", () => {
  const { doc, sent } = watch(`
    <header><div data-part="github-star"><a href="${repo}"><svg><path /></svg></a></div></header>
  `);
  activate(doc.querySelector("path")!);
  expect(sent).toEqual([{ ...source, surface: "header", link_kind: "star" }]);
});

it("reports a footer releases link with only the canonical repo slug", () => {
  const { doc, sent } = watch(`
    <footer><a href="https://www.github.com/Steamfield/StatGlass.GIT/releases?ref=example#readme">Releases</a></footer>
  `);
  activate(doc.querySelector("a")!);
  expect(sent).toEqual([{ ...source, surface: "footer" }]);
});

it("uses the nearest surface marker before the header fallback", () => {
  const { doc, sent } = watch(`
    <header data-track-surface="product_block"><div data-track-surface="hero">
      <a href="${repo}/releases/tag/v1">Source</a>
    </div></header>
  `);
  activate(doc.querySelector("a")!);
  expect(sent).toEqual([{ ...source, surface: "hero" }]);
});

it("uses the current docs or blog path when the nearest surface marker is invalid", () => {
  const root = document.createElement("div");
  root.innerHTML = `<div data-track-surface="hero"><a data-track-surface="unknown" href="${repo}">Source</a></div>`;
  const anchor = root.querySelector("a")!;
  const originalUrl = location.href;
  try {
    history.replaceState(null, "", "/docs/install");
    expect(githubIntent(anchor)).toEqual({ ...source, surface: "docs" });
    history.replaceState(null, "", "/blog/article");
    expect(githubIntent(anchor)).toEqual({ ...source, surface: "blog" });
  } finally {
    history.replaceState(null, "", originalUrl);
  }
});

it("reports one middle click and ignores a right click on a link added later", () => {
  const { doc, sent } = watch("");
  doc.body.innerHTML = `<a href="${repo}/blob/main/LICENSE">License</a>`;
  const anchor = doc.querySelector("a")!;
  activate(anchor, "auxclick", 1);
  expect(sent).toEqual([source]);
  activate(anchor, "auxclick", 2);
  expect(sent).toEqual([source]);
});

it.each([
  ["an unlisted repository", "https://github.com/example.invalid/not-a-repo"],
  ["a GitHub profile", "https://github.com/steamfield"],
  [
    "a lookalike host",
    "https://github.com.example.invalid/steamfield/statglass",
  ],
  ["a GitHub API URL", "https://api.github.com/steamfield/statglass"],
  ["a versioned release asset", `${repo}/releases/download/v1/StatGlass.dmg`],
  ["a latest release asset", `${repo}/releases/latest/download/StatGlass.dmg`],
  ["an unparsable URL", "https://[invalid"],
])("ignores %s", (_description, href) => {
  const { doc, sent } = watch(`<a href="${href}">Link</a>`);
  activate(doc.querySelector("a")!);
  expect(sent).toEqual([]);
});

it("reports a click once when registration is repeated", () => {
  const { doc, sent, send } = watch(`<a href="${repo}">Source</a>`);
  watchOutboundClicks(doc, send);
  activate(doc.querySelector("a")!);
  expect(sent).toEqual([source]);
});

it("captures before bubbling and leaves the click's default action alone", () => {
  const { doc, sent } = watch(`<a href="${repo}"><span>Source</span></a>`);
  const label = doc.querySelector("span")!;
  label.addEventListener("click", (event) => event.stopPropagation());
  const event = activate(label);
  expect(sent).toEqual([source]);
  expect(event.defaultPrevented).toBe(false);
});
