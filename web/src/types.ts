export type Source = 'all' | 'sample' | 'imported' | 'manual';

/** Pergunta frequente guardada pelo usuario para reuso num clique. */
export interface SavedQuestion {
  id: string;
  question: string;
  createdAt: string;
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

export interface DigestResponse {
  period: { from: string; to: string };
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

export type Intent = 'sum' | 'count' | 'average' | 'breakdown' | 'list';
export type Direction = 'in' | 'out' | 'any';
export type GroupBy = 'category' | 'merchant' | 'month' | 'day';

export interface Filters {
  from?: string;
  to?: string;
  categories?: string[];
  merchants?: string[];
  text?: string;
  direction?: Direction;
  minCents?: number;
  maxCents?: number;
  source?: 'sample' | 'imported';
  account?: string;
  invoice?: string;
  includeInternal?: boolean;
}

export interface QuerySpec {
  intent: Intent;
  filters: Filters;
  groupBy?: GroupBy;
  orderBy?: 'amount' | 'label';
  limit?: number;
}

export interface BreakdownRow {
  label: string;
  totalCents: number;
  count: number;
  accumCents: number;
}

export interface ListRow {
  postedAt: string;
  description: string;
  merchant: string;
  category: string;
  amountCents: number;
}

export type QueryOutcome =
  | { kind: 'sum'; totalCents: number; count: number }
  | { kind: 'count'; count: number }
  | { kind: 'average'; averageCents: number; count: number }
  | { kind: 'breakdown'; rows: BreakdownRow[]; totalCents: number }
  | { kind: 'list'; rows: ListRow[] };

export interface AskResponse {
  question: string;
  spec: QuerySpec;
  sql: string;
  params: (string | number)[];
  outcome: QueryOutcome;
  answer: string;
  ms: number;
  planner: string;
  /** true quando a pergunta continuou a anterior ("e em setembro?"). */
  followUp?: boolean;
  /** contraparte reconhecida no extrato quando o planner nao filtrou por ela. */
  guard?: string;
}

export interface Range {
  from: string;
  to: string;
}

export interface BudgetItem {
  category: string;
  limitCents: number;
  spentCents: number;
  pct: number;
  expectedPct: number;
  status: 'ok' | 'warn' | 'over';
}

/** Simulacao "e se": cortar cutPct% do gasto de uma categoria no periodo. */
export interface WhatIfInput {
  /** mes no formato aaaa-mm */
  month?: string;
  from?: string;
  to?: string;
  category: string;
  cutPct: number;
  source?: string;
  account?: string;
  includeInternal?: boolean;
  includeManual?: boolean;
}

export interface WhatIfResponse {
  period: { from: string; to: string };
  category: string;
  cutPct: number;
  categorySpendCents: number;
  currentOutCents: number;
  savingCents: number;
  projectedOutCents: number;
  categorySharePct: number;
}

export interface UpcomingItem {
  date: string;
  description: string;
  category: string;
  amountCents: number;
  direction: 'in' | 'out';
}

export interface UpcomingResponse {
  from: string;
  to: string;
  items: UpcomingItem[];
}

export interface MonthCompare {
  month: string;
  previousMonth: string;
  from: string;
  to: string;
  previousFrom: string;
  previousTo: string;
  current: { month: string; from: string; to: string; outCents: number; inCents: number; count: number; categories: { label: string; totalCents: number; count: number }[] };
  previous: { month: string; from: string; to: string; outCents: number; inCents: number; count: number; categories: { label: string; totalCents: number; count: number }[] };
  deltas: { label: string; currentCents: number; previousCents: number; deltaCents: number; deltaPct: number }[];
  recurrences: { merchant: string; months: number; avgCents: number; lastAt: string }[];
}
export interface ManualEntry {
  id: string;
  amountCents: number;
  direction: 'in' | 'out';
  postedAt: string;
  category: string;
  description: string;
  tags: string[];
  account: string;
  recurringTemplateId: string | null;
}

export interface RecurringTemplate {
  id: string;
  amountCents: number;
  direction: 'in' | 'out';
  category: string;
  description: string;
  frequency: 'weekly' | 'monthly';
  dayOfMonth: number | null;
  weekday: number | null;
  startDate: string;
  endDate: string | null;
  active: boolean;
}

export interface CategoryRule {
  id: string;
  keyword: string;
  category: string;
}

export interface SavingsGoal {
  id: string;
  name: string;
  targetCents: number;
  savedCents: number;
  deadline: string | null;
}

export interface ManualSummary {
  outCents: number;
  inCents: number;
  count: number;
  categories: { label: string; totalCents: number; count: number }[];
  months: string[];
  allCategories: string[];
}

export interface MonthSummary {
  month: string;
  from: string;
  to: string;
  outCents: number;
  inCents: number;
  count: number;
  categories: { label: string; totalCents: number; count: number }[];
  allCategories?: string[];
  months: string[];
  totalTransactions: number;
  planner: string;
  source?: string;
  sources?: { sample: number; imported: number };
  accounts?: string[];
  invoiceMonths?: string[];
  origins?: { imported: { outCents: number; inCents: number; count: number }; manual: { outCents: number; inCents: number; count: number } };
  includeManual?: boolean;
}

/** Gasto fora do padrao: valor muito acima da mediana historica da categoria. */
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

export interface AnomalyResponse {
  month: string;
  from: string;
  to: string;
  items: AnomalyItem[];
  evaluatedCategories: number;
}

export interface Transaction {
  id?: string;
  postedAt: string;
  description: string;
  merchant: string;
  category: string;
  amountCents: number;
  isInternalTransfer?: boolean;
  isRefund?: boolean;
}

/** Conexao de Open Finance como a API devolve: o id do agregador nunca sai do servidor. */
export interface OpenFinanceItem {
  id: string;
  provider: string;
  label: string | null;
  status: 'pending' | 'ready' | 'error' | 'revoked';
  createdAt: string;
  lastSyncAt: string | null;
  revokedAt: string | null;
}

export interface OpenFinanceAccountReceipt {
  account: string;
  read: number;
  inserted: number;
  duplicates: number;
  skipped: number;
}

export interface OpenFinanceSyncResult {
  item: OpenFinanceItem;
  accounts: OpenFinanceAccountReceipt[];
  inserted: number;
  duplicates: number;
  skipped: number;
  sources: { sample: number; imported: number };
  transfers: number;
}

export interface ImportResult {
  read: number;
  inserted: number;
  duplicates: number;
  format: 'csv' | 'ofx' | 'pdf' | 'openfinance';
  account?: string;
  via?: 'texto' | 'ocr';
  ocrCorrections?: number;
  ocrSkipped?: number;
  month: string;
  summary: MonthSummary;
  transfers?: number;
  accounts?: string[];
  reportedBalanceCents?: number | null;
  computedSumCents?: number;
  balanceOk?: boolean | null;
  balanceMessage?: string;
  crossAccountDuplicates?: number;
  invoiceMonth?: string | null;
  installments?: number;
}

export interface InvoiceItem {
  month: string;
  count: number;
  totalCents: number;
  installments: number;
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
  deltaPct: number | null;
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
  detected: boolean;
  reason: 'descricao' | 'data';
}
