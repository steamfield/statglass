import { useSettings } from "~/stores/settings-store";
import { AppearancePanel } from "../appearance-panel";
import { StartupPanel } from "../startup-panel";
import { UnitsPanel } from "../units-panel";
import { UpdatesPanel } from "../updates-panel";

/** General: Updates, Startup, Appearance, Units. */
export function GeneralTab() {
  const settings = useSettings((s) => s);
  if (!settings) return null;
  return (
    <>
      <UpdatesPanel general={settings.general} />
      <StartupPanel general={settings.general} />
      <AppearancePanel general={settings.general} />
      <UnitsPanel units={settings.units} />
    </>
  );
}
