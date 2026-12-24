import { act, screen, waitFor, within } from "@testing-library/react";
import { type SettingsTabId, settingsHref } from "~/lib/settings-links";
import {
  type RenderWithProvidersOptions,
  renderWithProviders,
} from "../../../../../tests/test-utils";
import { SETTINGS_CATALOG } from "./_lib/catalog";
import SettingsRoute from "./route";

const renderOn = (
  tab: SettingsTabId,
  options: RenderWithProvidersOptions = {}
) =>
  renderWithProviders(<SettingsRoute />, {
    route: settingsHref(tab),
    ...options,
  });

const searchField = () =>
  screen.getByRole("textbox", { name: "Search settings" });

/** Types a query into the search field once the page has loaded. */
async function search(
  user: ReturnType<typeof renderOn>["user"],
  query: string
) {
  await screen.findAllByRole("heading", { level: 2 });
  await user.type(searchField(), query);
}

const row = (id: string) =>
  document.querySelector(`[data-settings-row="${id}"]`);

const rowsOnPage = () =>
  [...document.querySelectorAll("[data-settings-row]")].map(
    (el) => el.getAttribute("data-settings-row") ?? ""
  );

/** Every catalog row id not on `tab`. */
const rowsOffTab = (tab: SettingsTabId) =>
  SETTINGS_CATALOG.filter((s) => s.tab !== tab).flatMap((s) =>
    s.rows.map((r) => r.id)
  );

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

describe("Settings search", () => {
  it("shows the Appearance row with its working control for “dark”", async () => {
    const { user, transport } = renderOn("monitoring");
    await search(user, "dark");

    expect(await screen.findByRole("status")).toHaveTextContent(
      "1 setting matches “dark”"
    );
    expect(row("appearance")).toBeVisible();
    expect(row("launch-at-login")).not.toBeVisible();
    expect(
      rowsOnPage().filter((id) => rowsOffTab("general").includes(id))
    ).toEqual([]);

    const group = screen.getByRole("radiogroup", { name: "Appearance" });
    await user.click(within(group).getByRole("radio", { name: "Dark" }));
    await waitFor(() =>
      expect(transport.calls).toContainEqual({
        command: "update_settings",
        args: [{ general: { appearance: "dark" } }],
      })
    );
  });

  it("finds Sample interval for “refresh”", async () => {
    const { user } = renderOn("general");
    await search(user, "refresh");
    await waitFor(() => expect(row("sample-interval")).toBeVisible());
    expect(row("performance-mode")).not.toBeVisible();
    expect(screen.getByRole("status")).toHaveTextContent(
      "1 setting matches “refresh”"
    );
  });

  it("finds Allow remote monitoring for “ssh”", async () => {
    const { user } = renderOn("general");
    await search(user, "ssh");
    expect(
      await screen.findByRole("switch", { name: "Allow remote monitoring" })
    ).toBeVisible();
    expect(screen.getByRole("status")).toHaveTextContent(
      "1 setting matches “ssh”"
    );
  });

  it("shows paired devices and pending updates only with the row they belong to", async () => {
    const { user } = renderOn("general");
    await search(user, "install");
    await waitFor(() => expect(row("device-access")).toBeVisible());
    expect(await screen.findByText("Lab Mini")).toBeVisible();
    expect(
      await screen.findByRole("button", {
        name: "Revoke Home iPhone",
        hidden: true,
      })
    ).not.toBeVisible();

    await user.clear(searchField());
    await user.type(searchField(), "paired");
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Revoke Home iPhone" })
      ).toBeVisible()
    );
    expect(screen.getByText("Lab Mini")).not.toBeVisible();
  });

  it("changes a unit in place: “fahrenheit”, then °F", async () => {
    const { user, transport } = renderOn("feedback");
    await search(user, "fahrenheit");
    await user.click(await screen.findByRole("radio", { name: "°F" }));
    await waitFor(() =>
      expect(transport.calls).toContainEqual({
        command: "update_settings",
        args: [{ units: { temperature: "fahrenheit" } }],
      })
    );
  });

  it("counts the matches in a status line", async () => {
    const { user } = renderOn("general");
    await search(user, "iphone");
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(
        "3 settings match “iphone”"
      )
    );
  });

  it("says when nothing matches and offers queries to try", async () => {
    const { user } = renderOn("general");
    await search(user, "zebra");
    expect(screen.getByRole("status")).toHaveTextContent(
      "No settings match “zebra”."
    );
    expect(screen.getByRole("link", { name: "Alerts" })).toHaveAttribute(
      "href",
      "/dashboard/alerts"
    );
    expect(screen.getByRole("link", { name: "Hosts" })).toHaveAttribute(
      "href",
      "/dashboard/hosts"
    );
    expect(rowsOnPage()).toEqual([]);

    const chips = ["appearance", "interval", "history", "iphone"];
    for (const chip of chips) {
      expect(screen.getByRole("button", { name: chip })).toBeInTheDocument();
    }
    await user.click(screen.getByRole("button", { name: "interval" }));
    expect(searchField()).toHaveValue("interval");
    expect(searchField()).toHaveFocus();
    await waitFor(() => expect(row("sample-interval")).toBeVisible());
  });

  it("returns to the open tab on Escape and on the clear button", async () => {
    const { user, router } = renderOn("history");
    await search(user, "dark");
    expect(screen.queryByRole("tabpanel")).toBeNull();

    await user.keyboard("{Escape}");
    expect(searchField()).toHaveValue("");
    expect(
      await screen.findByRole("heading", { name: "Clear history" })
    ).toBeInTheDocument();
    expect(screen.getByRole("tabpanel")).toBeInTheDocument();

    await user.type(searchField(), "dark");
    await user.click(screen.getByRole("button", { name: "Clear search" }));
    expect(searchField()).toHaveValue("");
    expect(
      await screen.findByRole("heading", { name: "Clear history" })
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(settingsHref("history"));
  });

  it.each(["{Meta>}f{/Meta}", "{Control>}f{/Control}"])(
    "focuses and selects the field on %s",
    async (shortcut) => {
      const { user } = renderOn("general");
      await search(user, "dark");
      (document.activeElement as HTMLElement | null)?.blur();

      await user.keyboard(shortcut);
      const field = searchField() as HTMLInputElement;
      expect(field).toHaveFocus();
      expect([field.selectionStart, field.selectionEnd]).toEqual([0, 4]);
    }
  );

  it("keeps Ctrl+F in the field for the cursor, and ignores ⌘⇧F", async () => {
    const { user } = renderOn("general");
    await search(user, "dark");
    const field = searchField() as HTMLInputElement;
    field.setSelectionRange(4, 4);
    await user.keyboard("{Control>}f{/Control}");
    expect([field.selectionStart, field.selectionEnd]).toEqual([4, 4]);

    act(() => field.blur());
    await user.keyboard("{Meta>}{Shift>}f{/Shift}{/Meta}");
    expect(field).not.toHaveFocus();
  });
});

describe("Settings search navigation", () => {
  it("opens the first result on Return", async () => {
    const { user, router } = renderOn("general");
    await search(user, "refresh");
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(settingsHref("monitoring"))
    );
    expect(searchField()).toHaveValue("");
    await waitFor(() =>
      expect(row("sample-interval")?.scrollIntoView).toHaveBeenCalled()
    );
  });

  it("does nothing on Return when the only match never renders", async () => {
    const { user, router } = renderOn("general", {
      transportOptions: { scenarios: ["no-process-network"] },
    });
    await search(user, "network history");
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(
        "No settings match “network history”."
      )
    );
    await user.keyboard("{Enter}");
    expect(searchField()).toHaveValue("network history");
    expect(router.state.location.pathname).toBe(settingsHref("general"));
  });

  it("leaves search for a reason link to a row on the same tab", async () => {
    const { user } = renderOn("general");
    await user.click(
      await screen.findByRole("switch", {
        name: "Check for updates automatically",
      })
    );
    await search(user, "install");
    const install = row("install-updates") as HTMLElement;
    await waitFor(() => expect(install).toBeVisible());
    await user.click(
      within(install).getByRole("link", {
        name: "Check for updates automatically",
      })
    );
    expect(searchField()).toHaveValue("");
    await waitFor(() =>
      expect(row("check-updates")?.scrollIntoView).toHaveBeenCalled()
    );
  });

  it("adds no history entry when the open tab is clicked to leave search", async () => {
    const { user, router } = renderOn("general");
    await search(user, "dark");
    const key = router.state.location.key;
    await user.click(screen.getByRole("tab", { name: "General" }));
    expect(searchField()).toHaveValue("");
    expect(router.state.location.key).toBe(key);
  });

  it("does nothing on Return without a match", async () => {
    const { user, router } = renderOn("general");
    await search(user, "zebra");
    await user.keyboard("{Enter}");
    expect(searchField()).toHaveValue("zebra");
    expect(router.state.location.pathname).toBe(settingsHref("general"));
  });

  it.each([
    ["the open tab", "General", "Startup"],
    ["another tab", "History", "Clear history"],
  ])("leaves search for %s when it is clicked", async (_, name, heading) => {
    const { user } = renderOn("general");
    await search(user, "dark");
    expect(await screen.findByText(/“dark”/)).toBeVisible();
    await user.click(screen.getByRole("tab", { name }));
    expect(
      await screen.findByRole("heading", { name: heading })
    ).toBeInTheDocument();
    expect(searchField()).toHaveValue("");
    expect(screen.queryByText(/“dark”/)).toBeNull();
  });

  it("dims the tabs out of the Tab order but keeps them announced", async () => {
    const { user } = renderOn("general");
    await search(user, "dark");
    const tabs = screen.getAllByRole("tab");
    expect(tabs).toHaveLength(6);
    for (const tab of tabs) {
      expect(tab).not.toHaveAttribute("aria-controls");
    }
    // From the field: past its clear button, then into the results.
    await user.tab();
    expect(screen.getByRole("button", { name: "Clear search" })).toHaveFocus();
    await user.tab();
    expect(document.activeElement).not.toHaveAttribute("role", "tab");
    expect(screen.getByRole("status").parentElement).toContainElement(
      document.activeElement as HTMLElement
    );
  });

  it("leaves search when a link changes the tab", async () => {
    const { user, router } = renderOn("general");
    await search(user, "dark");
    await act(() => router.navigate(settingsHref("feedback")));
    expect(searchField()).toHaveValue("");
    expect(await screen.findByRole("tabpanel")).toBeInTheDocument();

    await act(() => router.navigate(settingsHref("general")));
    expect(searchField()).toHaveValue("");
    expect(
      await screen.findByRole("heading", { name: "Startup" })
    ).toBeVisible();
  });

  it("opens a group's tab focused on its first match and leaves search", async () => {
    const { user, router } = renderOn("general");
    await search(user, "ssh");
    await user.click(
      await screen.findByRole("link", { name: "Open in Access" })
    );
    expect(searchField()).toHaveValue("");
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(settingsHref("access"))
    );
    await waitFor(() => expect(screen.getByRole("tabpanel")).toHaveFocus());
    // The focus link is consumed once the row scrolls into view.
    await waitFor(() =>
      expect(row("remote-monitoring")?.scrollIntoView).toHaveBeenCalled()
    );
  });

  it("neither shows nor counts a match its panel leaves out", async () => {
    // Without per-app network the History panel has no Network history row.
    const { user } = renderOn("general", {
      transportOptions: { scenarios: ["no-process-network"] },
    });
    await search(user, "network history");
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(
        "No settings match “network history”."
      )
    );
    expect(row("network-history")).toBeNull();
    expect(screen.queryByRole("link", { name: "Open in History" })).toBeNull();
  });
});
