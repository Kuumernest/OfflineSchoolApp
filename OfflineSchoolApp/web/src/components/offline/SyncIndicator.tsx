// web/src/components/offline/SyncIndicator.tsx
//
// Whether this machine is up to date, and what it is still holding.
//
// ── Why this is not decoration ────────────────────────────────────────────
//
// Everything built so far is invisible. A bursar takes a payment with no
// connection, the screen shows it immediately, and nothing tells them whether it
// has reached the school. That silence is the dangerous part: somebody who
// cannot tell whether a payment was recorded takes it again, and the school's
// books show a family paying twice.
//
// So this says three things, in order of how much they matter:
//
//   BLOCKED   the server refused something. Dependent changes remain held while
//             independent work can continue; this still needs a person's action.
//   WAITING   n changes recorded here and not yet sent. Normal offline, and
//             reassuring rather than alarming — the number going down is the
//             machine catching up.
//   OFFLINE   the server cannot be reached at all.
//
// When there is nothing to say it says nothing: an indicator that is always
// present is an indicator nobody reads.
//
// ── It renders nothing in a browser ───────────────────────────────────────
//
// There is no local database there and no queue, so there is nothing to report.
// One check, at the top.

import { useCallback, useEffect, useState } from "react";
import { CloudOff, RefreshCw, AlertTriangle, Check, LogIn, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useToast }       from "@/components/ui/Toast";

import { desktop, type SyncStatus, type OutboxSummary } from "@/lib/offline/bridge";
import { canActOn, readOnlyReasonKey, refusalKey } from "@/lib/offline/outboxOwnership";
import { cn } from "@/utils/cn";
import { formatTime } from "../../../../shared/dateFormat.js";

export default function SyncIndicator() {
  const { t } = useTranslation();
  const { confirm, toast } = useToast();
  const bridge = desktop();

  const [status,  setStatus]  = useState<SyncStatus | null>(null);
  const [outbox,  setOutbox]  = useState<OutboxSummary | null>(null);
  const [open,    setOpen]    = useState(false);
  const [busy,    setBusy]    = useState<number | null>(null);

  /**
   * Re-read the queue.
   *
   * Called on every status change rather than on a timer: the main process
   * pushes a status whenever a cycle changes phase, and a queue only changes as
   * a result of one of those or of a local write — which triggers a cycle.
   */
  const refresh = useCallback(async () => {
    if (!bridge) return;
    try {
      setOutbox(await bridge.outbox.summary());
    } catch {
      // The indicator failing to read the queue must not break the page it sits
      // in. Leaving the last known value is better than an error where a status
      // light should be.
    }
  }, [bridge]);

  useEffect(() => {
    if (!bridge) return;

    let cancelled = false;

    // Both reads happen in one promise continuation rather than as two calls in
    // the effect body. The difference is not stylistic: a setState reached
    // synchronously from an effect triggers a second render before the first has
    // painted, which react-hooks/set-state-in-effect flags and which this file
    // has no reason to do — the main process is an external system and waiting
    // for it is exactly what an effect is for.
    void (async () => {
      try {
        const [next, queue] = await Promise.all([
          bridge.sync.status(),
          bridge.outbox.summary(),
        ]);
        if (cancelled) return;
        setStatus(next);
        setOutbox(queue);
      } catch {
        // A status light that cannot read its own state should stay quiet, not
        // break the page it sits in.
      }
    })();

    // Subsequent updates are pushed. setState inside a subscription callback is
    // the pattern the rule exists to permit.
    const unsubscribe = bridge.sync.onStatus((next) => {
      setStatus(next);
      void refresh();
    });

    return () => { cancelled = true; unsubscribe(); };
  }, [bridge, refresh]);

  if (!bridge) return null;

  /** A refusal from the main process (not this account's change), said in words. */
  const refused = (title: string, err: unknown) => {
    const key = refusalKey(err);
    toast({ kind: "error", title, message: key ? t(key) : t("sync.refused") });
    void refresh();
  };

  const blocked = outbox?.blocked ?? 0;
  const waiting = outbox?.pending ?? 0;
  const otherServers = outbox?.otherServers ?? 0;
  const unknownServer = outbox?.unknownServer ?? 0;
  // Of those, the requests this account will NOT send: queued by another
  // account on this computer (sent when that person signs in here), or by
  // nobody — before the queue recorded who (sent by no account). Said, not
  // acted on: see docs/40-per-user-local-data.md. `ownerless` comes from the
  // queue's summary and `mine` from the session; the rest is arithmetic, so a
  // main process older than either reports 0.
  const ownerless = (outbox as (OutboxSummary & { ownerless?: number }) | null)?.ownerless ?? 0;
  const otherAccounts = outbox?.mine === undefined
    ? 0
    : Math.max(0, waiting + blocked - outbox.mine - ownerless);
  const heldCollections = [...new Set((status?.heldBack ?? [])
    .map((row) => row.split("/")[0])
    .filter(Boolean))].sort();
  const refusedCollections = [...new Set((status?.refused ?? [])
    .map((row) => row.collection)
    .filter(Boolean))].sort();
  const pullStalled = heldCollections.length > 0 || refusedCollections.length > 0;
  const offline = status?.phase === "offline";
  // The server answered, but with a fault or a refusal of the whole pull. Shown
  // like offline: it was reported as "idle" before, so it showed nothing.
  const errored = status?.phase === "error";
  const syncing = status?.phase === "pushing" || status?.phase === "pulling";
  // The server refused this machine's token: nothing goes until somebody signs
  // in again. Not a calm "N waiting" — the queue is not draining and will not
  // on its own. SignInAgainBanner carries the action; this says it in the bar.
  const signedOut = status?.phase === "unauthenticated" && status.sessionRejected === true;

  // Nothing worth saying. See the note above about always-present indicators.
  if (!blocked && !waiting && !otherServers && !unknownServer && !pullStalled && !offline && !errored && !syncing && !signedOut) return null;

  const tone =
    blocked || signedOut ? "danger" :
    offline || errored || pullStalled || otherServers || unknownServer ? "warning" :
    "muted";

  const label =
    signedOut ? t("sync.signInAgainShort") :
    blocked ? t("sync.blocked", { count: blocked }) :
    otherServers ? t("sync.heldForServer", { count: otherServers }) :
    unknownServer ? t("sync.heldUnknownServer", { count: unknownServer }) :
    pullStalled ? t("sync.pullStalled") :
    offline ? t("sync.offline") :
    errored ? t("sync.error") :
    syncing ? t("sync.syncing") :
    t("sync.waiting", { count: waiting });

  const Icon =
    signedOut ? LogIn :
    blocked ? AlertTriangle :
    pullStalled || otherServers || unknownServer ? AlertTriangle :
    offline ? CloudOff :
    errored ? AlertTriangle :
    RefreshCw;

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title={label}
        className={cn(
          "flex items-center gap-1.5 rounded-control px-2 py-1.5 text-xs font-semibold transition-colors",
          tone === "danger"  && "bg-red-50 text-red-600 hover:bg-red-100",
          tone === "warning" && "bg-amber-50 text-amber-700 hover:bg-amber-100",
          tone === "muted"   && "text-gray-500 hover:bg-gray-100"
        )}
      >
        <Icon className={cn("h-3.5 w-3.5", syncing && !blocked && "animate-spin")} />
        <span className="hidden sm:inline">{label}</span>
      </button>

      {open && (
        <>
          {/* Click-away. A plain overlay rather than a document listener, so it
              cannot outlive the panel. */}
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />

          <div className="absolute right-0 z-50 mt-2 w-96 rounded-xl border border-gray-200 bg-white shadow-lg">
            <div className="flex items-center justify-between border-b border-gray-100 px-4 py-3">
              <h3 className="text-sm font-bold text-gray-900">{t("sync.title")}</h3>
              <button onClick={() => setOpen(false)} className="text-gray-400 hover:text-gray-600">
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="px-4 py-3 text-xs text-gray-600">
              {/* Said plainly. "Everything here has reached the school" is the
                  sentence somebody is actually looking for. */}
              {blocked === 0 && waiting === 0 && otherServers === 0 && unknownServer === 0 && !pullStalled && (
                <p className="flex items-center gap-1.5 text-emerald-700">
                  <Check className="h-3.5 w-3.5" />
                  {t("sync.allSent")}
                </p>
              )}
              {signedOut && <p className="mb-1 font-semibold text-danger-text">{t("sync.signInAgainBody")}</p>}
              {waiting > 0 && <p>{t("sync.waitingBody", { count: waiting })}</p>}
              {heldCollections.length > 0 && (
                <p className="mt-1 text-amber-700">
                  {t("sync.heldRows", {
                    count: status?.heldBack?.length ?? 0,
                    collections: heldCollections.join(", "),
                  })}
                </p>
              )}
              {refusedCollections.length > 0 && (
                <p className="mt-1 text-amber-700">
                  {t("sync.refusedCollections", { collections: refusedCollections.join(", ") })}
                </p>
              )}
              {otherAccounts > 0 && <p className="mt-1 text-blue-800">{t("sync.heldOtherAccount", { count: otherAccounts })}</p>}
              {ownerless > 0 && <p className="mt-1 text-blue-800">{t("sync.heldOwnerless", { count: ownerless })}</p>}
              {otherServers > 0 && <p className="mt-1 text-blue-800">{t("sync.heldOtherServer", { count: otherServers })}</p>}
              {unknownServer > 0 && <p className="mt-1 text-amber-700">{t("sync.heldUnknownServerBody", { count: unknownServer })}</p>}
              {offline && <p className="mt-1 text-amber-700">{t("sync.offlineBody")}</p>}
              {errored && (
                <p className="mt-1 text-amber-700">
                  {t("sync.errorBody")}
                  {status?.lastError && <span className="mt-0.5 block break-words font-mono">{status.lastError}</span>}
                </p>
              )}
              {status?.lastCycleAt && (
                <p className="mt-1 text-gray-400">
                  {t("sync.lastChecked", {
                    time: formatTime(status.lastCycleAt),
                  })}
                </p>
              )}
            </div>

            {/* ── What is stuck, by name ─────────────────────────────────────
                A count is not something a bursar can act on. Each entry says
                what was refused and what the server said about it. */}
            {blocked > 0 && (
              <div className="border-t border-gray-100">
                <p className="px-4 pt-3 text-xs font-semibold uppercase tracking-wide text-red-600">
                  {t("sync.needsAttention")}
                </p>
                <ul className="max-h-64 divide-y divide-gray-100 overflow-y-auto">
                  {(outbox?.stuck ?? []).map((item) => (
                    <li key={item.seq} className="px-4 py-3">
                      <p className="font-mono text-[11px] text-gray-500">
                        {item.method} {item.path}
                      </p>
                      <p className="mt-1 text-xs text-gray-800">
                        {item.last_error || t("sync.refused")}
                        {item.last_status ? ` (${item.last_status})` : ""}
                      </p>
                      {/* 410: the record was deleted on the server. Retrying can
                          never succeed, so it is not offered; what was typed can
                          be saved to a file before the change is discarded. */}
                      {item.last_status === 410 && canActOn(item) && (
                        <p className="mt-1 text-xs text-amber-700">{t("sync.recordDeleted")}</p>
                      )}
                      {item.last_code === "VERSION_CONFLICT" && canActOn(item) && (
                        <p className="mt-1 text-xs text-amber-700">{t("sync.versionConflict")}</p>
                      )}
                      {/* Another account's change, or one with no recorded
                          owner: read-only. The main process refuses these
                          actions too; this is so they are never offered. */}
                      {!canActOn(item) && (
                        <p className="mt-1 text-xs text-blue-800" data-readonly={item.owner}>
                          {t(readOnlyReasonKey(item) ?? "sync.readOnlyOtherAccount")}
                        </p>
                      )}
                      {canActOn(item) && (
                      <div className="mt-2 flex flex-wrap gap-2">
                        <button
                          disabled={busy === item.seq}
                          onClick={async () => {
                            setBusy(item.seq);
                            try {
                              const saved = await bridge.outbox.saveCopy(item.seq);
                              if (saved.ok) {
                                toast({ kind: "success", title: t("sync.saveCopy"), message: t("sync.copySaved", { path: saved.path }) });
                              } else if (refusalKey(saved)) {
                                refused(t("sync.saveCopy"), saved);
                              } else if (!saved.cancelled) {
                                toast({ kind: "error", title: t("sync.saveCopy"), message: t("sync.copyFailed") });
                              }
                            } finally { setBusy(null); }
                          }}
                          className="rounded-lg border border-gray-200 px-2.5 py-1 text-[11px] font-semibold text-gray-700 transition hover:bg-gray-50 disabled:opacity-50"
                        >
                          {t("sync.saveCopy")}
                        </button>
                        {item.last_status !== 410 && item.last_code !== "VERSION_CONFLICT" && (
                        <button
                          disabled={busy === item.seq}
                          onClick={async () => {
                            setBusy(item.seq);
                            try { setOutbox(await bridge.outbox.unblock(item.seq)); }
                            catch (err) { refused(t("sync.tryAgain"), err); }
                            finally { setBusy(null); }
                          }}
                          className="rounded-lg border border-gray-200 px-2.5 py-1 text-[11px] font-semibold text-gray-700 transition hover:bg-gray-50 disabled:opacity-50"
                        >
                          {t("sync.tryAgain")}
                        </button>
                        )}
                        <button
                          disabled={busy === item.seq}
                          onClick={async () => {
                            // Discarding removes the local row as well, in the
                            // main process — otherwise the desktop would keep
                            // showing a change the server never accepted.
                            const ok = await confirm({
                              title:   t("sync.discard"),
                              message: t("sync.discardConfirm"),
                              kind:    "danger",
                            });
                            if (!ok) return;
                            setBusy(item.seq);
                            try { setOutbox(await bridge.outbox.discard(item.seq)); }
                            catch (err) { refused(t("sync.discard"), err); }
                            finally { setBusy(null); }
                          }}
                          className="rounded-lg px-2.5 py-1 text-[11px] font-semibold text-red-600 transition hover:bg-red-50 disabled:opacity-50"
                        >
                          {t("sync.discard")}
                        </button>
                      </div>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className="border-t border-gray-100 px-4 py-3">
              <button
                onClick={async () => {
                  setStatus(await bridge.sync.now());
                  await refresh();
                }}
                className="w-full rounded-lg bg-gray-900 py-2 text-xs font-semibold text-white transition hover:bg-gray-800"
              >
                {t("sync.syncNow")}
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
