import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import type { Scope } from './privacy.ts';

export type Db = DatabaseSync;

/**
 * Recorte visivel para uma sessao: dados globais (sem hash, do uso local e da
 * amostra) continuam aparecendo; os dados gravados por uma sessao so aparecem
 * para ela. Sem sessao, so os globais aparecem.
 */
export function sessionFilter(scope: Scope = {}, alias = ''): { sql: string; params: string[] } {
  const column = alias ? `${alias}.session_hash` : 'session_hash';
  if (scope.sessionHash) {
    return { sql: `(${column} IS NULL OR ${column} = ?)`, params: [scope.sessionHash] };
  }
  return { sql: `${column} IS NULL`, params: [] };
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS transactions (
  id              TEXT PRIMARY KEY,
  fitid           TEXT,
  account         TEXT NOT NULL DEFAULT 'principal',
  posted_at       TEXT NOT NULL,
  amount_cents    INTEGER NOT NULL,
  description     TEXT NOT NULL,
  merchant        TEXT NOT NULL,
  category        TEXT NOT NULL,
  category_source TEXT NOT NULL,
  source          TEXT NOT NULL DEFAULT 'sample',
  is_internal_transfer INTEGER NOT NULL DEFAULT 0,
  invoice_month   TEXT,
  installment_no  INTEGER,
  installment_total INTEGER,
  is_refund       INTEGER NOT NULL DEFAULT 0,
  transfer_manual INTEGER NOT NULL DEFAULT 0,
  session_hash    TEXT,
  created_at      TEXT
);
CREATE TABLE IF NOT EXISTS account_balances (
  account       TEXT PRIMARY KEY,
  balance_cents INTEGER NOT NULL,
  as_of         TEXT NOT NULL
);
`;

export interface TransactionRow {
  id: string;
  fitid?: string | null;
  account: string;
  postedAt: string;
  amountCents: number;
  description: string;
  merchant: string;
  category: string;
  categorySource: 'rule' | 'model' | 'manual';
  source?: 'sample' | 'imported';
  isInternalTransfer?: boolean;
  /** mes da fatura (aaaa-mm) quando o lancamento veio do cartao */
  invoiceMonth?: string | null;
  installmentNo?: number | null;
  installmentTotal?: number | null;
  /** estorno: credito que cancela um debito, nao conta como receita */
  isRefund?: boolean;
  /** marcacao manual de transferencia: +1 forca transferencia, -1 forca nao */
  transferManual?: number;
}

/** Detecta o constraint antigo de budgets, que nao incluia a sessao. */
function hasLegacyBudgetUnique(db: Db): boolean {
  const indexes = db.prepare('PRAGMA index_list(budgets)').all() as { name: string; unique: number }[];
  for (const index of indexes) {
    if (!index.unique) continue;
    const name = index.name.replace(/"/g, '""');
    const columns = (db.prepare(`PRAGMA index_info("${name}")`).all() as { name: string }[]).map((c) => c.name);
    if (columns.length === 2 && columns[0] === 'category' && columns[1] === 'month') return true;
  }
  return false;
}

export function openDb(file = ':memory:'): Db {
  const db = new DatabaseSync(file);
  if (file !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  db.exec(SCHEMA);
  db.exec('CREATE TABLE IF NOT EXISTS category_overrides (merchant TEXT PRIMARY KEY, category TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT (datetime(\'now\')))');
  // o escopo entra no indice unico criado na migracao abaixo (nao na tabela):
  // UNIQUE(category, month) impedia duas sessoes de terem o mesmo orcamento.
  db.exec('CREATE TABLE IF NOT EXISTS budgets (id INTEGER PRIMARY KEY AUTOINCREMENT, category TEXT NOT NULL, month TEXT NOT NULL, limit_cents INTEGER NOT NULL, session_hash TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)');
  db.exec(`CREATE TABLE IF NOT EXISTS manual_entries (
    id TEXT PRIMARY KEY,
    amount_cents INTEGER NOT NULL,
    direction TEXT NOT NULL CHECK (direction IN ('in','out')),
    posted_at TEXT NOT NULL,
    category TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    tags TEXT NOT NULL DEFAULT '[]',
    account TEXT NOT NULL DEFAULT 'principal',
    payment_method TEXT,
    recurring_template_id TEXT,
    session_hash TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS saved_questions (
    id TEXT PRIMARY KEY,
    question TEXT NOT NULL,
    session_hash TEXT,
    created_at TEXT NOT NULL
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS recurring_templates (
    id TEXT PRIMARY KEY,
    amount_cents INTEGER NOT NULL,
    direction TEXT NOT NULL CHECK (direction IN ('in','out')),
    category TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    frequency TEXT NOT NULL CHECK (frequency IN ('weekly','monthly')),
    day_of_month INTEGER,
    weekday INTEGER,
    start_date TEXT NOT NULL,
    end_date TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    session_hash TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS category_rules (
    id TEXT PRIMARY KEY,
    keyword TEXT NOT NULL,
    category TEXT NOT NULL,
    session_hash TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`);
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS ux_category_rules_keyword ON category_rules (keyword, COALESCE(session_hash, \'\'))');
  db.exec(`CREATE TABLE IF NOT EXISTS savings_goals (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    target_cents INTEGER NOT NULL,
    saved_cents INTEGER NOT NULL DEFAULT 0,
    deadline TEXT,
    session_hash TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS idx_savings_session ON savings_goals (session_hash)');
  // migracao: bancos antigos sem a coluna source
  const cols = db.prepare("PRAGMA table_info(transactions)").all() as { name: string }[];
  const names = new Set(cols.map((c) => c.name));
  if (!names.has('source')) {
    db.exec("ALTER TABLE transactions ADD COLUMN source TEXT NOT NULL DEFAULT 'sample'");
  }
  if (!names.has('is_internal_transfer')) {
    db.exec('ALTER TABLE transactions ADD COLUMN is_internal_transfer INTEGER NOT NULL DEFAULT 0');
  }
  // fatura de cartao: o mes da fatura atravessa o mes da compra
  if (!names.has('invoice_month')) {
    db.exec('ALTER TABLE transactions ADD COLUMN invoice_month TEXT');
  }
  if (!names.has('installment_no')) {
    db.exec('ALTER TABLE transactions ADD COLUMN installment_no INTEGER');
  }
  if (!names.has('installment_total')) {
    db.exec('ALTER TABLE transactions ADD COLUMN installment_total INTEGER');
  }
  if (!names.has('is_refund')) {
    db.exec('ALTER TABLE transactions ADD COLUMN is_refund INTEGER NOT NULL DEFAULT 0');
  }
  if (!names.has('transfer_manual')) {
    db.exec('ALTER TABLE transactions ADD COLUMN transfer_manual INTEGER NOT NULL DEFAULT 0');
  }
  // isolamento por sessao do que o Open Finance sincroniza: bancos antigos
  // ganham a coluna e as linhas existentes continuam globais (session_hash NULL).
  if (!names.has('session_hash')) {
    db.exec('ALTER TABLE transactions ADD COLUMN session_hash TEXT');
  }
  // a purga por retencao precisa da data de gravacao, nao da data do lancamento
  if (!names.has('created_at')) {
    db.exec('ALTER TABLE transactions ADD COLUMN created_at TEXT');
  }
  // migracao de privacidade: isolamento por sessao anonima na demo publica.
  // Bancos antigos continuam legiveis: as linhas sem hash sao do uso local.
  for (const table of ['manual_entries', 'recurring_templates', 'budgets']) {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
    if (!columns.some((c) => c.name === 'session_hash')) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN session_hash TEXT`);
    }
    // a retencao precisa saber quando o dado foi escrito. ALTER TABLE so
    // aceita DEFAULT constante: CURRENT_TIMESTAMP daria erro em base antiga.
    if (table === 'budgets' && !columns.some((c) => c.name === 'created_at')) {
      const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
      db.exec(`ALTER TABLE budgets ADD COLUMN created_at TEXT NOT NULL DEFAULT '${now}'`);
    }
  }
  // SQLite nao deixa remover um UNIQUE de tabela existente: recria a tabela
  // preservando as linhas (inclusive as antigas, sem session_hash).
  if (hasLegacyBudgetUnique(db)) {
    db.exec(`
      CREATE TABLE budgets_migrated (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        category TEXT NOT NULL,
        month TEXT NOT NULL,
        limit_cents INTEGER NOT NULL,
        session_hash TEXT,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      INSERT INTO budgets_migrated (id, category, month, limit_cents, session_hash, created_at)
        SELECT id, category, month, limit_cents, session_hash, created_at FROM budgets;
      DROP TABLE budgets;
      ALTER TABLE budgets_migrated RENAME TO budgets;
    `);
  }
  // COALESCE trata o uso local (session_hash NULL) como um escopo só, sem
  // permitir duas linhas iguais por causa do NULL do SQLite.
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS ux_budget_scope ON budgets (category, month, COALESCE(session_hash, ''))");

  // indices (criados depois da migracao para nao falhar em bases antigas)
  db.exec('CREATE INDEX IF NOT EXISTS idx_tx_date ON transactions (posted_at)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_tx_category ON transactions (category)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_tx_source ON transactions (source)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_tx_merchant ON transactions (merchant)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_tx_invoice ON transactions (invoice_month)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_tx_session ON transactions (session_hash)');
  // o id ja e derivado de (conta, data, valor, estabelecimento). Um indice unico nessa
  // mesma tupla apagava compras legitimamente repetidas (duas passagens iguais no mesmo
  // dia); quem garante o dedupe do reimport e o id + o fitid.
  db.exec('DROP INDEX IF EXISTS ux_tx_dedupe');
  // bancos entregam um identificador estavel por lancamento (FITID / "Identificador").
  // Quando existe, ele manda no dedupe: mudar a descricao nao cria linha nova.
  // o mesmo fitid pode existir em sessoes diferentes: o indice inclui o escopo
  db.exec('DROP INDEX IF EXISTS ux_tx_fitid');
  db.exec(`DELETE FROM transactions WHERE fitid IS NOT NULL AND rowid NOT IN (
    SELECT MIN(rowid) FROM transactions WHERE fitid IS NOT NULL GROUP BY account, fitid, COALESCE(session_hash, '')
  )`);
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS ux_tx_fitid ON transactions (account, fitid, COALESCE(session_hash, '')) WHERE fitid IS NOT NULL");
  db.exec('CREATE INDEX IF NOT EXISTS idx_manual_date ON manual_entries (posted_at)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_manual_category ON manual_entries (category)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_manual_account ON manual_entries (account)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_recurring_active ON recurring_templates (active)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_manual_session ON manual_entries (session_hash)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_recurring_session ON recurring_templates (session_hash)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_budget_session ON budgets (session_hash)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_saved_questions_session ON saved_questions (session_hash)');
  return db;
}

/** Insere ignorando duplicatas (mesma conta, data, valor e estabelecimento). */
export function insertTransactions(db: Db, rows: TransactionRow[], scope: Scope = {}): { inserted: number; duplicates: number } {
  const stmt = db.prepare(`
    INSERT OR IGNORE INTO transactions
      (id, fitid, account, posted_at, amount_cents, description, merchant, category, category_source, source, is_internal_transfer, invoice_month, installment_no, installment_total, is_refund, transfer_manual, session_hash, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const sessionHash = scope.sessionHash ?? null;
  const createdAt = new Date().toISOString();
  let inserted = 0;
  db.exec('BEGIN');
  try {
    for (const r of rows) {
      const res = stmt.run(
        r.id, r.fitid ?? null, r.account, r.postedAt, r.amountCents,
        r.description, r.merchant, r.category, r.categorySource, r.source ?? 'sample', r.isInternalTransfer ? 1 : 0,
        r.invoiceMonth ?? null, r.installmentNo ?? null, r.installmentTotal ?? null,
        r.isRefund ? 1 : 0, r.transferManual ?? 0, sessionHash, createdAt,
      );
      inserted += Number(res.changes);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return { inserted, duplicates: rows.length - inserted };
}

export function countTransactions(db: Db, scope: Scope = {}): number {
  const filter = sessionFilter(scope);
  const row = db.prepare(`SELECT COUNT(*) AS n FROM transactions WHERE ${filter.sql}`).get(...filter.params) as { n: number };
  return Number(row.n);
}

export function countBySource(db: Db, scope: Scope = {}): { sample: number; imported: number } {
  const filter = sessionFilter(scope);
  const rows = db.prepare(`SELECT source, COUNT(*) AS n FROM transactions WHERE ${filter.sql} GROUP BY source`).all(...filter.params) as { source: string; n: number }[];
  const out = { sample: 0, imported: 0 };
  for (const r of rows) {
    if (r.source === 'imported') out.imported = Number(r.n);
    else out.sample += Number(r.n);
  }
  return out;
}

export function deleteImported(db: Db, scope: Scope = {}): number {
  const filter = sessionFilter(scope);
  const res = db.prepare(`DELETE FROM transactions WHERE source = 'imported' AND ${filter.sql}`).run(...filter.params);
  return Number(res.changes);
}

export function getAccountBalance(db: Db, account: string): { balanceCents: number; asOf: string } | null {
  const row = db.prepare('SELECT balance_cents, as_of FROM account_balances WHERE account = ?').get(account) as { balance_cents: number; as_of: string } | undefined;
  if (!row) return null;
  return { balanceCents: Number(row.balance_cents), asOf: String(row.as_of) };
}

export function setAccountBalance(db: Db, account: string, balanceCents: number, asOf: string): void {
  db.prepare('INSERT INTO account_balances (account, balance_cents, as_of) VALUES (?, ?, ?) ON CONFLICT(account) DO UPDATE SET balance_cents = excluded.balance_cents, as_of = excluded.as_of').run(account, balanceCents, asOf);
}

export function countCrossAccountDuplicates(db: Db, scope: Scope = {}): number {
  const filterA = sessionFilter(scope, 'a');
  const filterB = sessionFilter(scope, 'b');
  const row = db.prepare(`
    SELECT COUNT(DISTINCT a.id) AS n
    FROM transactions a
    JOIN transactions b ON a.posted_at = b.posted_at
      AND a.amount_cents = b.amount_cents
      AND a.merchant = b.merchant
      AND a.account <> b.account
    WHERE ${filterA.sql} AND ${filterB.sql}
  `).get(...filterA.params, ...filterB.params) as { n: number };
  return Number(row.n);
}

export function distinctAccounts(db: Db, scope: Scope = {}): string[] {
  const filter = sessionFilter(scope);
  const rows = db.prepare(`SELECT DISTINCT account FROM transactions WHERE ${filter.sql} ORDER BY account`).all(...filter.params) as { account: string }[];
  return rows.map((r) => String(r.account));
}

/** Marca pares de lancamentos que parecem transferencia entre contas proprias. */
export function detectInternalTransfers(db: Db, scope: Scope = {}): number {
  const filter = sessionFilter(scope);
  // reset only automatic ones; manual marks survive re-detection
  db.prepare(`UPDATE transactions SET is_internal_transfer = 0 WHERE transfer_manual = 0 AND ${filter.sql}`).run(...filter.params);
  const rows = db
    .prepare(`SELECT id, account, posted_at, amount_cents, merchant, transfer_manual FROM transactions WHERE ${filter.sql}`)
    .all(...filter.params) as { id: string; account: string; posted_at: string; amount_cents: number; merchant: string; transfer_manual: number }[];
  const byKey = new Map<string, typeof rows>();
  for (const r of rows) {
    const key = `${Math.abs(r.amount_cents)}`;
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key)!.push(r);
  }
  const pairs: string[][] = [];
  const used = new Set<string>();
  for (const group of byKey.values()) {
    if (group.length < 2) continue;
    for (let i = 0; i < group.length; i++) {
      for (let j = i + 1; j < group.length; j++) {
        const a = group[i]!;
        const b = group[j]!;
        if (a.account === b.account) continue;
        if (a.transfer_manual !== 0 || b.transfer_manual !== 0) continue;
        if (used.has(a.id) || used.has(b.id)) continue;
        if (Math.sign(a.amount_cents) === Math.sign(b.amount_cents)) continue;
        const da = new Date(a.posted_at).getTime();
        const dbt = new Date(b.posted_at).getTime();
        if (Math.abs(da - dbt) > 3 * 86400000) continue;
const ma = a.merchant.toLowerCase().replace(/^enviado\s+/, '');
        const mb = b.merchant.toLowerCase().replace(/^enviado\s+/, '');
        const related = ma.length > 0 && mb.length > 0 && (ma === mb || ma.includes(mb) || mb.includes(ma));
        if (!related) continue;
        pairs.push([a.id, b.id]);
        used.add(a.id);
        used.add(b.id);
      }
    }
  }
  db.exec('BEGIN');
  try {
    const stmt = db.prepare('UPDATE transactions SET is_internal_transfer = 1 WHERE id = ?');
    for (const pair of pairs) {
      const a = pair[0]!;
      const b = pair[1]!;
      stmt.run(a);
      stmt.run(b);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return pairs.length;
}

/** Marca manualmente um lançamento como transferência interna (ou desfaz). */
export function markInternalTransfer(db: Db, id: string, value: boolean, scope: Scope = {}): boolean {
  const filter = sessionFilter(scope);
  const row = db.prepare(`SELECT id FROM transactions WHERE id = ? AND ${filter.sql}`).get(id, ...filter.params) as { id: string } | undefined;
  if (!row) return false;
  db.prepare(`UPDATE transactions SET is_internal_transfer = ?, transfer_manual = ? WHERE id = ? AND ${filter.sql}`)
    .run(value ? 1 : 0, value ? 1 : -1, id, ...filter.params);
  return true;
}

export interface TransferCandidate {
  outId: string;
  inId: string;
  amountCents: number;
  outDate: string;
  inDate: string;
  outAccount: string;
  inAccount: string;
  outDescription: string;
  inDescription: string;
  /** as duas pontas ja estao marcadas como transferencia interna */
  detected: boolean;
  /** por que o par foi sugerido */
  reason: 'descricao' | 'data';
}

/**
 * Pares que parecem transferencia entre contas proprias, para revisao assistida.
 * Mais tolerante que detectInternalTransfers: aceita valor igual e ate 5 dias de
 * diferenca mesmo com descricoes diferentes. Ignora o que a pessoa ja descartou.
 */
export function transferCandidates(db: Db, scope: Scope = {}, limit = 100): TransferCandidate[] {
  const filter = sessionFilter(scope);
  const rows = db
    .prepare(
      `SELECT id, account, posted_at, amount_cents, merchant, description, is_internal_transfer, transfer_manual
       FROM transactions WHERE ${filter.sql} AND transfer_manual <> -1
       ORDER BY posted_at DESC`,
    )
    .all(...filter.params) as {
      id: string; account: string; posted_at: string; amount_cents: number; merchant: string;
      description: string; is_internal_transfer: number; transfer_manual: number;
    }[];
  const byAmount = new Map<number, typeof rows>();
  for (const row of rows) {
    const key = Math.abs(Number(row.amount_cents));
    if (key === 0) continue;
    if (!byAmount.has(key)) byAmount.set(key, []);
    byAmount.get(key)!.push(row);
  }
  const used = new Set<string>();
  const candidates: TransferCandidate[] = [];
  for (const group of byAmount.values()) {
    for (let i = 0; i < group.length && candidates.length < limit; i++) {
      for (let j = i + 1; j < group.length && candidates.length < limit; j++) {
        const a = group[i]!;
        const b = group[j]!;
        if (a.account === b.account) continue;
        if (Math.sign(a.amount_cents) === Math.sign(b.amount_cents)) continue;
        if (used.has(a.id) || used.has(b.id)) continue;
        const days = Math.abs(new Date(a.posted_at).getTime() - new Date(b.posted_at).getTime()) / 86400000;
        if (days > 5) continue;
        const ma = a.merchant.toLowerCase().replace(/^enviado\s+/, '');
        const mb = b.merchant.toLowerCase().replace(/^enviado\s+/, '');
        const related = ma.length > 0 && mb.length > 0 && (ma === mb || ma.includes(mb) || mb.includes(ma));
        const out = a.amount_cents < 0 ? a : b;
        const inc = a.amount_cents < 0 ? b : a;
        candidates.push({
          outId: out.id,
          inId: inc.id,
          amountCents: Math.abs(Number(a.amount_cents)),
          outDate: out.posted_at,
          inDate: inc.posted_at,
          outAccount: out.account,
          inAccount: inc.account,
          outDescription: out.merchant || out.description,
          inDescription: inc.merchant || inc.description,
          detected: a.is_internal_transfer === 1 && b.is_internal_transfer === 1,
          reason: related ? 'descricao' : 'data',
        });
        used.add(a.id);
        used.add(b.id);
      }
    }
  }
  return candidates.sort((x, y) => (x.outDate < y.outDate ? 1 : -1));
}
/** Marca um crédito como estorno: sai do total de receitas. */
export function markRefund(db: Db, id: string, value: boolean, scope: Scope = {}): boolean {
  const filter = sessionFilter(scope);
  const row = db.prepare(`SELECT id FROM transactions WHERE id = ? AND ${filter.sql}`).get(id, ...filter.params) as { id: string } | undefined;
  if (!row) return false;
  db.prepare(`UPDATE transactions SET is_refund = ? WHERE id = ? AND ${filter.sql}`).run(value ? 1 : 0, id, ...filter.params);
  return true;
}

export function getOverrideCategory(db: Db, merchant: string): string | null {
  const row = db.prepare('SELECT category FROM category_overrides WHERE merchant = ?').get(merchant) as { category: string } | undefined;
  return row?.category ?? null;
}

export function setOverrideCategory(db: Db, merchant: string, category: string): void {
  db.prepare('INSERT INTO category_overrides (merchant, category) VALUES (?, ?) ON CONFLICT(merchant) DO UPDATE SET category = excluded.category, updated_at = datetime(\'now\')').run(merchant, category);
}

export function applyOverridesToTransactions(db: Db, merchant: string, category: string, scope: Scope = {}): number {
  const filter = sessionFilter(scope);
  const res = db.prepare(`UPDATE transactions SET category = ?, category_source = 'manual' WHERE merchant = ? AND ${filter.sql}`)
    .run(category, merchant, ...filter.params);
  return Number(res.changes ?? 0);
}

/** Reclassifica varias transacoes de uma vez, sempre dentro do escopo da sessao. */
export function bulkSetCategory(db: Db, ids: string[], category: string, scope: Scope = {}): number {
  if (ids.length === 0) return 0;
  const filter = sessionFilter(scope);
  const placeholders = ids.map(() => '?').join(',');
  const res = db.prepare(`UPDATE transactions SET category = ?, category_source = 'manual'
      WHERE id IN (${placeholders}) AND ${filter.sql}`)
    .run(category, ...ids, ...filter.params);
  return Number(res.changes ?? 0);
}
export function listBudgets(db: Db, month: string, scope: Scope = {}): { category: string; limitCents: number }[] {
  // session_hash IS ? compara NULL com NULL sem tratar o uso local como demo
  return db.prepare('SELECT category, limit_cents AS limitCents FROM budgets WHERE month = ? AND session_hash IS ?')
    .all(month, scope.sessionHash ?? null) as { category: string; limitCents: number }[];
}
export function upsertBudget(db: Db, category: string, month: string, limitCents: number, scope: Scope = {}): void {
  // atomico: duas sessoes com a mesma categoria/mes nao colidem, e uma so
  // sessao continua atualizando a propria linha em vez de duplicá-la.
  db.prepare(`INSERT INTO budgets (category, month, limit_cents, session_hash)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(category, month, COALESCE(session_hash, ''))
    DO UPDATE SET limit_cents = excluded.limit_cents, created_at = CURRENT_TIMESTAMP`)
    .run(category, month, limitCents, scope.sessionHash ?? null);
}
export function deleteBudget(db: Db, category: string, month: string, scope: Scope = {}): void {
  db.prepare('DELETE FROM budgets WHERE category = ? AND month = ? AND session_hash IS ?')
    .run(category, month, scope.sessionHash ?? null);
}

// ---- Metas de poupanca ----

export interface SavingsGoal {
  id: string;
  name: string;
  targetCents: number;
  savedCents: number;
  deadline: string | null;
}

export interface SavingsGoalInput {
  name: string;
  targetCents: number;
  savedCents?: number;
  deadline?: string | null;
}

export function listSavingsGoals(db: Db, scope: Scope = {}): SavingsGoal[] {
  const filter = sessionFilter(scope);
  return db.prepare(`SELECT id, name, target_cents AS targetCents, saved_cents AS savedCents, deadline
      FROM savings_goals WHERE ${filter.sql} ORDER BY created_at ASC`)
    .all(...filter.params) as unknown as SavingsGoal[];
}

export function createSavingsGoal(db: Db, input: SavingsGoalInput, scope: Scope = {}): SavingsGoal {
  const id = randomUUID();
  db.prepare(`INSERT INTO savings_goals (id, name, target_cents, saved_cents, deadline, session_hash)
      VALUES (?, ?, ?, ?, ?, ?)`)
    .run(id, input.name, input.targetCents, input.savedCents ?? 0, input.deadline ?? null, scope.sessionHash ?? null);
  return { id, name: input.name, targetCents: input.targetCents, savedCents: input.savedCents ?? 0, deadline: input.deadline ?? null };
}

export function updateSavingsGoal(db: Db, id: string, input: Partial<SavingsGoalInput>, scope: Scope = {}): SavingsGoal | null {
  const filter = sessionFilter(scope);
  const current = db.prepare(`SELECT id, name, target_cents AS targetCents, saved_cents AS savedCents, deadline
      FROM savings_goals WHERE id = ? AND ${filter.sql}`).get(id, ...filter.params) as unknown as SavingsGoal | undefined;
  if (!current) return null;
  const next: SavingsGoal = {
    id,
    name: input.name ?? current.name,
    targetCents: input.targetCents ?? current.targetCents,
    savedCents: input.savedCents ?? current.savedCents,
    deadline: input.deadline === undefined ? current.deadline : input.deadline,
  };
  db.prepare(`UPDATE savings_goals SET name = ?, target_cents = ?, saved_cents = ?, deadline = ?, updated_at = datetime('now')
      WHERE id = ? AND ${filter.sql}`)
    .run(next.name, next.targetCents, next.savedCents, next.deadline, id, ...filter.params);
  return next;
}

export function deleteSavingsGoal(db: Db, id: string, scope: Scope = {}): boolean {
  const filter = sessionFilter(scope);
  const res = db.prepare(`DELETE FROM savings_goals WHERE id = ? AND ${filter.sql}`).run(id, ...filter.params);
  return Number(res.changes ?? 0) > 0;
}

// ---- Regras de categorizacao por palavra-chave ----

export interface CategoryRule {
  id: string;
  keyword: string;
  category: string;
}

export function listCategoryRules(db: Db, scope: Scope = {}): CategoryRule[] {
  const filter = sessionFilter(scope);
  return db.prepare(`SELECT id, keyword, category FROM category_rules WHERE ${filter.sql} ORDER BY keyword COLLATE NOCASE`)
    .all(...filter.params) as unknown as CategoryRule[];
}

/** Cria ou atualiza a regra da palavra-chave e reaplica sobre as transacoes. */
export function upsertCategoryRule(db: Db, keyword: string, category: string, scope: Scope = {}): CategoryRule {
  const normalized = keyword.trim().toLowerCase();
  const sessionHash = scope.sessionHash ?? null;
  const existing = db.prepare('SELECT id FROM category_rules WHERE keyword = ? AND session_hash IS ?')
    .get(normalized, sessionHash) as { id: string } | undefined;
  const id = existing?.id ?? randomUUID();
  if (existing) {
    db.prepare('UPDATE category_rules SET category = ?, updated_at = datetime(\'now\') WHERE id = ?')
      .run(category, id);
  } else {
    db.prepare('INSERT INTO category_rules (id, keyword, category, session_hash) VALUES (?, ?, ?, ?)')
      .run(id, normalized, category, sessionHash);
  }
  applyCategoryRuleToTransactions(db, normalized, category, scope);
  return { id, keyword: normalized, category };
}

export function deleteCategoryRule(db: Db, id: string, scope: Scope = {}): boolean {
  const filter = sessionFilter(scope);
  const res = db.prepare(`DELETE FROM category_rules WHERE id = ? AND ${filter.sql}`).run(id, ...filter.params);
  return Number(res.changes ?? 0) > 0;
}

/** Reaplica todas as regras (usado apos importar um extrato novo). */
export function applyAllCategoryRules(db: Db, scope: Scope = {}): number {
  let changed = 0;
  for (const rule of listCategoryRules(db, scope)) {
    changed += applyCategoryRuleToTransactions(db, rule.keyword, rule.category, scope);
  }
  return changed;
}

/**
 * Marca como 'manual': a decisao veio da pessoa, e uma reclassificacao por
 * estabelecimento nao deve desfazer a regra. So toca em transacoes ainda automaticas.
 */
export function applyCategoryRuleToTransactions(db: Db, keyword: string, category: string, scope: Scope = {}): number {
  const filter = sessionFilter(scope);
  const like = `%${escapeLike(keyword.toLowerCase())}%`;
  const res = db.prepare(`UPDATE transactions SET category = ?, category_source = 'manual'
      WHERE (lower(merchant) LIKE ? ESCAPE '\\' OR lower(description) LIKE ? ESCAPE '\\')
      AND category_source <> 'manual' AND ${filter.sql}`)
    .run(category, like, like, ...filter.params);
  return Number(res.changes ?? 0);
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

