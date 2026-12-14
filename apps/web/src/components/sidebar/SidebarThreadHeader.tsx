import { useAtomValue } from "@effect/atom-react";
import { ThreadSearchSort, type EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import {
  ArrowDownWideNarrowIcon,
  HistoryIcon,
  MonitorCheckIcon,
  MonitorIcon,
  SearchIcon,
  SquarePenIcon,
  XIcon,
} from "lucide-react";
import {
  type ComponentProps,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefObject,
} from "react";

import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/scroll-area";
import { SidebarInput, SidebarMenuButton } from "../ui/sidebar";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuTrigger,
  MenuPopup,
  MenuItem,
  MenuItemLabel,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuSeparator,
} from "../ui/menu";
import { useIsClientHostEnvironment } from "~/state/clientHostEnvironment";
import { localEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { textDirection } from "~/textDirection";
import { useSearchQueryHistoryStore } from "../../searchQueryHistoryStore";

interface EnvironmentScopeProps {
  ids: readonly EnvironmentId[];
  labels: ReadonlyMap<EnvironmentId, string>;
  selectedId: EnvironmentId | null;
  onChange: (id: EnvironmentId | null) => void;
}

function SidebarEnvironmentScopeMenu({ ids, labels, selectedId, onChange }: EnvironmentScopeProps) {
  const gt = useGT();
  const hostId = useAtomValue(localEnvironmentIdAtom);
  const localId = useIsClientHostEnvironment(hostId) ? hostId : null;
  if (ids.length < 2) return null;
  const label = (id: EnvironmentId) =>
    id === localId ? gt`This computer` : (labels.get(id) ?? id);
  const remoteIds = ids
    .filter((id) => id !== localId)
    .sort((a, b) => label(a).localeCompare(label(b)));
  const option = (id: EnvironmentId | null) => (
    <MenuRadioItem key={id ?? ""} value={id} closeOnClick>
      <span className="flex items-center gap-2">
        <span className="flex-1 truncate" dir="auto">
          {id === null ? gt`All environments` : label(id)}
        </span>
        <MenuRadioItemIndicator />
      </span>
    </MenuRadioItem>
  );
  return (
    <Menu>
      <MenuTrigger
        render={
          <SidebarHeaderIconButton
            label={selectedId === null ? gt`Environments` : label(selectedId)}
            isActive={selectedId !== null}
          />
        }
      >
        {selectedId === null ? <MonitorIcon /> : <MonitorCheckIcon />}
      </MenuTrigger>
      <MenuPopup align="end" className="min-w-48 max-w-72">
        <MenuRadioGroup value={selectedId} onValueChange={onChange}>
          {localId !== null && ids.includes(localId) ? option(localId) : null}
          {option(null)}
          <MenuSeparator />
          <ScrollArea
            className="h-auto max-h-[clamp(4rem,calc(var(--available-height)-5rem),17.5rem)]"
            alwaysShowVerticalScrollbar
            focusRing={false}
            observeContent
          >
            {remoteIds.map(option)}
          </ScrollArea>
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
}

export interface SidebarThreadHeaderProps {
  hasProjects: boolean;
  environmentScope: EnvironmentScopeProps;
  projectScope: ReactNode;
  onNewThread: (event: ReactMouseEvent) => void;
  newThreadDisabled: boolean;
  newThreadShortcutLabel: string | null | undefined;
  newThreadInProjectShortcutLabel: string | null | undefined;
  showNewThreadInProjectHint: boolean;
  searchInputRef: RefObject<HTMLInputElement | null>;
  searchQuery: string;
  searchSort: ThreadSearchSort;
  onSearchSortChange: (sort: ThreadSearchSort) => void;
  onSearchQueryChange: (value: string) => void;
  onSearchKeyDown: (event: ReactKeyboardEvent<HTMLInputElement>) => void;
  isSearching: boolean;
  searchResultCount: number;
  activeSearchResultIndex: number;
  onClearSearch: () => void;
}

export function SidebarThreadHeader({
  hasProjects,
  environmentScope,
  projectScope,
  onNewThread,
  newThreadDisabled,
  newThreadShortcutLabel,
  newThreadInProjectShortcutLabel,
  showNewThreadInProjectHint,
  searchInputRef,
  searchQuery,
  searchSort,
  onSearchSortChange,
  onSearchQueryChange,
  onSearchKeyDown,
  isSearching,
  searchResultCount,
  activeSearchResultIndex,
  onClearSearch,
}: SidebarThreadHeaderProps) {
  const gt = useGT();
  const history = useSearchQueryHistoryStore();
  const sortLabels = {
    relevance: gt`Relevance`,
    recent: gt`Recently used`,
    created: gt`Date created`,
    title: gt`Thread name`,
    project: gt`Project name`,
  } satisfies Record<ThreadSearchSort, string>;
  const resultsVisible = isSearching && searchResultCount > 0;
  // Shrinking results can remove the active option; never leave aria-activedescendant pointing at it.
  const activeResultExists = resultsVisible && activeSearchResultIndex < searchResultCount;
  const newThreadLabel = newThreadShortcutLabel
    ? gt`New thread (${{ shortcut: newThreadShortcutLabel }})`
    : gt`New thread`;

  return (
    <div className="isolate flex items-center gap-1">
      <div className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-sm font-medium text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-within:bg-sidebar-row-hover focus-within:text-sidebar-foreground focus-within:ring-1 focus-within:ring-inset focus-within:ring-ring/70">
        <SearchIcon className="size-4 shrink-0 text-(--sidebar-icon-color)" />
        <SidebarInput
          ref={searchInputRef}
          nativeInput
          type="search"
          dir={textDirection(searchQuery) ?? "auto"}
          value={searchQuery}
          onChange={(event) => onSearchQueryChange(event.currentTarget.value)}
          onKeyDown={onSearchKeyDown}
          placeholder={gt({ context: "search field placeholder" })`Search`}
          aria-label={gt`Search threads`}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={resultsVisible}
          aria-controls={resultsVisible ? "sidebar-thread-search-results" : undefined}
          aria-activedescendant={
            activeResultExists
              ? `sidebar-thread-search-result-${activeSearchResultIndex}`
              : undefined
          }
          className="min-w-0 flex-1"
        />
        <div className="flex shrink-0 items-center gap-0.5">
          <Menu>
            <MenuTrigger
              render={
                <Button
                  size="icon-micro"
                  variant={searchSort === "relevance" ? "ghost-muted" : "secondary"}
                  aria-label={gt`Sort search results`}
                  title={gt`Sort by: ${{ order: sortLabels[searchSort] }}`}
                />
              }
            >
              <ArrowDownWideNarrowIcon />
            </MenuTrigger>
            <MenuPopup align="end" finalFocus={searchInputRef} className="min-w-44">
              <MenuGroup>
                <MenuGroupLabel>{gt`Sort by`}</MenuGroupLabel>
                <MenuRadioGroup value={searchSort} onValueChange={onSearchSortChange}>
                  {ThreadSearchSort.literals.map((value) => (
                    <MenuRadioItem key={value} value={value} closeOnClick>
                      <span className="flex items-center justify-between gap-3">
                        <MenuItemLabel>{sortLabels[value]}</MenuItemLabel>
                        <MenuRadioItemIndicator />
                      </span>
                    </MenuRadioItem>
                  ))}
                </MenuRadioGroup>
              </MenuGroup>
            </MenuPopup>
          </Menu>
          {history.queries.length > 0 ? (
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    size="icon-micro"
                    variant="ghost-muted"
                    aria-label={gt`Recent searches`}
                  />
                }
              >
                <HistoryIcon className="size-3" />
              </MenuTrigger>
              <MenuPopup align="end" finalFocus={searchInputRef}>
                {history.queries.map((query) => (
                  <MenuItem key={query} onClick={() => onSearchQueryChange(query)}>
                    <MenuItemLabel dir={textDirection(query)}>{query}</MenuItemLabel>
                  </MenuItem>
                ))}
                <MenuSeparator />
                <MenuItem
                  onClick={() => {
                    onSearchQueryChange("");
                    history.clear();
                  }}
                >
                  <MenuItemLabel>{gt`Clear search history`}</MenuItemLabel>
                </MenuItem>
              </MenuPopup>
            </Menu>
          ) : null}
          {isSearching ? (
            <Button
              type="button"
              size="icon-micro"
              variant="ghost-muted"
              className="shrink-0"
              aria-label={gt`Clear thread search`}
              onClick={() => {
                onClearSearch();
                searchInputRef.current?.focus();
              }}
            >
              <XIcon className="size-3" />
            </Button>
          ) : null}
        </div>
      </div>
      <div className="flex shrink-0 items-center">
        <SidebarEnvironmentScopeMenu {...environmentScope} />
        {hasProjects ? projectScope : null}
        <SidebarHeaderIconButton
          label={gt`New thread`}
          tooltip={
            showNewThreadInProjectHint ? (
              <span className="flex flex-col gap-0.5">
                <span>{newThreadLabel}</span>
                <span className="text-muted-foreground">
                  {newThreadInProjectShortcutLabel
                    ? gt`New thread in current project: Shift+click (${{ shortcut: newThreadInProjectShortcutLabel }})`
                    : gt`New thread in current project: Shift+click`}
                </span>
              </span>
            ) : (
              newThreadLabel
            )
          }
          disabled={newThreadDisabled}
          onClick={onNewThread}
        >
          <SquarePenIcon />
        </SidebarHeaderIconButton>
      </div>
    </div>
  );
}

export function SidebarHeaderIconButton({
  label,
  tooltip = label,
  className,
  children,
  ...rest
}: {
  label: string;
  tooltip?: ReactNode;
  className?: string | undefined;
  children?: ReactNode;
} & Omit<
  ComponentProps<typeof SidebarMenuButton>,
  "children" | "className" | "tooltip" | "aria-label"
>) {
  return (
    <SharedTooltipTrigger
      render={
        <SidebarMenuButton
          size="icon"
          type="button"
          aria-label={label}
          {...rest}
          className={cn("relative size-7 shrink-0 not-pointer-fine:overflow-visible", className)}
        />
      }
      label={tooltip}
    >
      {children}
      <span
        aria-hidden
        className="absolute left-1/2 top-1/2 -z-10 size-[max(100%,3rem)] -translate-1/2 pointer-fine:hidden"
      />
    </SharedTooltipTrigger>
  );
}
