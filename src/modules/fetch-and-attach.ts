import { getPref } from "../utils/prefs";
import { getString } from "../utils/locale";
import { extractVideoId } from "../youtube/url";
import { fetchTranscript } from "../youtube/fetch";
import {
  YouTubeIpBlockedError,
  YouTubeTranscriptError,
} from "../youtube/types";
import { zoteroHttp } from "./zotero-http";
import { ensureTranscriptPdfAttachment } from "./transcript-pdf";
import {
  findTranscriptAttachment,
  getRegularItem,
  getYouTubeUrlFromItem,
} from "./youtube-item";

export interface FetchOptions {
  /** Replace an existing transcript attachment if present. Default true for menu. */
  replaceExisting?: boolean;
  /** Show progress window. Default true. */
  showProgress?: boolean;
}

export async function fetchAndAttachTranscript(
  item: Zotero.Item,
  options: FetchOptions = {},
): Promise<"attached" | "skipped" | "error"> {
  const replaceExisting = options.replaceExisting ?? true;
  const showProgress = options.showProgress ?? true;

  const parent = getRegularItem(item);
  if (!parent) {
    return "error";
  }

  const url = getYouTubeUrlFromItem(parent);
  if (!url) {
    if (showProgress) {
      showStatus(getString("progress-no-url"), "fail");
    }
    return "error";
  }

  const existing = findTranscriptAttachment(parent);
  if (existing && !replaceExisting) {
    if (showProgress) {
      showStatus(getString("progress-skip-existing"), "default");
    }
    return "skipped";
  }

  const popup = showProgress
    ? new ztoolkit.ProgressWindow(addon.data.config.addonName, {
        closeOnClick: true,
        closeTime: -1,
      })
        .createLine({
          text: getString("progress-fetching"),
          type: "default",
          progress: 20,
        })
        .show()
    : null;

  try {
    const lang = String(getPref("lang") || "en");
    const country = String(getPref("country") || "US");

    const transcript = await fetchTranscript(url, zoteroHttp, {
      lang,
      country,
    });

    popup?.changeLine({
      text: getString("progress-attaching"),
      progress: 70,
    });

    const videoId = extractVideoId(url) || "";
    if (!videoId) {
      throw new Error("Could not resolve YouTube video id");
    }

    // When replacing, trash legacy HTML; keep an existing PDF in place so
    // annotation parent ids stay stable. Preserve frame images from existing
    // PDF image-annotation caches so replaceExisting does not wipe snapshots.
    let existingPdf =
      existing?.attachmentContentType === "application/pdf" ? existing : null;
    if (existing && existing !== existingPdf) {
      await Zotero.Items.trashTx(existing.id);
    }

    let preservedFrames: Array<{
      id: string;
      offsetMs: number;
      dataUrl: string;
    }> = [];
    const metaById = new Map<
      string,
      { comment?: string; color?: string }
    >();
    if (existingPdf) {
      try {
        const { listPdfFrameAnnotations } = await import(
          "./transcript-frame-annotations"
        );
        const records = await listPdfFrameAnnotations(existingPdf);
        preservedFrames = records.map((f) => ({
          id: f.id,
          offsetMs: f.offsetMs,
          dataUrl: f.dataUrl,
        }));
        for (const f of records) {
          const m: { comment?: string; color?: string } = {};
          if (f.comment) m.comment = f.comment;
          if (f.color) m.color = f.color;
          if (m.comment || m.color) metaById.set(f.id, m);
        }
      } catch (err) {
        ztoolkit.log("fetchAndAttachTranscript: preserve frames failed", err);
      }
    }

    const { withReadersSuspended } = await import("./suspend-pdf-readers");
    const suspendId = existingPdf?.id ?? 0;
    const runWrite = async () => {
      const result = await ensureTranscriptPdfAttachment(parent, transcript, {
        videoId,
        url,
        frames: preservedFrames,
        existing: existingPdf,
      });
      if (!result) {
        throw new Error("Formatted transcript PDF was empty");
      }

      if (preservedFrames.length > 0) {
        try {
          const {
            sealFrameAnnotationCaches,
            syncPdfFrameAnnotations,
          } = await import("./transcript-frame-annotations");
          const placement = new Map<
            string,
            {
              pageIndex: number;
              imageRect: [number, number, number, number];
            }
          >();
          for (const f of result.layout.frames) {
            placement.set(f.id, {
              pageIndex: f.pageIndex,
              imageRect: f.imageRect,
            });
          }
          await syncPdfFrameAnnotations(
            result.attachment,
            preservedFrames,
            metaById,
            placement,
          );
          await sealFrameAnnotationCaches(result.attachment, preservedFrames);
        } catch (err) {
          ztoolkit.log(
            "fetchAndAttachTranscript: resync frame anns failed",
            err,
          );
        }
      }
      return result;
    };

    const result = suspendId
      ? await withReadersSuspended(suspendId, runWrite)
      : await runWrite();

    if (preservedFrames.length > 0) {
      try {
        const { sealFrameAnnotationCaches } = await import(
          "./transcript-frame-annotations"
        );
        await new Promise((r) => setTimeout(r, 200));
        await sealFrameAnnotationCaches(result.attachment, preservedFrames);
      } catch {
        // best-effort post-reopen seal
      }
    }

    popup?.changeLine({
      text: getString("progress-done"),
      type: "success",
      progress: 100,
    });
    popup?.startCloseTimer(3000);
    return "attached";
  } catch (err: unknown) {
    ztoolkit.log("fetchAndAttachTranscript failed", err);

    if (err instanceof YouTubeIpBlockedError) {
      popup?.changeLine({
        text: getString("progress-ip-blocked"),
        type: "fail",
        progress: 100,
      });
      popup?.startCloseTimer(12000);
      return "error";
    }

    const message =
      err instanceof YouTubeTranscriptError || err instanceof Error
        ? err.message
        : String(err);
    popup?.changeLine({
      text: `${getString("progress-error")}: ${message}`,
      type: "fail",
      progress: 100,
    });
    popup?.startCloseTimer(8000);
    return "error";
  }
}

export async function fetchAndAttachForItems(
  items: Zotero.Item[],
  options: FetchOptions = {},
): Promise<void> {
  for (const item of items) {
    await fetchAndAttachTranscript(item, options);
  }
}

function showStatus(text: string, type: "success" | "fail" | "default"): void {
  new ztoolkit.ProgressWindow(addon.data.config.addonName)
    .createLine({ text, type, progress: 100 })
    .show()
    .startCloseTimer(4000);
}
