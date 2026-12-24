/** The compact/expanded props every popover card takes, shared with the Containers card. */
export interface PresentationProps {
  /** Show the one-line form. */
  compact?: boolean;
  /** Switches between the two forms; without it the card has no toggle. */
  onToggle?: (() => void) | undefined;
}
