/** Update preference and network disclosures for the last setup step. */
import {
  approxSize,
  DEFAULT_SERIES,
  retentionProjection,
  sizeLimitLabel,
} from "@core/history-projection";
import { useState } from "react";
import { Button } from "~/components/ui/button";
import { Switch } from "~/components/ui/switch";
import { useSeriesCount } from "~/stores/live-selectors";
import { FIELD_LABEL } from "~/widgets/lib/classes";
import { OnboardingFrame } from "./onboarding-frame";

const HISTORY_DIR = "~/Library/Application Support/com.tryopendata.statglass/";

/**
 * Step 2 of 2, "Updates and privacy" (plan 4.16, D-028; it reuses step
 * 1's frame, list well and controls). One switch, then a
 * plain statement about telemetry and where history lives.
 */
export function PrivacyStep({
  initialCheckUpdates,
  retentionDays,
  sizeLimitMb,
  busy,
  onDone,
}: {
  initialCheckUpdates: boolean;
  retentionDays: number;
  sizeLimitMb: number;
  busy: boolean;
  onDone: (checkUpdates: boolean) => void;
}) {
  const [checkUpdates, setCheckUpdates] = useState(initialCheckUpdates);
  const series = useSeriesCount() ?? DEFAULT_SERIES;
  const projection = retentionProjection(
    retentionDays,
    sizeLimitMb * 1e6,
    series
  );
  const sizeText =
    projection.limitedDays === null
      ? `takes about ${approxSize(projection.bytes)} for ${retentionDays} days, with a ${sizeLimitLabel(sizeLimitMb)} size limit`
      : `stays under ${sizeLimitLabel(sizeLimitMb)}, about ${projection.limitedDays} days`;

  return (
    <OnboardingFrame
      step={2}
      title="Updates and privacy"
      sub="Local monitoring works offline. You decide whether StatGlass checks for updates."
      footer={
        <>
          <span className="flex-1" />
          <Button disabled={busy} onClick={() => onDone(checkUpdates)}>
            Done
          </Button>
        </>
      }
    >
      <div className="flex max-w-[560px] flex-col gap-6">
        <div className="flex flex-col gap-2">
          <span className={FIELD_LABEL}>Updates</span>
          <div className="flex items-center gap-2.5 rounded-tile border border-border bg-well px-3 py-2.5">
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <label htmlFor="onboarding-updates" className="text-body">
                Check for updates automatically
              </label>
              <span className="font-normal text-label text-muted-foreground">
                StatGlass checks GitHub for new releases. You can turn this off
                any time in Settings.
              </span>
            </div>
            <Switch
              id="onboarding-updates"
              checked={checkUpdates}
              onCheckedChange={setCheckUpdates}
            />
          </div>
        </div>
        <div className="flex flex-col gap-2">
          <span className={FIELD_LABEL}>Privacy</span>
          <p className="font-normal text-body text-fg-subtle leading-relaxed">
            StatGlass has no telemetry. This Mac stores history in{" "}
            <span className="figures whitespace-nowrap text-foreground text-small">
              {HISTORY_DIR}
            </span>
            . History {sizeText}.
          </p>
          <p className="font-normal text-body text-fg-subtle leading-relaxed">
            When a view needs network addresses, each host, including this Mac,
            may contact api.ipify.org to look up its own public IP address, even
            when update checks are off.
          </p>
        </div>
      </div>
    </OnboardingFrame>
  );
}
