import { track } from "./analytics";
import { EVENTS } from "./events";
import { watchOutboundClicks } from "./outbound";

export function watchAnalyticsClicks(doc: Document): void {
  watchOutboundClicks(doc, (props) => track(EVENTS.outboundClicked, props));
  for (const link of doc.querySelectorAll<HTMLElement>(
    "[data-track-install]"
  )) {
    link.addEventListener("click", () =>
      track(EVENTS.downloadClicked, { from: link.dataset.trackInstall ?? "" })
    );
  }
}
