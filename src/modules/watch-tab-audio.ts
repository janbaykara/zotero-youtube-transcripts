/**
 * Tab-bar play/pause control (same surface as Reader read-aloud).
 *
 * Zotero_Tabs.parseTabType("yt-watch") → content type "yt", so the toggle
 * hook is registered under that key. setAudioStatus({ active, paused })
 * shows the button and switches play/pause icons.
 */

import { findWindowWithTab } from "../utils/window";

/** First segment of WATCH_TAB_TYPE ("yt-watch") after parseTabType split. */
export const WATCH_TAB_AUDIO_TYPE = "yt";

type WatchTabAudioController = {
  toggle: () => void;
};

const controllers = new Map<string, WatchTabAudioController>();

type TabsApi = {
  tabHooks?: {
    toggleAudio?: Record<string, (tab: { id: string }) => void>;
  };
  setAudioStatus?: (
    id: string,
    status: { active: boolean; paused: boolean },
  ) => void;
};

function tabsApi(win: Window | null | undefined): TabsApi | null {
  try {
    return (
      ((win as _ZoteroTypes.MainWindow | null | undefined)
        ?.Zotero_Tabs as unknown as TabsApi) ?? null
    );
  } catch {
    return null;
  }
}

/** Tab hooks live on each window's Zotero_Tabs. */
export function registerWatchTabAudioHook(win: Window): void {
  const tabs = tabsApi(win);
  if (!tabs) return;
  if (!tabs.tabHooks) {
    (tabs as { tabHooks: Record<string, unknown> }).tabHooks = {};
  }
  if (!tabs.tabHooks!.toggleAudio) {
    tabs.tabHooks!.toggleAudio = {};
  }
  tabs.tabHooks!.toggleAudio![WATCH_TAB_AUDIO_TYPE] = (tab) => {
    controllers.get(tab.id)?.toggle();
  };
}

export function unregisterWatchTabAudioHook(win: Window): void {
  const tabs = tabsApi(win);
  try {
    delete tabs?.tabHooks?.toggleAudio?.[WATCH_TAB_AUDIO_TYPE];
  } catch {
    // ignore
  }
}

export function clearWatchTabAudioControllers(): void {
  controllers.clear();
}

export function bindWatchTabAudio(
  tabId: string,
  controller: WatchTabAudioController,
): void {
  controllers.set(tabId, controller);
}

export function unbindWatchTabAudio(tabId: string): void {
  controllers.delete(tabId);
  setWatchTabAudioStatus(tabId, { active: false, paused: true });
}

export function setWatchTabAudioStatus(
  tabId: string,
  status: { active: boolean; paused: boolean },
): void {
  try {
    tabsApi(findWindowWithTab(tabId))?.setAudioStatus?.(tabId, status);
  } catch (err) {
    ztoolkit.log("setWatchTabAudioStatus failed", err);
  }
}
