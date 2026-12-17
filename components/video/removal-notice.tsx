"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { usePresence } from "@/components/ui/motion";
import { isClosed, useHealthConsent } from "@/lib/legal/health-gate-client";
import { acknowledgeDeletionNotice, markNoticesShown, type DeletionNotice } from "@/lib/video/deletion-notices";
import { andMore, clipRowText, noticeBody, POPUP_ROWS } from "@/lib/video/parked-copy";
import { clearLiveUpload, reportLiveUpload } from "@/lib/video/live-uploads";
import { useClipLabels } from "@/lib/video/use-clip-labels";
import { attachClipToSet } from "@/lib/video/upload";

/**
 * The removal notice (U6c): the app deleted a clip from this phone after the
 * attempt cap, and says so. Never silent.
 *
 * It stays until acknowledged, or for 90 days after it was first shown (a time
 * recorded here the first time the dialog is up; see deletion-notices.ts). The dialog is given a no-op `onClose`, and
 * `Dialog` never closes itself (dialog.tsx), so Escape and a tap outside do
 * nothing; only "OK" or "Add the clip again" end it. Both acknowledge on the
 * tap, because a dismissed iOS file picker raises no reliable event.
 *
 * One clip: our action, the reason ("after many tries"), the removal date, and
 * what the coach got ("Your coach didn't get it"), then "Add the clip again"
 * and "OK". Several: one list and one "OK", no per-row button (decided for the
 * first version). It does not say the clip is deleted from our servers, and the
 * sentence about a partial file on the server is left out until the sweep that
 * clears it exists (Mr. Mackey: the notice must not describe a clean-up that
 * does not run).
 *
 * "Add the clip again" owns a hidden file input, like the camera's "Attach
 * now": iOS opens the picker only from a tap with nothing awaited first, so the
 * dialog is closed and the input clicked in the same tick. The pick goes
 * through `attachClipToSet`, so the size check, the poster grab and the health
 * gate are the camera's own.
 */

export function RemovalNotice({
  athleteId,
  notices,
  reload,
  held = false,
}: {
  athleteId: string;
  notices: readonly DeletionNotice[];
  /** Read the notices again (an acknowledged one drops out). */
  reload: () => void;
  /** The re-consent screen is up or about to be: it goes first, then this. */
  held?: boolean;
}) {
  const heading = useId();
  const input = useRef<HTMLInputElement>(null);
  const health = useHealthConsent();
  const closed = isClosed(health);
  const popup = usePresence(notices.length > 0 && !held ? notices : null);
  /** The set the picker was opened for, and what a failed attach said. */
  const target = useRef<{ setId: string; label: DeletionNotice["setLabel"] } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const shown = popup.shown ?? [];
  const { labelFor, hasSet } = useClipLabels(
    athleteId,
    shown.map((notice) => notice.setId),
  );

  // The 90 days an unacknowledged notice is kept start at its first showing: record it
  // once the dialog is up (never while held back), keyed on the ids so a re-render does not repeat it.
  const shownIds = popup.shown && !popup.leaving ? popup.shown.map((notice) => notice.id).join("\n") : "";
  useEffect(() => {
    if (shownIds) void markNoticesShown(athleteId, shownIds.split("\n"), Date.now());
  }, [athleteId, shownIds]);

  const acknowledgeAll = async () => {
    await Promise.all(shown.map((notice) => acknowledgeDeletionNotice(athleteId, notice.id)));
    reload();
  };

  const addAgain = (notice: DeletionNotice, event: React.MouseEvent<HTMLButtonElement>) => {
    target.current = { setId: notice.setId, label: notice.setLabel };
    const dialog = event.currentTarget.closest("dialog");
    if (typeof dialog?.close === "function") {
      if (dialog.open) dialog.close();
    } else {
      dialog?.removeAttribute("open");
    }
    // In this tick, before anything is awaited: iOS Safari opens the picker only from a tap.
    input.current?.click();
    void acknowledgeAll();
  };

  const pick = async (file: File | undefined) => {
    const set = target.current;
    if (input.current) input.current.value = "";
    if (!file || !set) return;
    reportLiveUpload(set.setId, 0, Date.now());
    const result = await attachClipToSet(set.setId, athleteId, file, {
      onProgress: (percent) => reportLiveUpload(set.setId, percent, Date.now()),
      ...(set.label && { setLabel: set.label }),
    }).finally(() => clearLiveUpload(set.setId));
    // A clip kept on the phone to go by itself is on its way, not a failure.
    if (!result.ok && result.reason !== "pending") setProblem(result.message);
  };

  const one = shown.length === 1 ? shown[0] : null;
  const canAddAgain = one !== null && !closed && hasSet(one.setId);

  return (
    <>
      <input
        ref={input}
        type="file"
        accept="video/mp4,video/quicktime,video/webm,.mp4,.mov,.m4v,.webm"
        className="hidden"
        onChange={(event) => void pick(event.target.files?.[0])}
      />
      {popup.shown ? (
        <Dialog
          labelledBy={heading}
          onClose={() => {}}
          size="sm"
          feel="athlete"
          leaving={popup.leaving}
          onExited={popup.exited}
        >
          {one ? (
            <>
              <h2 id={heading} className="m-0 text-title font-semibold">
                A clip was removed
              </h2>
              <p className="mt-2 mb-0 text-body text-muted">
                {noticeBody(labelFor(one.setId, one.clipStartedAt), one.deletedAt)}
              </p>
              <div className="mt-6 flex flex-col gap-2">
                {canAddAgain ? (
                  <Button variant="primary" size="lg" block onClick={(event) => addAgain(one, event)} data-notice="add-again">
                    Add the clip again
                  </Button>
                ) : null}
                <Button variant={canAddAgain ? "ghost" : "primary"} size="lg" block onClick={() => void acknowledgeAll()} data-notice="ok">
                  OK
                </Button>
              </div>
            </>
          ) : (
            <>
              <h2 id={heading} className="m-0 text-title font-semibold">
                Clips were removed
              </h2>
              <p className="mt-2 mb-0 text-body text-muted">
                We couldn&apos;t send these after many tries, so we removed them from your phone:
              </p>
              <ul className="mt-3 mb-0 flex list-none flex-col gap-1 p-0 text-body text-foreground">
                {shown.slice(0, POPUP_ROWS).map((notice) => (
                  <li key={notice.id}>{clipRowText(labelFor(notice.setId, notice.clipStartedAt))}</li>
                ))}
                {shown.length > POPUP_ROWS ? <li className="text-muted">{andMore(shown.length - POPUP_ROWS)}</li> : null}
              </ul>
              <p className="mt-3 mb-0 text-caption text-muted">You can add each clip again from its set.</p>
              <div className="mt-6 flex flex-col gap-2">
                <Button variant="primary" size="lg" block onClick={() => void acknowledgeAll()} data-notice="ok">
                  OK
                </Button>
              </div>
            </>
          )}
        </Dialog>
      ) : null}
      {problem ? (
        <Dialog labelledBy={`${heading}-problem`} onClose={() => setProblem(null)} size="sm" feel="athlete">
          <h2 id={`${heading}-problem`} className="m-0 text-title font-semibold">
            That clip didn&apos;t attach
          </h2>
          <p className="mt-2 mb-0 text-body text-muted">{problem}</p>
          <div className="mt-6 flex flex-col gap-2">
            <Button variant="primary" size="lg" block onClick={() => setProblem(null)}>
              OK
            </Button>
          </div>
        </Dialog>
      ) : null}
    </>
  );
}
