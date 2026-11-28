import type { Db } from "../db/connection.js";
import { syncProjectSheet } from "./project-sheets.js";

export const PROJECT_SHEET_REFRESH_MS = 15 * 60_000;
type DueSource = { id: string; projectId: string };

/** Read one due source at a time so a large workbook does not contend with another background read. */
export async function refreshNextProjectSheet(
  db: Db, now: Date, sync = syncProjectSheet, beforeSync?: (db: Db) => void,
) {
  const cutoff = new Date(now.getTime() - PROJECT_SHEET_REFRESH_MS).toISOString();
  const due = db.prepare(`
    SELECT s.id, s.project_id AS projectId FROM project_sheet_sources s
    JOIN projects p ON p.id = s.project_id
    WHERE p.status = 'active' AND COALESCE(s.last_attempt_at, s.synced_at) <= ?
    ORDER BY COALESCE(s.last_attempt_at, s.synced_at), s.id LIMIT 1
  `).get(cutoff) as DueSource | undefined;
  if (!due) return false;
  beforeSync?.(db);
  await sync(db, due.projectId, due.id);
  return true;
}

export function startProjectSheetRefresh(database: () => Db, beforeSync: (db: Db) => void) {
  let stopped = false;
  let timer: NodeJS.Timeout;
  let running: Promise<void> | undefined;
  const schedule = (delay: number) => {
    if (stopped) return;
    timer = setTimeout(() => {
      running = refreshNextProjectSheet(database(), new Date(), syncProjectSheet, beforeSync)
        .then(processed => schedule(processed ? 1_000 : 60_000))
        .catch(() => schedule(60_000)); // Source errors are persisted by the sync service.
    }, delay);
    timer.unref();
  };
  schedule(5_000);
  return async () => {
    stopped = true;
    clearTimeout(timer);
    await running;
  };
}
