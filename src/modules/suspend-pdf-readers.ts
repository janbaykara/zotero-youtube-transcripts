/**
 * Temporarily close PDF readers for an attachment while we rewrite its bytes
 * and seal image-annotation caches. An open reader otherwise page-crops the
 * (stale) PDF into the sidebar thumbnail — often caption text instead of the
 * frame image — when Watch creates a snapshot.
 */

type SuspendedReader = {
  itemID: number;
  openInWindow: boolean;
  location?: { pageIndex?: number };
  secondViewState?: _ZoteroTypes.Reader.SecondViewState;
};

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function readersForItem(itemID: number): _ZoteroTypes.ReaderInstance[] {
  try {
    return (Zotero.Reader._readers ?? []).filter(
      (r) => r.itemID === itemID || r._item?.id === itemID,
    );
  } catch {
    return [];
  }
}

async function snapshotReader(
  reader: _ZoteroTypes.ReaderInstance,
  itemID: number,
): Promise<SuspendedReader> {
  let location: SuspendedReader["location"];
  try {
    const state =
      (await reader._getState?.()) ??
      (reader.state as _ZoteroTypes.Reader.State | undefined);
    if (state && typeof state.pageIndex === "number") {
      location = { pageIndex: state.pageIndex };
    }
  } catch {
    // ignore
  }
  let secondViewState: SuspendedReader["secondViewState"];
  try {
    secondViewState = reader.getSecondViewState?.();
  } catch {
    // ignore
  }
  // Window readers lack a library tabID; tab readers always have one.
  const openInWindow = !reader.tabID;
  return { itemID, openInWindow, location, secondViewState };
}

function closeReader(reader: _ZoteroTypes.ReaderInstance): void {
  try {
    const closable = reader as _ZoteroTypes.ReaderInstance & {
      close?: () => void;
    };
    if (typeof closable.close === "function") {
      closable.close();
      return;
    }
  } catch {
    // fall through
  }
  try {
    const tabs = Zotero.getMainWindow()?.Zotero_Tabs as
      | { close?: (id: string) => void }
      | undefined;
    if (reader.tabID && tabs?.close) tabs.close(reader.tabID);
  } catch {
    // ignore
  }
}

/**
 * Close every open reader for `itemID`. Returns tokens to reopen them
 * afterward (background, preserving page when possible).
 */
export async function suspendReadersForItem(
  itemID: number,
): Promise<SuspendedReader[]> {
  const open = readersForItem(itemID);
  if (!open.length) return [];

  const suspended: SuspendedReader[] = [];
  for (const reader of open) {
    try {
      suspended.push(await snapshotReader(reader, itemID));
    } catch (err) {
      ztoolkit.log("suspendReadersForItem: snapshot failed", itemID, err);
      suspended.push({ itemID, openInWindow: !reader.tabID });
    }
    closeReader(reader);
  }

  // Let tab teardown finish before we rewrite the attachment file.
  for (let i = 0; i < 10 && readersForItem(itemID).length > 0; i++) {
    await delay(30);
  }
  return suspended;
}

export async function reopenSuspendedReaders(
  suspended: SuspendedReader[],
): Promise<void> {
  for (const s of suspended) {
    try {
      await Zotero.Reader.open(s.itemID, s.location, {
        openInBackground: true,
        openInWindow: s.openInWindow,
        ...(s.secondViewState
          ? { secondViewState: s.secondViewState }
          : {}),
      } as _ZoteroTypes.Reader.OpenOptions);
    } catch (err) {
      ztoolkit.log("reopenSuspendedReaders failed", s.itemID, err);
    }
  }
}

/**
 * Run `fn` with PDF readers for `itemID` closed. Reopens them afterward
 * (background) even if `fn` throws.
 */
export async function withReadersSuspended<T>(
  itemID: number,
  fn: () => Promise<T>,
): Promise<T> {
  const suspended = await suspendReadersForItem(itemID);
  try {
    return await fn();
  } finally {
    if (suspended.length) {
      await reopenSuspendedReaders(suspended);
    }
  }
}
