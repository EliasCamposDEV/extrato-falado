import { randomUUID } from 'node:crypto';
import type { Db } from '../db.ts';

/**
 * Conexao com um agregador de Open Finance. O `externalId` e o id do item no
 * agregador: ele sozinho nao abre dados (a credencial da aplicacao fica no
 * servidor), mas continua sendo um identificador de conta bancaria e por isso
 * nunca sai numa resposta HTTP: as rotas usam `toPublicItem`.
 */
export interface OpenFinanceItem {
  id: string;
  provider: string;
  externalId: string;
  label: string | null;
  status: 'pending' | 'ready' | 'error' | 'revoked';
  createdAt: string;
  lastSyncAt: string | null;
  revokedAt: string | null;
}

export interface PublicOpenFinanceItem {
  id: string;
  provider: string;
  label: string | null;
  status: OpenFinanceItem['status'];
  createdAt: string;
  lastSyncAt: string | null;
  revokedAt: string | null;
}

export function ensureOpenFinanceTables(db: Db): void {
  db.exec(`CREATE TABLE IF NOT EXISTS of_items (
    id TEXT PRIMARY KEY,
    session_hash TEXT NOT NULL,
    provider TEXT NOT NULL,
    external_id TEXT NOT NULL,
    label TEXT,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL,
    last_sync_at TEXT,
    revoked_at TEXT
  )`);
  // O indice antigo era global: duas sessoes nao podiam registrar o mesmo item.
  // Agora o escopo faz parte da unicidade. Bancos existentes trocam o indice.
  db.exec('DROP INDEX IF EXISTS ux_of_items_external');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS ux_of_items_scope ON of_items (provider, external_id, session_hash)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_of_items_session ON of_items (session_hash, created_at DESC)');
}

function rowToItem(row: any): OpenFinanceItem {
  return {
    id: String(row.id),
    provider: String(row.provider),
    externalId: String(row.external_id),
    label: row.label == null ? null : String(row.label),
    status: String(row.status) as OpenFinanceItem['status'],
    createdAt: String(row.created_at),
    lastSyncAt: row.last_sync_at == null ? null : String(row.last_sync_at),
    revokedAt: row.revoked_at == null ? null : String(row.revoked_at),
  };
}

export function toPublicItem(item: OpenFinanceItem): PublicOpenFinanceItem {
  return {
    id: item.id,
    provider: item.provider,
    label: item.label,
    status: item.status,
    createdAt: item.createdAt,
    lastSyncAt: item.lastSyncAt,
    revokedAt: item.revokedAt,
  };
}

/** Registra a conexao. Violacao do indice unico vira erro legivel, nao 500. */
export function createItem(
  db: Db,
  sessionHash: string,
  provider: string,
  externalId: string,
): OpenFinanceItem {
  const id = randomUUID();
  try {
    db.prepare(`INSERT INTO of_items (id, session_hash, provider, external_id, label, status, created_at, last_sync_at, revoked_at)
      VALUES (?, ?, ?, ?, NULL, 'pending', ?, NULL, NULL)`).run(
      id,
      sessionHash,
      provider,
      externalId,
      new Date().toISOString(),
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/UNIQUE/i.test(message)) throw new Error('conexao ja registrada');
    throw error;
  }
  const item = getItem(db, id, sessionHash);
  if (!item) throw new Error('conexao nao foi gravada');
  return item;
}

export function listItems(db: Db, sessionHash: string): OpenFinanceItem[] {
  const rows = db.prepare(`SELECT * FROM of_items
    WHERE session_hash = ? AND revoked_at IS NULL
    ORDER BY created_at DESC`).all(sessionHash) as unknown[];
  return rows.map(rowToItem);
}

/** Sempre filtra por sessao: o id interno sozinho nao autoriza nada. */
export function getItem(db: Db, id: string, sessionHash: string): OpenFinanceItem | null {
  const row = db.prepare('SELECT * FROM of_items WHERE id = ? AND session_hash = ?').get(id, sessionHash);
  return row ? rowToItem(row) : null;
}

export function setItemStatus(
  db: Db,
  id: string,
  status: OpenFinanceItem['status'],
  label?: string | null,
): void {
  db.prepare('UPDATE of_items SET status = ?, label = COALESCE(?, label) WHERE id = ?')
    .run(status, label ?? null, id);
}

export function markItemSynced(db: Db, id: string): void {
  db.prepare("UPDATE of_items SET status = 'ready', last_sync_at = ? WHERE id = ?")
    .run(new Date().toISOString(), id);
}

export function revokeItem(db: Db, id: string, sessionHash: string): boolean {
  const res = db.prepare(`UPDATE of_items SET status = 'revoked', revoked_at = ?
    WHERE id = ? AND session_hash = ? AND revoked_at IS NULL`)
    .run(new Date().toISOString(), id, sessionHash);
  return Number(res.changes ?? 0) > 0;
}

export function deleteItemsForSession(db: Db, sessionHash: string): number {
  const res = db.prepare('DELETE FROM of_items WHERE session_hash = ?').run(sessionHash);
  return Number(res.changes ?? 0);
}

/** Mesma regra da retencao das outras tabelas: so dados com sessao. */
export function deleteExpiredItems(db: Db, cutoffIso: string): number {
  const res = db.prepare("DELETE FROM of_items WHERE session_hash IS NOT NULL AND session_hash <> '' AND created_at < ?")
    .run(cutoffIso);
  return Number(res.changes ?? 0);
}

export function deleteAllItems(db: Db): number {
  const res = db.prepare('DELETE FROM of_items').run();
  return Number(res.changes ?? 0);
}
