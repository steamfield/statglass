const surfaces = [
  "header",
  "hero",
  "footer",
  "docs",
  "blog",
  "product_block",
  "playground",
  "page",
] as const;

export type OutboundProps = {
  destination: "github";
  target_repo: "steamfield/statglass";
  product: "statglass";
  surface: (typeof surfaces)[number];
  link_kind: "star" | "source";
};

function linkSurface(anchor: HTMLAnchorElement): OutboundProps["surface"] {
  const marker = anchor
    .closest("[data-track-surface]")
    ?.getAttribute("data-track-surface");
  const surface = surfaces.find((value) => value === marker);
  if (surface) return surface;
  if (anchor.closest("header")) return "header";
  if (anchor.closest("footer")) return "footer";

  const path = anchor.ownerDocument.location?.pathname;
  if (path?.startsWith("/docs")) return "docs";
  if (path?.startsWith("/blog")) return "blog";
  return "page";
}

export function githubIntent(anchor: HTMLAnchorElement): OutboundProps | null {
  let url: URL;
  try {
    url = new URL(anchor.href);
  } catch {
    return null;
  }
  if (url.host !== "github.com" && url.host !== "www.github.com") return null;

  const [, owner, repo, section, next, action] = url.pathname.split("/");
  if (!owner || !repo) return null;
  const targetRepo = `${owner.toLowerCase()}/${repo.toLowerCase().replace(/\.git$/, "")}`;
  if (targetRepo !== "steamfield/statglass") return null;
  if (
    section === "releases" &&
    (next === "download" || (next === "latest" && action === "download"))
  ) {
    return null;
  }

  return {
    destination: "github",
    target_repo: targetRepo,
    product: "statglass",
    surface: linkSurface(anchor),
    link_kind: anchor.closest('[data-part="github-star"]') ? "star" : "source",
  };
}

const watchedDocuments = new WeakSet<Document>();

export function watchOutboundClicks(
  doc: Document,
  send: (props: OutboundProps) => void
): void {
  if (watchedDocuments.has(doc)) return;
  watchedDocuments.add(doc);

  const onClick = (event: MouseEvent) => {
    if (event.type === "auxclick" && event.button !== 1) return;
    if (!(event.target instanceof Element)) return;
    const anchor = event.target.closest("a[href]");
    if (!(anchor instanceof HTMLAnchorElement)) return;

    const props = githubIntent(anchor);
    if (props) send(props);
  };
  const options = { capture: true, passive: true };
  doc.addEventListener("click", onClick, options);
  doc.addEventListener("auxclick", onClick, options);
}
