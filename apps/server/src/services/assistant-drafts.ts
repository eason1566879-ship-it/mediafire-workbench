import type { Db } from '../db/connection.js';
import { err } from '../domain/errors.js';
import { nowIso } from '../domain/ids.js';

type Draft = { text: string; version: number };

function draftKey(db: Db, key: string) {
  if (key.length > 140 || !/^(?:chat_|new-)[A-Za-z0-9_-]+$/.test(key)) {
    throw err.validation('无效的对话草稿');
  }
  if (key.startsWith('chat_') && !db.prepare('SELECT 1 FROM ai_conversations WHERE id=?').get(key)) {
    throw err.notFound('这段对话已删除。');
  }
  return 'assistant:' + key;
}

export function getAssistantDraft(db: Db, key: string): Draft {
  const row = db.prepare('SELECT value_json, version FROM ui_drafts WHERE key=?')
    .get(draftKey(db, key)) as { value_json: string; version: number } | undefined;
  return row ? { text: JSON.parse(row.value_json).text, version: row.version } : { text: '', version: 0 };
}

export function saveAssistantDraft(db: Db, key: string, input: Draft): Draft {
  if (!input || typeof input.text !== 'string' || input.text.length > 10000 ||
      !Number.isSafeInteger(input.version) || input.version < 0 ||
      Object.keys(input).some(field => field !== 'text' && field !== 'version')) {
    throw err.validation('草稿格式或版本无效，正文最多 10000 字。');
  }
  return db.transaction(() => {
    const current = getAssistantDraft(db, key);
    if (current.text === input.text) return current;
    if (current.version !== input.version) throw err.conflict('另一页面已更新此草稿，请核对后再保存。');
    const version = current.version + 1;
    db.prepare(`INSERT INTO ui_drafts(key,value_json,version,updated_at) VALUES(?,?,?,?)
      ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json, version=excluded.version, updated_at=excluded.updated_at`)
      .run('assistant:' + key, JSON.stringify({ text: input.text }), version, nowIso());
    return { text: input.text, version };
  })();
}
