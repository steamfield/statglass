/** Item commands for retained entries and largest files. */
import type { SpaceTarget } from "@core/generated/types";
import { Check, Copy, Ellipsis, FolderSearch } from "lucide-react";
import type { ReactNode } from "react";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "~/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "~/components/ui/dropdown-menu";
import { cn } from "~/lib/utils";
/** Actions bound to one report. */
export interface SpaceItemActions {
  /** Show in Finder; `null` on a remote host, whose files this Mac can't show. */
  reveal: ((target: SpaceTarget) => void) | null;
  copied?: SpaceTarget | null;
  jump?: ((index: number) => void) | undefined;
  copyPath: (target: SpaceTarget) => void;
}

/** Keep copy feedback at its source, including after the menu closes. */
export function RowActions({
  name,
  target,
  actions,
}: {
  name: string;
  target: SpaceTarget;
  actions: SpaceItemActions;
}) {
  const { reveal, copied, jump } = actions;
  const checked =
    target.kind === "node"
      ? copied?.kind === "node" && target.id === copied.id
      : copied?.kind === "largest_file" && target.index === copied.index;
  const button =
    "grid size-6 place-items-center rounded-control text-fg-subtle opacity-0 outline-none hover:bg-selected hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring group-hover:opacity-100 group-focus-within:opacity-100";
  return (
    <div className="flex justify-end gap-0.5">
      {reveal && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className={cn(button, target.kind === "node" && "lg:hidden")}
              aria-label={`Actions for ${name}`}
              onClick={(e) => e.stopPropagation()}
            >
              <Ellipsis aria-hidden className="size-4" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" onClick={(e) => e.stopPropagation()}>
            {target.kind === "largest_file" && jump && (
              <DropdownMenuItem onSelect={() => jump(target.index)}>
                Show in Contents
              </DropdownMenuItem>
            )}
            <DropdownMenuItem onSelect={() => reveal(target)}>
              Show in Finder
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => actions.copyPath(target)}>
              Copy path
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {reveal && target.kind === "node" && (
        <button
          type="button"
          className={cn(button, "hidden lg:grid")}
          aria-label={`Show ${name} in Finder`}
          title="Show in Finder"
          onClick={(e) => {
            e.stopPropagation();
            reveal(target);
          }}
        >
          <FolderSearch aria-hidden className="size-3.5" />
        </button>
      )}
      <button
        type="button"
        className={cn(button, checked && "opacity-100")}
        aria-label={`Copy the path of ${name}`}
        title="Copy path"
        onClick={(e) => {
          e.stopPropagation();
          actions.copyPath(target);
        }}
      >
        {checked ? (
          <Check aria-hidden className="size-3.5" />
        ) : (
          <Copy aria-hidden className="size-3.5" />
        )}
      </button>
      <span role="status" className="sr-only">
        {checked ? "Path copied" : ""}
      </span>
    </div>
  );
}

/** The same commands are available by secondary click. */
export function ItemMenu({
  name,
  target,
  actions,
  children,
}: {
  name: string;
  target: SpaceTarget;
  actions: SpaceItemActions;
  children: ReactNode;
}) {
  const { reveal } = actions;
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent className="w-64">
        <ContextMenuLabel className="truncate">{name}</ContextMenuLabel>
        <ContextMenuSeparator />
        {target.kind === "largest_file" && actions.jump && (
          <ContextMenuItem onSelect={() => actions.jump?.(target.index)}>
            Show in Contents
          </ContextMenuItem>
        )}
        {reveal && (
          <ContextMenuItem onSelect={() => reveal(target)}>
            Show in Finder
          </ContextMenuItem>
        )}
        <ContextMenuItem onSelect={() => actions.copyPath(target)}>
          Copy path
        </ContextMenuItem>
        <ContextMenuSeparator />
        <p className="px-2 py-1.5 text-label text-muted-foreground">
          Deleting may not free space at once while local snapshots or clones
          still reference the data.
        </p>
      </ContextMenuContent>
    </ContextMenu>
  );
}
