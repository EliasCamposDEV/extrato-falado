import {
  countBySource,
  countTransactions,
  distinctAccounts,
  listBudgets,
  sessionFilter,
  type Db,
} from './db.ts';
import { monthFromIso, shiftMonth } from './domain/dates.ts';
import { manualTotalsAndCategories } from './manual.ts';
import type { Scope as PrivacyScope } from './privacy.ts';

function mergeCategories(
  a: { label: string; totalCents: number; count: number }[],
  b: { label: string; totalCents: number; count: number }[],
): { label: string; totalCents: number; count: number }[] {
  const map = new Map<string, { totalCents: number; count: number }>();
  for (const c of a) {
    const cur = map.get(c.label) ?? { totalCents: 0, count: 0 };
    cur.totalCents += c.totalCents;
    cur.count += c.count;
    map.set(c.label, cur);
  }
  for (const c of b) {
    const cur = map.get(c.label) ?? { totalCents: 0, count: 0 };
    cur.totalCents += c.totalCents;
    cur.count += c.count;
    map.set(c.label, cur);
  }
  return [...map.entries()]
    .map(([label, v]) => ({ label, totalCents: v.totalCents, count: v.count }))
    .sort((x, y) => y.totalCents - x.totalCents);
}

/** Recorte de datas: o mês das abas ou um período livre (de/até). */
export interface Period {
  from: string;
  to: string;
}

/** Filtros de escopo que atravessam todas as consultas de resumo. */
interface Scope {
  source?: string;
  account?: string;
  invoice?: string;
  includeInternal?: boolean;
}

/** Monta o WHERE comum a todas as consultas de resumo. */
function scopeWhere(period: Period, scope: Scope, extra: string[] = [], privacy: PrivacyScope = {}): { where: string; params: (string | number)[] } {
  const clauses: string[] = ['posted_at >= ?', 'posted_at <= ?'];
  const params: (string | number)[] = [period.from, period.to];
  // dados globais (NULL) + os da propria sessao; sem sessao, so os globais
  const session = sessionFilter(privacy);
  clauses.push(session.sql);
  params.push(...session.params);
  if (scope.source && scope.source !== 'all') { clauses.push('source = ?'); params.push(scope.source); }
  if (scope.account) { clauses.push('account = ?'); params.push(scope.account); }
  if (scope.invoice) { clauses.push('invoice_month = ?'); params.push(scope.invoice); }
  if (!scope.includeInternal) clauses.push('is_internal_transfer = 0');
  for (const e of extra) clauses.push(e);
  return { where: clauses.join(' AND '), params };
}

/** Dias corridos entre duas datas ISO, contando as duas pontas. */
function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000) + 1;
}

function addDays(iso: string, delta: number): string {
  const date = new Date(`${iso}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + delta);
  return date.toISOString().slice(0, 10);
}

/** Meses (aaaa-mm) tocados por um período. */
function monthsInRange(from: string, to: string): string[] {
  const months: string[] = [];
  let year = Number(from.slice(0, 4));
  let month = Number(from.slice(5, 7));
  const endYear = Number(to.slice(0, 4));
  const endMonth = Number(to.slice(5, 7));
  while (year < endYear || (year === endYear && month <= endMonth)) {
    months.push(`${year}-${String(month).padStart(2, '0')}`);
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }
  return months;
}

/** Período anterior de mesmo tamanho: é ele que um recorte livre compara. */
export function previousPeriod({ from, to }: Period): Period {
  const days = daysBetween(from, to);
  const previousTo = addDays(from, -1);
  return { from: addDays(previousTo, -(days - 1)), to: previousTo };
}

function categoriesForPeriod(db: Db, { from, to }: Period, source?: string, account?: string, includeInternal?: boolean, privacy: PrivacyScope = {}): { label: string; totalCents: number; count: number }[] {
  const { where, params } = scopeWhere({ from, to }, { source, account, includeInternal }, ['amount_cents < 0'], privacy);
  const rows = db
    .prepare(`SELECT category AS label, ABS(SUM(amount_cents)) AS total_cents, COUNT(*) AS n FROM transactions WHERE ${where} GROUP BY category ORDER BY total_cents DESC`)
    .all(...params) as { label: string; total_cents: number; n: number }[];
  return rows.map((r) => ({ label: r.label, totalCents: Number(r.total_cents), count: Number(r.n) }));
}

function totalsForPeriod(db: Db, { from, to }: Period, source?: string, account?: string, includeInternal?: boolean, privacy: PrivacyScope = {}): { outCents: number; inCents: number; count: number } {
  const { where, params } = scopeWhere({ from, to }, { source, account, includeInternal }, [], privacy);
  const row = db
    .prepare(`SELECT COALESCE(SUM(CASE WHEN amount_cents < 0 THEN amount_cents END), 0) AS out_cents, COALESCE(SUM(CASE WHEN amount_cents > 0 AND is_refund = 0 THEN amount_cents END), 0) AS in_cents, COUNT(*) AS n FROM transactions WHERE ${where}`)
    .get(...params) as { out_cents: number; in_cents: number; n: number };
  return { outCents: Math.abs(Number(row.out_cents)), inCents: Number(row.in_cents), count: Number(row.n) };
}

export function comparePeriods(db: Db, period: Period, previous: Period, source?: string, account?: string, includeInternal?: boolean, includeManual?: boolean, scope: PrivacyScope = {}) {
  const month = period.to.slice(0, 7);
  const previousMonth = previous.to.slice(0, 7);
  const currentTotal = totalsForPeriod(db, period, source, account, includeInternal, scope);
  const previousTotal = totalsForPeriod(db, previous, source, account, includeInternal, scope);

  let currentCats = categoriesForPeriod(db, period, source, account, includeInternal, scope);
  let previousCats = categoriesForPeriod(db, previous, source, account, includeInternal, scope);

  let curManual = { outCents: 0, inCents: 0, count: 0, categories: [] as { label: string; totalCents: number; count: number }[] };
  let prevManual = { outCents: 0, inCents: 0, count: 0, categories: [] as { label: string; totalCents: number; count: number }[] };
  if (includeManual) {
    curManual = manualTotalsAndCategories(db, period.from, period.to, scope);
    prevManual = manualTotalsAndCategories(db, previous.from, previous.to, scope);
    currentTotal.outCents += curManual.outCents;
    currentTotal.inCents += curManual.inCents;
    currentTotal.count += curManual.count;
    previousTotal.outCents += prevManual.outCents;
    previousTotal.inCents += prevManual.inCents;
    previousTotal.count += prevManual.count;
    currentCats = mergeCategories(currentCats, curManual.categories);
    previousCats = mergeCategories(previousCats, prevManual.categories);
  }
  const prevMap = new Map(previousCats.map((c) => [c.label, c.totalCents]));

  const deltas = currentCats.map((c) => {
    const prev = prevMap.get(c.label) ?? 0;
    const delta = c.totalCents - prev;
    const pct = prev > 0 ? Math.round((delta / prev) * 100) : (c.totalCents > 0 ? 100 : 0);
    return { label: c.label, currentCents: c.totalCents, previousCents: prev, deltaCents: delta, deltaPct: pct };
  });
  // categorias que sumiram este mes
  for (const pc of previousCats) {
    if (!currentCats.some((c) => c.label === pc.label)) {
      deltas.push({ label: pc.label, currentCents: 0, previousCents: pc.totalCents, deltaCents: -pc.totalCents, deltaPct: -100 });
    }
  }
  deltas.sort((a, b) => Math.abs(b.deltaCents) - Math.abs(a.deltaCents));

  // recorrencias: merchants em >=3 dos ultimos 6 meses
  const months6 = Array.from({ length: 6 }, (_, i) => shiftMonth(month, -i).from.slice(0, 7));
  const from6 = `${months6[months6.length - 1]}-01`;
  const to6 = `${month}-31`;
  const { where, params } = scopeWhere({ from: from6, to: to6 }, { source, account, includeInternal: false }, ['amount_cents < 0'], scope);
  const rows = db
    .prepare(`SELECT merchant, substr(posted_at,1,7) AS m, ABS(SUM(amount_cents)) AS total_cents, MAX(posted_at) AS last_at FROM transactions WHERE ${where} GROUP BY merchant, substr(posted_at,1,7)`)
    .all(...params) as { merchant: string; m: string; total_cents: number; last_at: string }[];

  const byMerchant = new Map<string, { months: Set<string>; total: number; lastAt: string }>();
  for (const r of rows) {
    const entry = byMerchant.get(r.merchant) ?? { months: new Set(), total: 0, lastAt: '' };
    entry.months.add(r.m);
    entry.total += Number(r.total_cents);
    if (r.last_at > entry.lastAt) entry.lastAt = r.last_at;
    byMerchant.set(r.merchant, entry);
  }
  const recurrences = [...byMerchant.entries()]
    .filter(([, v]) => v.months.size >= 3)
    .map(([merchant, v]) => ({ merchant, months: v.months.size, avgCents: Math.round(v.total / v.months.size), lastAt: v.lastAt }))
    .sort((a, b) => b.months - a.months || b.avgCents - a.avgCents)
    .slice(0, 8);

  return {
    month,
    previousMonth,
    from: period.from,
    to: period.to,
    previousFrom: previous.from,
    previousTo: previous.to,
    current: { month, from: period.from, to: period.to, ...currentTotal, categories: currentCats },
    previous: { month: previousMonth, from: previous.from, to: previous.to, ...previousTotal, categories: previousCats },
    deltas,
    recurrences,
  };
}

export function summary(db: Db, { from, to }: Period, plannerName: string, source?: string, account?: string, includeInternal?: boolean, invoice?: string, includeManual?: boolean, scope: PrivacyScope = {}) {
  const { where, params } = scopeWhere({ from, to }, { source, account, includeInternal, invoice }, [], scope);
  const totals = db
    .prepare(
      `SELECT COALESCE(SUM(CASE WHEN amount_cents < 0 THEN amount_cents END), 0) AS out_cents,
              COALESCE(SUM(CASE WHEN amount_cents > 0 AND is_refund = 0 THEN amount_cents END), 0) AS in_cents,
              COUNT(*) AS n
       FROM transactions WHERE ${where}`,
    )
    .get(...params) as { out_cents: number; in_cents: number; n: number };
  const categories = db
    .prepare(
      `SELECT category AS label, ABS(SUM(amount_cents)) AS total_cents, COUNT(*) AS n
       FROM transactions WHERE ${where} AND amount_cents < 0
       GROUP BY category ORDER BY total_cents DESC`,
    )
    .all(...params) as { label: string; total_cents: number; n: number }[];

  const allCategories = (db
    .prepare(`SELECT DISTINCT category AS label FROM transactions WHERE ${where} ORDER BY category`)
    .all(...params) as { label: string }[]).map((row) => row.label);

  const manualBreakdown = includeManual ? manualTotalsAndCategories(db, from, to, scope) : { outCents: 0, inCents: 0, count: 0, categories: [], allCategories: [] };

  const session = sessionFilter(scope);
  const monthsWhere = [
    session.sql,
    source && 'source = ?',
    account && 'account = ?',
    invoice && 'invoice_month = ?',
  ].filter(Boolean).join(' AND ');
  const months = (db
    .prepare(`SELECT DISTINCT substr(posted_at, 1, 7) AS m FROM transactions WHERE ${monthsWhere} ORDER BY m DESC`)
    .all(...session.params, ...[source, account, invoice].filter(Boolean) as string[]) as { m: string }[]).map((row) => row.m);

  const importedOut = Math.abs(Number(totals.out_cents));
  const importedIn = Number(totals.in_cents);
  const importedCount = Number(totals.n);
  const manualOut = manualBreakdown.outCents;
  const manualIn = manualBreakdown.inCents;
  const manualCount = manualBreakdown.count;

  const mergedCategories = includeManual
    ? mergeCategories(categories.map((r) => ({ label: r.label, totalCents: Number(r.total_cents), count: Number(r.n) })), manualBreakdown.categories)
    : categories.map((r) => ({ label: r.label, totalCents: Number(r.total_cents), count: Number(r.n) }));

  return {
    month: to.slice(0, 7),
    from,
    to,
    outCents: includeManual ? importedOut + manualOut : importedOut,
    inCents: includeManual ? importedIn + manualIn : importedIn,
    count: includeManual ? importedCount + manualCount : importedCount,
    categories: mergedCategories,
    allCategories: includeManual
      ? [...new Set([...allCategories, ...manualBreakdown.allCategories])].sort()
      : allCategories,
    months,
    totalTransactions: source ? (source === 'imported' ? countBySource(db, scope).imported : countBySource(db, scope).sample) : countTransactions(db, scope),
    planner: plannerName,
    source: source ?? 'all',
    sources: countBySource(db, scope),
    accounts: distinctAccounts(db, scope),
    invoiceMonths: invoices(db, source, account, scope).map((row) => row.month),
    origins: {
      imported: { outCents: importedOut, inCents: importedIn, count: importedCount },
      manual: { outCents: manualOut, inCents: manualIn, count: manualCount },
    },
    includeManual: Boolean(includeManual),
  };
}

export function transactions(db: Db, { from, to }: Period, limit: number, source?: string, account?: string, includeInternal?: boolean, invoice?: string, scope: PrivacyScope = {}) {
  const { where, params } = scopeWhere({ from, to }, { source, account, includeInternal, invoice }, [], scope);
  params.push(limit);
  const rows = db
    .prepare(
      `SELECT id, posted_at, description, merchant, category, amount_cents, account, is_internal_transfer, is_refund
       FROM transactions WHERE ${where}
       ORDER BY posted_at DESC, ABS(amount_cents) DESC LIMIT ?`,
    )
    .all(...(params as any)) as {
      id: string;
      posted_at: string;
      description: string;
      merchant: string;
      category: string;
      amount_cents: number;
      is_internal_transfer: number;
      is_refund: number;
    }[];

  return rows.map((row) => ({
    id: String(row.id),
    postedAt: String(row.posted_at),
    description: String(row.description),
    merchant: String(row.merchant),
    category: String(row.category),
    amountCents: Number(row.amount_cents),
    isInternalTransfer: Number(row.is_internal_transfer) === 1,
    isRefund: Number(row.is_refund) === 1,
  }));
}

/**
 * Meses de fatura presentes no banco. A fatura nao se confunde com o mes da
 * compra: uma parcela comprada em agosto aparece na fatura de outubro.
 */
export function invoices(db: Db, source?: string, account?: string, scope: PrivacyScope = {}) {
  const session = sessionFilter(scope);
  const clauses: string[] = ['invoice_month IS NOT NULL', session.sql];
  const params: string[] = [...session.params];
  if (source && source !== 'all') { clauses.push('source = ?'); params.push(source); }
  if (account) { clauses.push('account = ?'); params.push(account); }
  const rows = db
    .prepare(
      `SELECT invoice_month AS month, COUNT(*) AS n,
              ABS(SUM(amount_cents)) AS total_cents,
              SUM(CASE WHEN installment_no IS NOT NULL THEN 1 ELSE 0 END) AS installments
       FROM transactions WHERE ${clauses.join(' AND ')}
       GROUP BY invoice_month ORDER BY invoice_month DESC`,
    )
    .all(...params) as { month: string; n: number; total_cents: number; installments: number }[];
  return rows.map((row) => ({
    month: String(row.month),
    count: Number(row.n),
    totalCents: Number(row.total_cents),
    installments: Number(row.installments),
  }));
}

export interface InvoiceDetailTransaction {
  id: string;
  postedAt: string;
  description: string;
  merchant: string;
  category: string;
  amountCents: number;
  installmentNo: number | null;
  installmentTotal: number | null;
}

export interface InvoiceDetail {
  month: string;
  count: number;
  totalCents: number;
  installments: number;
  categories: { label: string; totalCents: number; count: number }[];
  transactions: InvoiceDetailTransaction[];
  previous: { month: string; totalCents: number } | null;
  /** variacao percentual contra a fatura anterior; null quando nao ha base */
  deltaPct: number | null;
}

/**
 * Visao de uma fatura: o que caiu nela, por categoria, e como compara com a anterior.
 * A fatura nao coincide com o mes da compra, entao as consultas usam invoice_month.
 */
export function invoiceDetail(
  db: Db,
  month: string,
  source?: string,
  account?: string,
  scope: PrivacyScope = {},
): InvoiceDetail | null {
  const session = sessionFilter(scope);
  const baseClauses = ['invoice_month = ?', session.sql];
  const baseParams: (string | number)[] = [month, ...session.params];
  if (source && source !== 'all') { baseClauses.push('source = ?'); baseParams.push(source); }
  if (account) { baseClauses.push('account = ?'); baseParams.push(account); }
  const where = baseClauses.join(' AND ');

  const totals = db
    .prepare(
      `SELECT COUNT(*) AS n,
              COALESCE(ABS(SUM(CASE WHEN amount_cents < 0 THEN amount_cents END)), 0) AS total_cents,
              COALESCE(SUM(CASE WHEN installment_no IS NOT NULL THEN 1 ELSE 0 END), 0) AS installments
       FROM transactions WHERE ${where}`,
    )
    .get(...baseParams) as { n: number; total_cents: number; installments: number };
  if (Number(totals.n) === 0) return null;

  const categories = db
    .prepare(
      `SELECT category AS label, ABS(SUM(amount_cents)) AS total_cents, COUNT(*) AS n
       FROM transactions WHERE ${where} AND amount_cents < 0
       GROUP BY category ORDER BY total_cents DESC`,
    )
    .all(...baseParams) as { label: string; total_cents: number; n: number }[];

  const rows = db
    .prepare(
      `SELECT id, posted_at, description, merchant, category, amount_cents, installment_no, installment_total
       FROM transactions WHERE ${where}
       ORDER BY posted_at ASC, description ASC LIMIT 500`,
    )
    .all(...baseParams) as {
      id: string; posted_at: string; description: string; merchant: string; category: string;
      amount_cents: number; installment_no: number | null; installment_total: number | null;
    }[];

  // fatura anterior com movimento, nas mesmas condicoes (fonte/conta/sessao)
  const prevClauses = ['invoice_month IS NOT NULL', 'invoice_month < ?', session.sql];
  const prevParams: (string | number)[] = [month, ...session.params];
  if (source && source !== 'all') { prevClauses.push('source = ?'); prevParams.push(source); }
  if (account) { prevClauses.push('account = ?'); prevParams.push(account); }
  const prevMonth = db
    .prepare(`SELECT MAX(invoice_month) AS m FROM transactions WHERE ${prevClauses.join(' AND ')}`)
    .get(...prevParams) as { m: string | null };
  let previous: InvoiceDetail['previous'] = null;
  if (prevMonth.m) {
    const prevTotals = db
      .prepare(
        `SELECT COALESCE(ABS(SUM(CASE WHEN amount_cents < 0 THEN amount_cents END)), 0) AS total_cents
         FROM transactions WHERE ${prevClauses.join(' AND ')} AND invoice_month = ?`,
      )
      .get(...prevParams, prevMonth.m) as { total_cents: number };
    previous = { month: prevMonth.m, totalCents: Number(prevTotals.total_cents) };
  }

  const totalCents = Number(totals.total_cents);
  const deltaPct = previous && previous.totalCents > 0
    ? Math.round(((totalCents - previous.totalCents) / previous.totalCents) * 1000) / 10
    : null;

  return {
    month,
    count: Number(totals.n),
    totalCents,
    installments: Number(totals.installments),
    categories: categories.map((row) => ({ label: row.label, totalCents: Number(row.total_cents), count: Number(row.n) })),
    transactions: rows.map((row) => ({
      id: row.id,
      postedAt: row.posted_at,
      description: row.description,
      merchant: row.merchant,
      category: row.category,
      amountCents: Number(row.amount_cents),
      installmentNo: row.installment_no,
      installmentTotal: row.installment_total,
    })),
    previous,
    deltaPct,
  };
}

/** Gasto atipico: lancamento muito acima da mediana historica da categoria. */
export interface AnomalyItem {
  id: string;
  postedAt: string;
  merchant: string;
  description: string;
  category: string;
  account: string;
  amountCents: number;
  medianCents: number;
  ratio: number;
}

export interface AnomalyOptions {
  source?: string;
  account?: string;
  /** Aceito por simetria; saidas internas nunca entram na analise. */
  includeInternal?: boolean;
  limit?: number;
}

export interface AnomalyResult {
  items: AnomalyItem[];
  evaluatedCategories: number;
  period: Period;
}

/** Janela de baseline: os 6 meses anteriores a period.from. */
export const ANOMALY_HISTORY_MONTHS = 6;
/** Minimo de lancamentos historicos na categoria para avaliar. */
export const ANOMALY_MIN_HISTORY = 5;
/** Gasto sinalizado quando passa deste multiplo da mediana... */
export const ANOMALY_RATIO = 2.5;
/** ...e deste valor minimo em centavos (R$ 200). */
export const ANOMALY_MIN_CENTS = 20000;
export const ANOMALY_LIMIT = 50;

/** Mediana pura: media dos dois centrais em listas pares; lista vazia devolve 0. */
export function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid]!;
  return (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** round(valor, 1): uma casa decimal. */
function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/** Regra pura de anomalia, testavel sem banco. */
export function isAnomaly(amountCents: number, medianCents: number): boolean {
  const amount = Math.abs(amountCents);
  return amount > ANOMALY_RATIO * medianCents && amount >= ANOMALY_MIN_CENTS;
}

/**
 * Gastos fora do padrao por categoria: saidas reais do periodo acima de
 * ANOMALY_RATIO vezes a mediana historica da categoria, com piso absoluto.
 */
export function anomalies(db: Db, period: Period, options: AnomalyOptions = {}, scope: PrivacyScope = {}): AnomalyResult {
  const source = options.source && options.source !== 'all' ? options.source : undefined;
  const account = options.account || undefined;
  const limit = Math.max(1, Math.floor(options.limit ?? ANOMALY_LIMIT));
  const resultPeriod = { from: period.from, to: period.to };

  // saidas reais do periodo: sem transferencias internas, sem estornos
  const periodQuery = scopeWhere(
    period,
    { source, account, includeInternal: false },
    ['amount_cents < 0', 'is_refund = 0'],
    scope,
  );
  const periodRows = db
    .prepare(
      `SELECT id, posted_at, description, merchant, category, amount_cents, account
       FROM transactions WHERE ${periodQuery.where}
       ORDER BY posted_at, id`,
    )
    .all(...periodQuery.params) as {
      id: string;
      posted_at: string;
      description: string;
      merchant: string;
      category: string;
      amount_cents: number;
      account: string;
    }[];

  if (periodRows.length === 0) return { items: [], evaluatedCategories: 0, period: resultPeriod };

  // baseline: mediana de ABS(amount_cents) nos 6 meses anteriores a period.from
  const session = sessionFilter(scope);
  const historyClauses = [
    `posted_at >= date(?, '-${ANOMALY_HISTORY_MONTHS} months')`,
    'posted_at < ?',
    'amount_cents < 0',
    'is_internal_transfer = 0',
    'is_refund = 0',
    session.sql,
  ];
  const historyParams: (string | number)[] = [period.from, period.from, ...session.params];
  if (source) { historyClauses.push('source = ?'); historyParams.push(source); }
  if (account) { historyClauses.push('account = ?'); historyParams.push(account); }
  const historyRows = db
    .prepare(`SELECT category, ABS(amount_cents) AS value FROM transactions WHERE ${historyClauses.join(' AND ')}`)
    .all(...historyParams) as { category: string; value: number }[];

  const historyByCategory = new Map<string, number[]>();
  for (const row of historyRows) {
    const category = String(row.category);
    const list = historyByCategory.get(category) ?? [];
    list.push(Number(row.value));
    historyByCategory.set(category, list);
  }

  const periodByCategory = new Map<string, typeof periodRows>();
  for (const row of periodRows) {
    const category = String(row.category);
    const list = periodByCategory.get(category) ?? [];
    list.push(row);
    periodByCategory.set(category, list);
  }

  const items: AnomalyItem[] = [];
  let evaluatedCategories = 0;
  for (const [category, rows] of periodByCategory) {
    const values = historyByCategory.get(category) ?? [];
    if (values.length < ANOMALY_MIN_HISTORY) continue;
    evaluatedCategories += 1;
    const medianCents = median(values);
    if (medianCents <= 0) continue;
    for (const row of rows) {
      const amountCents = Math.abs(Number(row.amount_cents));
      if (!isAnomaly(amountCents, medianCents)) continue;
      items.push({
        id: String(row.id),
        postedAt: String(row.posted_at),
        merchant: String(row.merchant),
        description: String(row.description),
        category,
        account: String(row.account),
        amountCents,
        medianCents,
        ratio: round1(amountCents / medianCents),
      });
    }
  }

  items.sort((a, b) => b.ratio - a.ratio);
  return { items: items.slice(0, limit), evaluatedCategories, period: resultPeriod };
}

export interface StatementRow {
  posted_at: string;
  account: string;
  description: string;
  merchant: string;
  category: string;
  amount_cents: number;
}

/** Progresso esperado do período: 100% se já terminou, 0% se ainda não começou. */
function expectedPctForPeriod({ from, to }: Period): number {
  const today = new Date().toISOString().slice(0, 10);
  if (today < from) return 0;
  if (today > to) return 100;
  return Math.round((daysBetween(from, today) / daysBetween(from, to)) * 100);
}

/**
 * Orçamento é mensal, mas o painel acompanha o período escolhido: o limite de
 * cada mês entra rateado pelos dias daquele mês que caem no recorte.
 */
export function budgetsForPeriod(db: Db, period: Period, source?: string, account?: string, includeInternal?: boolean, includeManual?: boolean, scope: PrivacyScope = {}) {
  const startMonth = period.from.slice(0, 7);
  const endMonth = period.to.slice(0, 7);
  const limits = new Map<string, number>();
  for (const month of monthsInRange(period.from, period.to)) {
    const bounds = monthFromIso(month);
    const coveredFrom = month === startMonth ? period.from : bounds.from;
    const coveredTo = month === endMonth ? period.to : bounds.to;
    const covered = daysBetween(coveredFrom, coveredTo);
    const total = daysBetween(bounds.from, bounds.to);
    for (const budget of listBudgets(db, month, scope)) {
      const prorated = Math.round((budget.limitCents * covered) / total);
      limits.set(budget.category, (limits.get(budget.category) ?? 0) + prorated);
    }
  }

  const spentCats = categoriesForPeriod(db, period, source, account, includeInternal, scope);
  if (includeManual) {
    const manual = manualTotalsAndCategories(db, period.from, period.to, scope);
    for (const c of manual.categories) {
      const cur = spentCats.find((x) => x.label === c.label);
      if (cur) cur.totalCents += c.totalCents;
      else spentCats.push({ label: c.label, totalCents: c.totalCents, count: c.count });
    }
  }
  const spentMap = new Map(spentCats.map((c) => [c.label, c.totalCents]));
  const expectedPct = expectedPctForPeriod(period);

  return [...limits.entries()].map(([category, limitCents]) => {
    const spentCents = spentMap.get(category) ?? 0;
    const pct = limitCents > 0 ? Math.round((spentCents / limitCents) * 100) : 0;
    let status: 'ok' | 'warn' | 'over' = 'ok';
    if (pct >= 100) status = 'over';
    else if (pct > expectedPct + 10) status = 'warn';
    return { category, limitCents, spentCents, pct, expectedPct, status };
  });
}

// ---- Simulacao "e se": cortar uma fatia de uma categoria, sem conta feita pelo modelo ----

export interface WhatIfInput {
  category: string;
  /** percentual do gasto da categoria a cortar, 0 < cutPct <= 100 */
  cutPct: number;
}

export interface WhatIfOptions {
  source?: string;
  account?: string;
  includeInternal?: boolean;
  includeManual?: boolean;
}

export interface WhatIfResult {
  period: Period;
  category: string;
  cutPct: number;
  categorySpendCents: number;
  currentOutCents: number;
  savingCents: number;
  projectedOutCents: number;
  categorySharePct: number;
}

/** Saida projetada apos economizar savingCents: nunca negativa; o corte nao passa do gasto. */
export function projectedOut(currentOutCents: number, savingCents: number): number {
  return Math.max(0, currentOutCents - savingCents);
}

/** Simulacao "e se": efeito de cortar `cutPct`% do gasto de uma categoria no periodo. */
export function whatIf(db: Db, period: Period, input: WhatIfInput, options: WhatIfOptions = {}, scope: PrivacyScope = {}): WhatIfResult {
  const totals = summary(
    db,
    period,
    '',
    options.source,
    options.account,
    options.includeInternal,
    undefined,
    options.includeManual,
    scope,
  );
  const categorySpendCents = totals.categories.find((c) => c.label === input.category)?.totalCents ?? 0;
  const currentOutCents = totals.outCents;
  const savingCents = Math.round(categorySpendCents * input.cutPct / 100);
  return {
    period: { from: period.from, to: period.to },
    category: input.category,
    cutPct: input.cutPct,
    categorySpendCents,
    currentOutCents,
    savingCents,
    projectedOutCents: projectedOut(currentOutCents, savingCents),
    categorySharePct: currentOutCents > 0 ? round1((categorySpendCents / currentOutCents) * 100) : 0,
  };
}

export interface DigestWeek {
  from: string;
  to: string;
  outCents: number;
  inCents: number;
}

export interface DigestTopCategory {
  category: string;
  amountCents: number;
  sharePct: number;
}

export interface DigestBiggestExpense {
  date: string;
  merchant: string;
  category: string;
  amountCents: number;
}

export interface DigestResult {
  period: Period;
  previous: { from: string; to: string; outCents: number };
  outCents: number;
  inCents: number;
  netCents: number;
  count: number;
  deltaOutPct: number | null;
  weeks: DigestWeek[];
  topCategories: DigestTopCategory[];
  biggestExpense: DigestBiggestExpense | null;
}

const DIGEST_TOP_CATEGORIES = 3;
const DIGEST_WEEK_DAYS = 7;

/**
 * Resumo do periodo: totais, comparacao com o periodo anterior de mesmo
 * tamanho, quebra por semanas, maiores categorias e o maior gasto. Tudo
 * deterministico; os numeros vem do SQLite, nenhum modelo soma nada.
 */
export function digest(db: Db, period: Period, options: WhatIfOptions = {}, scope: PrivacyScope = {}): DigestResult {
  const source = options.source && options.source !== 'all' ? options.source : undefined;
  const account = options.account || undefined;
  const includeInternal = options.includeInternal;
  const includeManual = options.includeManual;
  const runSummary = (p: Period) =>
    summary(db, p, '', source, account, includeInternal, undefined, includeManual, scope);

  const current = runSummary(period);

  const previousPeriodRange = previousPeriod(period);
  const previous = runSummary(previousPeriodRange);
  const deltaOutPct = previous.outCents > 0
    ? round1(((current.outCents - previous.outCents) / previous.outCents) * 100)
    : null;

  // quebra em semanas de 7 dias dentro do periodo (a ultima pode ser parcial)
  const weeks: DigestWeek[] = [];
  let weekStart = period.from;
  while (weekStart <= period.to) {
    let weekEnd = addDays(weekStart, DIGEST_WEEK_DAYS - 1);
    if (weekEnd > period.to) weekEnd = period.to;
    const week = runSummary({ from: weekStart, to: weekEnd });
    weeks.push({ from: weekStart, to: weekEnd, outCents: week.outCents, inCents: week.inCents });
    weekStart = addDays(weekEnd, 1);
  }

  const topCategories = current.categories.slice(0, DIGEST_TOP_CATEGORIES).map((c) => ({
    category: c.label,
    amountCents: c.totalCents,
    sharePct: current.outCents > 0 ? round1((c.totalCents / current.outCents) * 100) : 0,
  }));

  const biggestQuery = scopeWhere(
    period,
    { source, account, includeInternal: false },
    ['amount_cents < 0', 'is_refund = 0'],
    scope,
  );
  const biggestRow = db
    .prepare(
      `SELECT posted_at, description, merchant, category, amount_cents
       FROM transactions WHERE ${biggestQuery.where}
       ORDER BY ABS(amount_cents) DESC, posted_at DESC LIMIT 1`,
    )
    .get(...biggestQuery.params) as {
      posted_at: string;
      description: string;
      merchant: string;
      category: string;
      amount_cents: number;
    } | undefined;
  const biggestExpense: DigestBiggestExpense | null = biggestRow
    ? {
        date: biggestRow.posted_at,
        merchant: biggestRow.merchant || biggestRow.description || '',
        category: biggestRow.category,
        amountCents: Math.abs(Number(biggestRow.amount_cents)),
      }
    : null;

  return {
    period: { from: period.from, to: period.to },
    previous: { from: previousPeriodRange.from, to: previousPeriodRange.to, outCents: previous.outCents },
    outCents: current.outCents,
    inCents: current.inCents,
    netCents: current.inCents - current.outCents,
    count: current.count,
    deltaOutPct,
    weeks,
    topCategories,
    biggestExpense,
  };
}
