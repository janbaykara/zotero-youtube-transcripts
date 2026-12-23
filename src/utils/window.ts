export {
  isWindowAlive,
  findWindowWithTab,
  libraryPaneFor,
  mostRecentMainWindow,
};

/**
 * Check if the window is alive.
 * Useful to prevent opening duplicate windows.
 * @param win
 */
function isWindowAlive(win?: Window) {
  return win && !Components.utils.isDeadWrapper(win) && !win.closed;
}

type TabsWithGetTab = { _getTab: (id: string) => { tab?: unknown } };

/** Main window whose tab bar contains `tabId` (Zotero 11 has several). */
function findWindowWithTab(tabId: string): _ZoteroTypes.MainWindow | null {
  for (const win of Zotero.getMainWindows()) {
    try {
      const tabs = win.Zotero_Tabs as unknown as TabsWithGetTab | undefined;
      if (tabs?._getTab(tabId)?.tab) return win;
    } catch {
      // ignore
    }
  }
  return null;
}

/** Most recently focused main window, with or without a library view. */
function mostRecentMainWindow(): _ZoteroTypes.MainWindow | null {
  return (
    (Services.wm.getMostRecentWindow(
      "navigator:browser",
    ) as unknown as _ZoteroTypes.MainWindow | null) ?? Zotero.getMainWindow()
  );
}

/**
 * `win`'s ZoteroPane if it has a library view, else the active one.
 * Zotero 11 windows can have all library tabs closed; Zotero 7–10 panes
 * have no `libraryView` property and are always usable.
 */
function libraryPaneFor(win?: Window | null): _ZoteroTypes.ZoteroPane | null {
  const pane = (win as _ZoteroTypes.MainWindow | null | undefined)
    ?.ZoteroPane as
    (_ZoteroTypes.ZoteroPane & { libraryView?: unknown }) | undefined;
  if (pane && (!("libraryView" in pane) || pane.libraryView)) return pane;
  return Zotero.getActiveZoteroPane() ?? null;
}
