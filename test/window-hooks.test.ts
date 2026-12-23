import { assert } from "chai";
import { config } from "../package.json";

describe("main window hooks", function () {
  it("registers watch-tab hooks on every main window", function () {
    const windows = Zotero.getMainWindows();
    assert.isNotEmpty(windows);
    for (const win of windows) {
      const tabs = win.Zotero_Tabs as unknown as {
        tabHooks?: { toggleAudio?: Record<string, unknown> };
        _hasContextPaneTypes: string[];
      };
      assert.isFunction(tabs.tabHooks?.toggleAudio?.yt);
      assert.include(tabs._hasContextPaneTypes, "yt-watch");
      assert.equal(
        (win.ZoteroPane as unknown as { onItemTreeActivate: () => void })
          .onItemTreeActivate.name,
        "ytWatchOnItemTreeActivate",
      );
    }
  });

  it("registers item menus through MenuManager when available", function () {
    const menuManager = (
      Zotero as unknown as {
        MenuManager?: { _menuManager?: { options: { menuID: string }[] } };
      }
    ).MenuManager;
    if (!menuManager?._menuManager) this.skip();
    const ids = menuManager!._menuManager!.options.map((o) => o.menuID);
    assert.isTrue(
      ids.some((id) => id.includes("youtubetranscripts-item-menu")),
      `registered menus: ${ids.join(", ")}`,
    );
  });

  it("localizes the watch menu label in the main window", async function () {
    const doc = Zotero.getMainWindow().document;
    const [msg] = await doc.l10n!.formatMessages([
      { id: `${config.addonRef}-item-menuitem-watch-transcript` },
    ]);
    assert.equal(
      msg?.attributes?.find((a) => a.name === "label")?.value,
      "Watch with transcript",
    );
  });
});
