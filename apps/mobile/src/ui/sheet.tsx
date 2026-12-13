import type { ReactNode } from "react";
import { Modal, Pressable, useWindowDimensions, View } from "react-native";
import { Button } from "./button";
import { useMotion } from "./motion";
import { Text } from "./text";

export function Sheet({
  visible,
  title,
  onClose,
  onDone,
  children,
}: {
  visible: boolean;
  title: string;
  onClose(): void;
  onDone?(): void;
  children: ReactNode;
}) {
  const { fontScale, width } = useWindowDimensions();
  const stacked = width / fontScale < (onDone ? 320 : 245);
  const { reduced } = useMotion();
  return (
    <Modal
      animationType={reduced ? "none" : "slide"}
      presentationStyle="pageSheet"
      visible={visible}
      allowSwipeDismissal
      onRequestClose={onClose}
    >
      <View
        accessibilityViewIsModal
        onAccessibilityEscape={onClose}
        className="flex-1 bg-popover px-4 pb-safe"
      >
        {stacked && (
          <Text variant="title" className="pt-2">
            {title}
          </Text>
        )}
        <View
          className={
            stacked && !onDone
              ? "flex-row justify-end"
              : "flex-row items-center justify-between gap-4 py-2"
          }
        >
          {onDone && <Button label="Cancel" variant="link" onPress={onClose} />}
          {!stacked && (
            <Text variant="title" className="shrink">
              {title}
            </Text>
          )}
          <Pressable
            accessibilityRole="button"
            className="min-h-touch min-w-touch items-center justify-center active:opacity-70"
            onPress={onDone ?? onClose}
          >
            <Text variant="body" weight="semibold">
              Done
            </Text>
          </Pressable>
        </View>
        {children}
      </View>
    </Modal>
  );
}
