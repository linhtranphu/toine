// Backfills messages missed while disconnected and detects a "deaf" connection
// (live is on but old messages are still turning up missing). Never logs message contents.
import { describeError } from "./describe-error.js";

export async function reconcile({
  api, store, toRow, live, now = Date.now, sleep,
  pageDelayMs = 1500, maxAgeMs = 7 * 86_400_000, deafAfterMs = 120_000,
}) {
  const groups = Object.keys((await api.getAllGroups()).gridVerMap);
  let inserted = 0;
  let deaf = false;
  const failedGroups = [];
  const truncatedGroups = []; // watermark older than the max-age floor: the gap in between is never fetched

  for (const groupId of groups) {
    try {
      const started = now();
      const mark = store.verifiedTs(groupId); // null = new group
      const floor = Math.max(mark ?? 0, started - maxAgeMs);
      let cursor;
      let isOld = false;
      const seen = new Set(); // every cursor requested so far: a repeat means the API is looping
      let msgError = null; // first per-message error: the group goes on but ends as failed
      let failure = null;
      // pages run newest to oldest, so a recall is seen before its original: apply them after paging
      const undos = [];
      try {
        for (;;) {
          seen.add(cursor);
          const page = await api.getCloudMessage(groupId, cursor, { isOld });
          let oldest = Infinity;
          for (const m of page.groupMsgs) {
            try {
              const r = toRow(m);
              if (!r) continue;
              if (r.undoOf) { undos.push([r.group_id, r.undoOf]); continue; }
              if (r.ts != null) oldest = Math.min(oldest, r.ts);
              if (store.save(r, "backfill")) {
                inserted++;
                if (live && mark !== null && r.ts != null && started - r.ts > deafAfterMs) deaf = true;
              }
            } catch (e) { msgError ??= e; } // keep going with the rest, but never advance the watermark
          }
          // clean stops. Not stopping on "page of already-known rows": the gap can sit behind live messages
          if (!page.hasMore || (!page.groupMsgs.length && page.isFiltered) || oldest < floor) break;
          if (seen.has(page.lastMsgId)) throw new Error("cursor lặp");
          cursor = page.lastMsgId;
          isOld = page.isOld;
          await sleep(pageDelayMs);
        }
      } catch (e) {
        if (e?.code !== -69) failure = e; // -69 = nothing more to load: normal end
      }
      for (const [g, id] of undos) {
        try { store.markUndone(g, id); } catch (e) { msgError ??= e; } // other recalls still apply
      }
      if (failure) throw failure;
      if (msgError) throw new Error(`lỗi xử lý tin: ${describeError(msgError)}`);
      store.setVerifiedTs(groupId, started - deafAfterMs);
      if (mark !== null && mark < started - maxAgeMs) truncatedGroups.push(groupId);
    } catch (e) {
      failedGroups.push({ groupId, error: describeError(e) });
    }
    await sleep(pageDelayMs);
  }
  return { inserted, deaf, failedGroups, truncatedGroups };
}
