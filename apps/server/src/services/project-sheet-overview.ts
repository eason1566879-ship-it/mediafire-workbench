import type { Db } from '../db/connection.js';
import type { ProjectSheetMapping, ProjectSheetRow } from '../domain/project-sheet-contracts.js';
import { projectProgress, type ProgressStage } from '../domain/project-sheet-progress.js';

type StageCounts = Record<ProgressStage, number>;
type Overview = StageCounts & {
  projectId: string; projectName: string; sources: number; total: number; people: number;
  lastSyncedAt: string | null; syncError: boolean;
};
type SourceStamp = {
  id: string; projectId: string; version: number; syncedAt: string; syncError: number;
};
type SourceCounts = {stamp: string; counts: StageCounts; total: number; people: Set<string>};
const caches = new WeakMap<Db, Map<string, SourceCounts>>();
const zero = (): StageCounts => ({brandApproved: 0, unavailable: 0, confirmed: 0, published: 0});

// Polling the workbench only reads snapshot metadata until a source has actually changed.
export function projectSheetOverview(db: Db, activeOnly = true): Overview[] {
  return db.transaction(() => {
    const projects = db.prepare('SELECT id, name FROM projects ' +
      (activeOnly ? "WHERE status='active' " : '') + 'ORDER BY name, id')
      .all() as {id: string; name: string}[];
    const sources = db.prepare(`SELECT id, project_id projectId, version, synced_at syncedAt,
      last_error IS NOT NULL syncError FROM project_sheet_sources ORDER BY project_id, id`).all() as SourceStamp[];
    const groups = new Map<string, SourceStamp[]>();
    for (const source of sources) {
      const group = groups.get(source.projectId) ?? [];
      group.push(source);
      groups.set(source.projectId, group);
    }
    const cache = caches.get(db) ?? new Map<string, SourceCounts>();
    caches.set(db, cache);
    const ids = new Set(sources.map(source => source.id));
    for (const id of cache.keys()) if (!ids.has(id)) cache.delete(id);
    const snapshot = db.prepare('SELECT rows_json, mapping_json FROM project_sheet_sources WHERE id=?');
    return projects.map(({id, name}) => {
      const group = groups.get(id) ?? [];
      const result: Overview = {projectId: id, projectName: name, ...zero(), sources: group.length,
        total: 0, people: 0, lastSyncedAt: null, syncError: false};
      const people = new Set<string>();
      for (const source of group) {
        const stamp = source.version + '/' + source.syncedAt;
        let saved = cache.get(source.id);
        if (!saved || saved.stamp !== stamp) {
          const data = snapshot.get(source.id) as {rows_json: string; mapping_json: string};
          const rows: ProjectSheetRow[] = JSON.parse(data.rows_json);
          const mapping: ProjectSheetMapping = JSON.parse(data.mapping_json);
          saved = {stamp, counts: zero(), total: rows.length, people: new Set<string>()};
          for (const row of rows) {
            for (const stage of projectProgress(row, {mapping}).stages) saved.counts[stage]++;
            if (row.creatorId) saved.people.add(row.creatorId);
          }
          cache.set(source.id, saved);
        }
        for (const stage of Object.keys(saved.counts) as ProgressStage[]) result[stage] += saved.counts[stage];
        result.total += saved.total;
        for (const person of saved.people) people.add(person);
        if (!result.lastSyncedAt || source.syncedAt < result.lastSyncedAt) result.lastSyncedAt = source.syncedAt;
        if (source.syncError) result.syncError = true;
      }
      result.people = people.size;
      return result;
    });
  })();
}
