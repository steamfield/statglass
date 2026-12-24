import { createMockTransport } from "@core/mock-transport";
import { screen } from "@testing-library/react";
import { renderWithProviders } from "@tests/test-utils";
import { expect, it, vi } from "vitest";
import { DockerPopoverSummary } from "./docker-popover-summary";

it("shows unavailable state independently of partial coverage and opens the monitored leader by identity", async () => {
  const transport = createMockTransport({
    scenarios: ["docker-200", "docker-unavailable"],
    historyRows: 1,
  });
  const getSettings = transport.getSettings;
  transport.getSettings = async () => {
    const settings = await getSettings();
    if (!settings.settings.docker) throw new Error("Missing Docker fixture");
    return {
      ...settings,
      settings: {
        ...settings.settings,
        docker: { ...settings.settings.docker, show_popover: true },
      },
    };
  };
  const open = vi.spyOn(transport, "openDashboard");
  const result = renderWithProviders(<DockerPopoverSummary />, { transport });
  const glance = await screen.findByRole("region", {
    name: "Containers",
  });
  expect(glance).toHaveTextContent("Unavailable · Partial coverage");
  expect(glance).toHaveTextContent("Observed");
  await result.user.click(
    screen.getByRole("button", {
      name: /Last observed highest CPU among monitored: worker/,
    })
  );
  expect(open).toHaveBeenCalledWith(
    "/dashboard/containers/mock-orbstack/container-0"
  );
  result.unmount();
  transport.dispose();
});
