/** Reviews the Mac's proposed changes and offers removal of hosts it dropped. */
import { commandErrorText } from "@core/command-error";
import type {
  BundleReconcile,
  HostId,
  HostRecord,
} from "@core/generated/types";
import { useState } from "react";
import { View } from "react-native";
import { usePhoneSettings } from "@/data/phone-settings";
import { confirmHostRemoval } from "@/settings/host-removal";
import { Button } from "@/ui/button";
import { Card } from "@/ui/card";
import { Text } from "@/ui/text";
import {
  type HandoverTransport,
  useApplyHandover,
  useRemoveHandoverHost,
} from "./apply";
import { HostChoices, UnavailableHosts, useHostSelection } from "./choices";

/**
 * Lets the user apply host changes before deciding which marked hosts to remove.
 * @throws {Error} When the query or settings provider is missing.
 */
export function UpdateSelection({
  core,
  diff,
  roster,
  cancel,
  done,
}: {
  core: HandoverTransport;
  diff: BundleReconcile;
  roster: HostRecord[];
  cancel(): void;
  done(applied: boolean): void;
}) {
  const names = usePhoneSettings((settings) => settings.hostNames);
  const { excluded, selected, toggle } = useHostSelection(diff.new);
  const [removed, setRemoved] = useState(diff.removed);
  const apply = useApplyHandover(core, diff.preview_id);
  const remove = useRemoveHandoverHost(core);
  const busy = apply.isPending || remove.isPending;
  const hasDiff =
    diff.new.length + diff.changed.length + diff.removed.length > 0;
  const hasChanges =
    selected.length + diff.changed.length + diff.removed.length > 0;
  const applied = apply.isSuccess;
  const error = apply.error ?? remove.error;
  const hostName = (id: HostId) =>
    names[id] ?? roster.find((host) => host.id === id)?.display_name ?? id;

  function requestRemoval(id: HostId) {
    confirmHostRemoval(hostName(id), () => {
      remove.mutate(id, {
        onSuccess: () =>
          setRemoved((hosts) => hosts.filter((host) => host !== id)),
      });
    });
  }

  return (
    <>
      <Text variant="title">
        {applied ? "Hosts updated" : "Review host updates"}
      </Text>
      {!hasDiff && (
        <Text variant="body">There are no host changes to apply.</Text>
      )}
      {!applied && diff.new.length > 0 && (
        <>
          <Text variant="label">Add hosts</Text>
          <HostChoices
            hosts={diff.new}
            excluded={excluded}
            disabled={busy}
            toggle={toggle}
          />
        </>
      )}
      {!applied && diff.changed.length > 0 && (
        <View className="gap-2">
          <Text variant="label">Changes to existing hosts</Text>
          {diff.changed.map((id) => (
            <Text key={id} variant="body">
              {hostName(id)}
            </Text>
          ))}
        </View>
      )}
      {removed.map((id) => (
        <Card key={id} padding="lg" className="gap-2">
          <Text variant="body">{hostName(id)}</Text>
          <Text variant="caption">Removed on your Mac</Text>
          {applied && (
            <Button
              label={
                remove.isPending && remove.variables === id
                  ? "Removing…"
                  : `Remove ${hostName(id)}`
              }
              variant="secondary"
              disabled={busy}
              onPress={() => requestRemoval(id)}
            />
          )}
        </Card>
      ))}
      <UnavailableHosts hosts={diff.unavailable} />
      {error && (
        <Text variant="body" accessibilityRole="alert" tone="destructive">
          {commandErrorText(
            error,
            "Couldn’t save the host changes. Try again."
          )}
        </Text>
      )}
      {applied || !hasDiff ? (
        <Button label="Done" disabled={busy} onPress={() => done(applied)} />
      ) : (
        <>
          <Button
            label={apply.isPending ? "Applying…" : "Apply updates"}
            disabled={busy || !hasChanges}
            onPress={() => apply.mutate(selected)}
          />
          <Button
            label="Cancel"
            variant="secondary"
            disabled={busy}
            onPress={cancel}
          />
        </>
      )}
    </>
  );
}
