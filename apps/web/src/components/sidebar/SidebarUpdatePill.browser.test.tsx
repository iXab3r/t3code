import type { DesktopUpdateState } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, render, stubGlobal } from "../../../test/render";
import { SidebarUpdatePill } from "./SidebarUpdatePill";
import type { UpdateEverythingRow } from "./updateEverything.logic";

const mocks = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  return {
    version: 0,
    isElectron: true,
    update: null as DesktopUpdateState | null,
    hasUpdates: false,
    hasProviderUpdates: false,
    hasAppUpdates: false,
    rows: [] as ReadonlyArray<UpdateEverythingRow>,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    notify: () => {
      mocks.version += 1;
      for (const listener of listeners) listener();
    },
  };
});
vi.mock("../../state/desktopUpdate", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/desktopUpdate")>()),
  useDesktopUpdateState: (await import("react")).useSyncExternalStore.bind(
    null,
    mocks.subscribe,
    () => mocks.update,
  ),
}));
vi.mock("../../env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../env")>()),
  get isElectron() {
    return mocks.isElectron;
  },
}));
vi.mock("./useUpdateEverything", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useUpdateEverything: (
      _version: string | null,
      options?: { includeProviderUpdates: boolean },
    ) => {
      useSyncExternalStore(mocks.subscribe, () => mocks.version);
      const hasAppUpdates = useSyncExternalStore(mocks.subscribe, () => mocks.hasAppUpdates);
      return {
        hasUpdates: mocks.hasUpdates,
        hasAppUpdates: _version !== null || hasAppUpdates,
        canChooseProviderUpdates: mocks.hasProviderUpdates && (_version !== null || hasAppUpdates),
        summary: "Update everything",
        version: null,
        providerCount:
          mocks.hasProviderUpdates && options?.includeProviderUpdates !== false ? 1 : 0,
        rows: mocks.rows,
        machines: [],
        restarts: [],
      };
    },
  };
});

function nightlyUpdate(releaseNotes: DesktopUpdateState["releaseNotes"]): DesktopUpdateState {
  return {
    enabled: true,
    status: "available",
    channel: "nightly",
    currentVersion: "0.0.50-nightly.1",
    hostArch: "arm64",
    appArch: "arm64",
    runningUnderArm64Translation: false,
    availableVersion: "0.0.50-nightly.2",
    downloadedVersion: null,
    releaseNotes,
    omittedReleaseCount: 0,
    downloadPercent: null,
    checkedAt: null,
    message: null,
    errorContext: null,
    canRetry: false,
  };
}

function setup(
  update: DesktopUpdateState | null,
  {
    isElectron = true,
    hasUpdates = false,
    hasProviderUpdates = false,
    hasAppUpdates = false,
    rows = [],
  }: {
    hasUpdates?: boolean;
    hasProviderUpdates?: boolean;
    hasAppUpdates?: boolean;
    isElectron?: boolean;
    rows?: ReadonlyArray<UpdateEverythingRow>;
  } = {},
) {
  mocks.isElectron = isElectron;
  mocks.update = update;
  mocks.hasUpdates = hasUpdates;
  mocks.hasProviderUpdates = hasProviderUpdates;
  mocks.hasAppUpdates = hasAppUpdates;
  mocks.rows = rows;
}

describe("SidebarUpdatePill update everything", () => {
  it("requires a new confirmation if the last app-update target disappears", async () => {
    setup(null, { hasUpdates: true, hasProviderUpdates: true, hasAppUpdates: true });
    await using screen = await render(<SidebarUpdatePill />);
    const button = screen.getByRole("button", { name: "Update everything" });
    await userEvent.click(button);
    const checkbox = page.getByRole("checkbox", { name: "Include provider updates" });
    await expect.element(checkbox).toBeVisible();

    await act(() => {
      mocks.hasAppUpdates = false;
      mocks.notify();
    });
    await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
    await userEvent.click(button);
    await expect.element(page.getByRole("alertdialog")).toBeVisible();
    await expect.element(checkbox).not.toBeInTheDocument();
  });

  it.each([false, true])(
    "remembers the provider choice in another client (already mounted: %s)",
    async (alreadyMounted) => {
      setup(nightlyUpdate([]), { hasUpdates: true, hasProviderUpdates: true });
      const key = "t3code:include-providers-in-app-updates";
      const previous = localStorage.getItem(key);
      using _storage = {
        [Symbol.dispose]() {
          if (previous === null) localStorage.removeItem(key);
          else localStorage.setItem(key, previous);
        },
      };
      localStorage.removeItem(key);
      const renderClient = (id: string) => {
        const container = document.createElement("div");
        container.id = id;
        return render(<SidebarUpdatePill />, { container });
      };
      await using clients = new AsyncDisposableStack();
      const screen = clients.use(await renderClient("update-client-first"));
      const other = alreadyMounted ? clients.use(await renderClient("update-client-second")) : null;
      await userEvent.click(screen.getByRole("button", { name: "Update everything" }));
      const checkbox = page.getByRole("checkbox", { name: "Include provider updates" });
      await expect.element(checkbox).toBeChecked();
      await userEvent.click(checkbox);
      await expect.element(checkbox).not.toBeChecked();
      expect(localStorage.getItem(key)).toBe("false");
      await screen.unmount();

      const restored = other ?? clients.use(await renderClient("update-client-second"));
      await userEvent.click(restored.getByRole("button", { name: "Update everything" }));
      await expect.element(checkbox).not.toBeChecked();
      await act(() => {
        localStorage.setItem(key, "true");
        window.dispatchEvent(new StorageEvent("storage", { key, newValue: "true" }));
      });
      await expect.element(checkbox).not.toBeChecked();
      await userEvent.click(checkbox);
      await expect.element(checkbox).toBeChecked();
      expect(localStorage.getItem(key)).toBe("true");
    },
  );

  it("checks this app too when it has no update on offer", async () => {
    const upToDate: DesktopUpdateState = {
      ...nightlyUpdate([]),
      status: "up-to-date",
      availableVersion: null,
    };
    const checkForUpdate = vi.fn(async () => ({ checked: true, state: upToDate }));
    using _bridge = stubGlobal("desktopBridge", { checkForUpdate });
    setup(upToDate, { hasUpdates: true });
    await using screen = await render(<SidebarUpdatePill />);
    await userEvent.click(screen.getByRole("button", { name: "Update everything" }));

    await expect.element(page.getByRole("button", { name: "Cancel" })).toBeVisible();
    expect(checkForUpdate).toHaveBeenCalledOnce();
  });

  it("avoids an empty 0-machine table and disables Update when only skipped machines remain", async () => {
    setup(null, {
      hasUpdates: true,
      rows: [
        {
          environmentId: null,
          label: "Remote box",
          app: null,
          skipped: "not connected",
          providers: [],
        },
      ],
    });
    await using screen = await render(<SidebarUpdatePill />);
    await userEvent.click(screen.getByRole("button", { name: "Update everything" }));

    await expect.element(page.getByText("Nothing to update")).toBeVisible();
    await expect.element(page.getByText("1 skipped")).toBeVisible();
    await expect.element(page.getByText("Update 0 machines?")).not.toBeInTheDocument();
    await expect.element(page.getByRole("table")).not.toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "Update", exact: true })).toBeDisabled();
  });

  it("still surfaces the update button for remote or provider updates when desktop updates are disabled", async () => {
    const disabled: DesktopUpdateState = {
      ...nightlyUpdate([]),
      enabled: false,
      status: "disabled",
      availableVersion: null,
      message: "Automatic updates on Linux require the AppImage or the .deb package.",
    };
    const checkForUpdate = vi.fn(async () => ({ checked: false, state: disabled }));
    using _bridge = stubGlobal("desktopBridge", { checkForUpdate });
    setup(disabled, { isElectron: true, hasUpdates: true });
    await using screen = await render(<SidebarUpdatePill />);

    const button = screen.getByRole("button", { name: "Update everything" });
    await expect.element(button).toBeVisible();
    await userEvent.click(button);

    await expect.element(page.getByRole("button", { name: "Cancel" })).toBeVisible();
    expect(checkForUpdate).not.toHaveBeenCalled();
  });
});
