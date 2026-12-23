import { getLocaleID, getString } from "../utils/locale";
import { libraryPaneFor } from "../utils/window";
import { fetchAndAttachForItems } from "./fetch-and-attach";
import { getRegularItem, itemHasYouTubeUrl } from "./youtube-item";
import { openWatchTab } from "./watch-tab";

const MENU_ID = "youtubetranscripts-item-menu";

let registeredMenuID: string | false | null = null;

type ItemMenuContext = {
  items?: Zotero.Item[];
  menuElem?: Element;
  setVisible: (visible: boolean) => void;
};

/**
 * Zotero 8+ MenuManager adds the items to every window / library view and
 * passes that view's selection. Zotero 7 falls back to zotero-plugin-toolkit,
 * which only targets the active main window (call per window load).
 */
export function registerItemMenu(): void {
  const menuManager = (
    Zotero as unknown as {
      MenuManager?: {
        registerMenu: (options: unknown) => string | false;
      };
    }
  ).MenuManager;
  if (menuManager) {
    if (registeredMenuID) return;
    registeredMenuID = menuManager.registerMenu({
      menuID: MENU_ID,
      pluginID: addon.data.config.addonID,
      target: "main/library/item",
      menus: [
        {
          menuType: "menuitem",
          l10nID: getLocaleID("item-menuitem-get-transcript"),
          icon: menuIcon(),
          onShowing: (_event: Event, context: ItemMenuContext) => {
            context.setVisible(youTubeItems(context.items).length > 0);
          },
          onCommand: (_event: Event, context: ItemMenuContext) => {
            void getTranscripts(youTubeItems(context.items));
          },
        },
        {
          menuType: "menuitem",
          l10nID: getLocaleID("item-menuitem-watch-transcript"),
          icon: menuIcon(),
          onShowing: (_event: Event, context: ItemMenuContext) => {
            context.setVisible(youTubeItems(context.items).length > 0);
          },
          onCommand: (_event: Event, context: ItemMenuContext) => {
            watchFirst(
              youTubeItems(context.items),
              context.menuElem?.ownerDocument?.defaultView,
            );
          },
        },
      ],
    });
    return;
  }

  ztoolkit.Menu.register("item", {
    tag: "menuitem",
    id: "zotero-itemmenu-youtubetranscripts-get",
    label: getString("menuitem-get-transcript"),
    icon: menuIcon(),
    getVisibility: (elem) => selectedYouTubeItems(elem).length > 0,
    commandListener: (event) => {
      void getTranscripts(selectedYouTubeItems(event.target as Element));
    },
  });

  ztoolkit.Menu.register("item", {
    tag: "menuitem",
    id: "zotero-itemmenu-youtubetranscripts-watch",
    label: getString("menuitem-watch-transcript"),
    icon: menuIcon(),
    getVisibility: (elem) => selectedYouTubeItems(elem).length > 0,
    commandListener: (event) => {
      const elem = event.target as Element;
      watchFirst(selectedYouTubeItems(elem), elem.ownerDocument?.defaultView);
    },
  });
}

export function unregisterItemMenu(): void {
  if (!registeredMenuID) return;
  try {
    (
      Zotero as unknown as {
        MenuManager?: { unregisterMenu: (id: string) => boolean };
      }
    ).MenuManager?.unregisterMenu(registeredMenuID);
  } catch {
    // ignore
  }
  registeredMenuID = null;
}

function menuIcon(): string {
  return `chrome://${addon.data.config.addonRef}/content/icons/favicon@0.5x.png`;
}

function youTubeItems(items: Zotero.Item[] | undefined): Zotero.Item[] {
  return (items ?? []).filter((item) => itemHasYouTubeUrl(item));
}

function selectedYouTubeItems(elem: Element | null | undefined): Zotero.Item[] {
  const pane = libraryPaneFor(elem?.ownerDocument?.defaultView);
  return youTubeItems(pane?.getSelectedItems() ?? []);
}

async function getTranscripts(targets: Zotero.Item[]): Promise<void> {
  if (targets.length === 0) return;
  await fetchAndAttachForItems(targets, { replaceExisting: true });
}

function watchFirst(
  targets: Zotero.Item[],
  win: Window | null | undefined,
): void {
  const target = targets[0];
  if (!target) return;
  const parent = getRegularItem(target);
  if (!parent) return;
  openWatchTab(parent.id, {
    win: (win as _ZoteroTypes.MainWindow | null | undefined) ?? null,
  });
}
