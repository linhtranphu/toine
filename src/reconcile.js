// Backfills messages missed while disconnected and detects a "deaf" connection
// (live is on but old messages are still turning up missing). Never logs message contents.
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
      // pages run newest to oldest, so a recall is seen before its original: apply them after paging
      const undos = [];
      try {
        for (;;) {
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
            } catch { /* one bad message must not drop the rest of the page */ }
          }
          // not stopping on "page of already-known rows": the gap can sit behind live messages
          if (!page.groupMsgs.length || !page.hasMore || oldest < floor || page.lastMsgId === cursor) break;
          cursor = page.lastMsgId;
          isOld = page.isOld;
          await sleep(pageDelayMs);
        }
      } catch (e) {
        if (e?.code !== -69) throw e; // -69 = nothing more to load: normal end
      } finally {
        for (const [g, id] of undos) {
          try { store.markUndone(g, id); } catch { /* keep going: other recalls still apply */ }
        }
      }
      store.setVerifiedTs(groupId, started - deafAfterMs);
      if (mark !== null && mark < started - maxAgeMs) truncatedGroups.push(groupId);
    } catch {
      failedGroups.push(groupId);
    }
    await sleep(pageDelayMs);
  }
  return { inserted, deaf, failedGroups, truncatedGroups };
}
