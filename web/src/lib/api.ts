import type {
  AnomalyResponse,
  AskResponse,
  BudgetItem,
  ImportResult,
  ManualEntry,
  ManualSummary,
  MonthSummary,
  MonthCompare,
  OpenFinanceItem,
  OpenFinanceSyncResult,
  Range,
  RecurringTemplate,
  CategoryRule,
  SavingsGoal,
  InvoiceItem,
  InvoiceDetail,
  TransferCandidate,
  SavedQuestion,
  DigestResponse,
  Transaction,
  UpcomingResponse,
  WhatIfInput,
  WhatIfResponse,
} from '../types.ts';

/** Um mês ("2026-10") ou um período livre. */
export type Period = string | Range;

/** Mês vira ?month=; período vira ?from=&to=. */
function setPeriod(params: URLSearchParams, period?: Period): void {
  if (!period) return;
  if (typeof period === 'string') {
    params.set('month', period);
    return;
  }
  params.set('from', period.from);
  params.set('to', period.to);
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  // Timeout de 20s quando o caller não passar signal
  let signal = init?.signal;
  let controller: AbortController | null = null;
  let timeoutId: ReturnType<typeof setTimeout> | null = null;

  if (!signal) {
    if (typeof AbortSignal.timeout === 'function') {
      signal = AbortSignal.timeout(20_000);
    } else {
      controller = new AbortController();
      signal = controller.signal;
      timeoutId = setTimeout(() => controller?.abort(), 20_000);
    }
  }

  try {
    const response = await fetch(path, { ...init, signal });

    if (response.status === 204) {
      return undefined as T;
    }

    const text = await response.text();

    let body: unknown = null;
    if (text) {
      try {
        body = JSON.parse(text) as unknown;
      } catch {
        if (response.ok) {
          throw new Error('resposta invalida do servidor');
        }
        body = null;
      }
    } else if (response.ok) {
      throw new Error('resposta invalida do servidor');
    }

    if (!response.ok) {
      const message =
        body && typeof body === 'object' && 'error' in body && typeof body.error === 'string'
          ? body.error
          : (() => {
              if (response.status === 401) return 'senha incorreta';
              if (response.status === 413) return 'arquivo grande demais';
              if (response.status === 429) return 'muitas requisicoes: espere um minuto';
              if (response.status >= 500) return 'o servidor falhou; tente de novo';
              return `o servidor respondeu ${response.status}`;
            })();
      throw new Error(message);
    }

    return body as T;
  } catch (error) {
    // AbortSignal.timeout rejeita com TimeoutError; abort manual vem como AbortError
    if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
      throw new Error('o servidor demorou demais para responder');
    }
    if (error instanceof TypeError) {
      throw new Error('sem conexao com o servidor');
    }
    throw error;
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
}

/** `ephemeral` sinaliza uma demo com banco temporário, sem persistência garantida. */
export function getHealth(): Promise<{
  ok: boolean;
  ephemeral?: boolean;
  limits?: { maxUploadBytes: number | null };
  /** true na demo publica: o extrato nao pode ser importado nem editado */
  readOnly?: boolean;
  publicDemo?: boolean;
}> {
  return request('/api/health');
}

export interface Consent {
  privacy: boolean;
  over18: boolean;
  shareNotice: boolean;
  llm: boolean;
  createdAt: string;
  revokedAt: string | null;
}

export interface ConsentStatus {
  required: boolean;
  privacyUrl: string;
  retentionDays: number;
  consent: Consent | null;
}

export interface MyData {
  consent: Consent | null;
  manualEntries: unknown[];
  recurringTemplates: unknown[];
  budgets: unknown[];
}

export function getConsent(): Promise<ConsentStatus> {
  return request('/api/consent');
}

export function acceptConsent(llm: boolean): Promise<{ ok: boolean; consent: Consent }> {
  return request('/api/consent', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ privacy: true, over18: true, shareNotice: true, llm }),
  });
}

export function revokeConsent(): Promise<{ ok: boolean; revoked: boolean }> {
  return request('/api/consent', { method: 'DELETE' });
}

export function getMyData(): Promise<MyData> {
  return request('/api/me');
}

export function deleteMyData(): Promise<{ ok: boolean; removed: Record<string, number> }> {
  return request('/api/me', { method: 'DELETE' });
}

export function getBudgets(period?: Period, source?: string, account?: string, includeInternal?: boolean, includeManual?: boolean): Promise<{ month: string; from: string; to: string; items: BudgetItem[] }> {
  const params = new URLSearchParams();
  setPeriod(params, period);
  if (source && source !== 'all') params.set('source', source);
  if (account) params.set('account', account);
  if (includeInternal) params.set('includeInternal', '1');
  if (includeManual) params.set('includeManual', '1');
  const query = params.toString() ? `?${params.toString()}` : '';
  return request(`/api/budgets${query}`);
}
export function setBudget(category: string, month: string, limitCents: number): Promise<{ ok: boolean }> {
  return request('/api/budgets', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ category, month, limitCents }),
  });
}
export function deleteBudget(category: string, month: string): Promise<{ ok: boolean }> {
  const params = new URLSearchParams({ category, month });
  return request(`/api/budgets?${params.toString()}`, { method: 'DELETE' });
}

/** Simulacao "e se": impacto de cortar um percentual de uma categoria, sem gravar nada. */
export function getWhatIf(payload: WhatIfInput): Promise<WhatIfResponse> {
  return request<WhatIfResponse>('/api/what-if', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export function getUpcoming(month?: string, days?: number): Promise<UpcomingResponse> {
  const params = new URLSearchParams();
  if (month) params.set('month', month);
  if (days != null) params.set('days', String(days));
  const query = params.toString() ? `?${params.toString()}` : '';
  return request<UpcomingResponse>(`/api/upcoming${query}`);
}

export function getCompare(period?: Period, source?: string, account?: string, includeInternal?: boolean, includeManual?: boolean): Promise<MonthCompare> {
  const params = new URLSearchParams();
  setPeriod(params, period);
  if (source && source !== 'all') params.set('source', source);
  if (account) params.set('account', account);
  if (includeInternal) params.set('includeInternal', '1');
  if (includeManual) params.set('includeManual', '1');
  const query = params.toString() ? `?${params.toString()}` : '';
  return request<MonthCompare>(`/api/compare${query}`);
}
export function getSummary(period?: Period, source?: string, account?: string, includeInternal?: boolean, includeManual?: boolean): Promise<MonthSummary> {
  const params = new URLSearchParams();
  setPeriod(params, period);
  if (source && source !== 'all') params.set('source', source);
  if (account) params.set('account', account);
  if (includeInternal) params.set('includeInternal', '1');
  if (includeManual) params.set('includeManual', '1');
  const query = params.toString() ? `?${params.toString()}` : '';
  return request<MonthSummary>(`/api/summary${query}`);
}

// ---- Perguntas salvas ----

export function getSavedQuestions(): Promise<{ items: SavedQuestion[] }> {
  return request<{ items: SavedQuestion[] }>('/api/saved-questions');
}

/** Guarda a pergunta; se ja existia identica, devolve a salva. Nao dispara /api/ask. */
export function saveQuestion(question: string): Promise<SavedQuestion> {
  return request<SavedQuestion>('/api/saved-questions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ question }),
  });
}

export function deleteSavedQuestion(id: string): Promise<void> {
  return request<void>(`/api/saved-questions/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export function ask(
  question: string,
  source?: string,
  account?: string,
  includeInternal?: boolean,
  context?: unknown,
  range?: Range,
): Promise<AskResponse> {
  return request<AskResponse>('/api/ask', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      question,
      source: source && source !== 'all' ? source : undefined,
      account,
      includeInternal,
      context,
      from: range?.from,
      to: range?.to,
    }),
  });
}

/** Baixa um PDF gerado no servidor. */
async function downloadPdf(path: string, init: RequestInit, filename: string): Promise<void> {
  const response = await fetch(path, init);
  if (!response.ok) {
    const text = await response.text();
    let message = `o servidor respondeu ${response.status}`;
    try {
      const body = JSON.parse(text) as { error?: string };
      if (body.error) message = body.error;
    } catch {
      // corpo nao era JSON
    }
    throw new Error(message);
  }
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

/**
 * Emite o PDF da prova a partir da spec exibida na tela: o servidor nao
 * replaneja, entao o documento prova exatamente o numero que o usuario viu.
 */
export function exportProof(question: string, spec: unknown): Promise<void> {
  return downloadPdf(
    '/api/export/proof',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question, spec }),
    },
    'folha-de-prova.pdf',
  );
}

export function recategorize(id: string, category: string, applyAll: boolean): Promise<{ ok: boolean; id: string; category: string; applyAll: boolean; changes: number }> {
  return request(`/api/transactions/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ category, applyAll }),
  });
}
export function bulkRecategorize(ids: string[], category: string): Promise<{ ok: boolean; category: string; requested: number; changes: number }> {
  return request('/api/transactions/bulk-category', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ids, category }),
  });
}
export function getAnomalies(period: Period, source?: string, account?: string, includeInternal?: boolean): Promise<AnomalyResponse> {
  const params = new URLSearchParams();
  setPeriod(params, period);
  if (source && source !== 'all') params.set('source', source);
  if (account) params.set('account', account);
  if (includeInternal) params.set('includeInternal', '1');
  const query = params.toString() ? `?${params.toString()}` : '';
  return request<AnomalyResponse>(`/api/anomalies${query}`);
}

/** Resumo do periodo: totais, comparacao com periodo anterior, semanas, top categorias e maior gasto. */
export function getDigest(period: Period, source?: string, account?: string, includeInternal?: boolean, includeManual?: boolean): Promise<DigestResponse> {
  const params = new URLSearchParams();
  setPeriod(params, period);
  if (source && source !== 'all') params.set('source', source);
  if (account) params.set('account', account);
  if (includeInternal) params.set('includeInternal', '1');
  if (includeManual) params.set('includeManual', '1');
  const query = params.toString() ? `?${params.toString()}` : '';
  return request<DigestResponse>(`/api/digest${query}`);
}

export function getTransactions(period: Period, limit: number, source?: string, account?: string, includeInternal?: boolean): Promise<{ month: string; items: Transaction[] }> {
  const params = new URLSearchParams({ limit: String(limit) });
  setPeriod(params, period);
  if (source && source !== 'all') params.set('source', source);
  if (account) params.set('account', account);
  if (includeInternal) params.set('includeInternal', '1');
  return request(`/api/transactions?${params.toString()}`);
}

export function importFile(
  filename: string,
  content: string,
  account?: string,
  base64?: string,
  invoiceMonth?: string,
  dryRun?: boolean,
): Promise<ImportResult & { dryRun?: boolean; willReplaceSample?: boolean }> {
  return request<ImportResult & { dryRun?: boolean; willReplaceSample?: boolean }>('/api/import', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ filename, ...(base64 ? { base64 } : { content }), account, invoiceMonth, ...(dryRun ? { dryRun: true } : {}) }),
  });
}

export function patchTransaction(id: string, payload: Record<string, unknown>): Promise<{ ok: boolean }> {
  return request(`/api/transactions/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export function explainTransaction(id: string): Promise<{ id: string; category: string; source: string; reason: string }> {
  return request(`/api/transactions/${encodeURIComponent(id)}/explain`);
}

export function resetData(mode: 'imported' | 'sample' | 'all' = 'imported'): Promise<{ removed: number; sources: { sample: number; imported: number }; summary: MonthSummary }> {
  return request('/api/reset', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ mode }),
  });
}

export function getManualSummary(month?: string): Promise<ManualSummary> {
  const params = new URLSearchParams();
  if (month) params.set('month', month);
  const query = params.toString() ? `?${params.toString()}` : '';
  return request<ManualSummary>(`/api/manual/summary${query}`);
}

export function getManualEntries(filters?: { from?: string; to?: string; month?: string; category?: string; tag?: string; direction?: 'in' | 'out'; account?: string; limit?: number; offset?: number }): Promise<{ items: ManualEntry[] }> {
  const params = new URLSearchParams();
  if (filters?.from) params.set('from', filters.from);
  if (filters?.to) params.set('to', filters.to);
  if (filters?.month) params.set('month', filters.month);
  if (filters?.category) params.set('category', filters.category);
  if (filters?.tag) params.set('tag', filters.tag);
  if (filters?.direction) params.set('direction', filters.direction);
  if (filters?.account) params.set('account', filters.account);
  if (filters?.limit) params.set('limit', String(filters.limit));
  if (filters?.offset) params.set('offset', String(filters.offset));
  const query = params.toString() ? `?${params.toString()}` : '';
  return request<{ items: ManualEntry[] }>(`/api/manual${query}`);
}
export function createManualEntry(payload: { amount: number; direction?: 'in' | 'out'; postedAt: string; category: string; description?: string; tags?: string[]; account?: string; recurringTemplateId?: string | null }): Promise<ManualEntry> {
  return request<ManualEntry>('/api/manual', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
}
export function updateManualEntry(id: string, payload: Partial<Omit<ManualEntry, 'id' | 'createdAt' | 'updatedAt'>>): Promise<ManualEntry> {
  return request<ManualEntry>(`/api/manual/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
}
export function deleteManualEntry(id: string): Promise<void> {
  return request<void>(`/api/manual/${encodeURIComponent(id)}`, { method: 'DELETE' });
}
export function getRecurringTemplates(activeOnly = false): Promise<{ items: RecurringTemplate[] }> {
  const params = new URLSearchParams();
  if (activeOnly) params.set('active', '1');
  const query = params.toString() ? `?${params.toString()}` : '';
  return request<{ items: RecurringTemplate[] }>(`/api/recurring${query}`);
}

export interface RecurringInput {
  amountCents: number;
  direction?: 'in' | 'out';
  category: string;
  description?: string;
  frequency: 'weekly' | 'monthly';
  dayOfMonth?: number | null;
  weekday?: number | null;
  startDate: string;
  endDate?: string | null;
  active?: boolean;
}

function toRecurringBody(payload: Partial<RecurringInput>): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  if (payload.amountCents !== undefined) body.amount = payload.amountCents;
  if (payload.direction !== undefined) body.direction = payload.direction;
  if (payload.category !== undefined) body.category = payload.category;
  if (payload.description !== undefined) body.description = payload.description;
  if (payload.frequency !== undefined) body.frequency = payload.frequency;
  if (payload.dayOfMonth !== undefined) body.dayOfMonth = payload.dayOfMonth;
  if (payload.weekday !== undefined) body.weekday = payload.weekday;
  if (payload.startDate !== undefined) body.startDate = payload.startDate;
  if (payload.endDate !== undefined) body.endDate = payload.endDate;
  if (payload.active !== undefined) body.active = payload.active;
  return body;
}

export function createRecurringTemplate(payload: RecurringInput): Promise<RecurringTemplate> {
  return request<RecurringTemplate>('/api/recurring', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(toRecurringBody(payload)),
  });
}
export function updateRecurringTemplate(id: string, payload: Partial<RecurringInput>): Promise<RecurringTemplate> {
  return request<RecurringTemplate>(`/api/recurring/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(toRecurringBody(payload)),
  });
}
export function deleteRecurringTemplate(id: string): Promise<void> {
  return request<void>(`/api/recurring/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export function getCategoryRules(): Promise<{ items: CategoryRule[] }> {
  return request<{ items: CategoryRule[] }>('/api/category-rules');
}
export function createCategoryRule(payload: { keyword: string; category: string }): Promise<CategoryRule> {
  return request<CategoryRule>('/api/category-rules', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
}
export function updateCategoryRule(id: string, payload: { keyword: string; category: string }): Promise<CategoryRule> {
  return request<CategoryRule>(`/api/category-rules/${encodeURIComponent(id)}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
}
export function deleteCategoryRule(id: string): Promise<void> {
  return request<void>(`/api/category-rules/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export function getSavingsGoals(): Promise<{ items: SavingsGoal[] }> {
  return request<{ items: SavingsGoal[] }>('/api/savings-goals');
}
export function createSavingsGoal(payload: { name: string; targetCents: number; savedCents?: number; deadline?: string | null }): Promise<SavingsGoal> {
  return request<SavingsGoal>('/api/savings-goals', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
}
export function updateSavingsGoal(id: string, payload: Partial<{ name: string; targetCents: number; savedCents: number; deadline: string | null }>): Promise<SavingsGoal> {
  return request<SavingsGoal>(`/api/savings-goals/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
}
export function deleteSavingsGoal(id: string): Promise<void> {
  return request<void>(`/api/savings-goals/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export function getInvoices(source?: string, account?: string): Promise<{ items: InvoiceItem[] }> {
  const params = new URLSearchParams();
  if (source) params.set('source', source);
  if (account) params.set('account', account);
  const qs = params.toString();
  return request<{ items: InvoiceItem[] }>(`/api/invoices${qs ? `?${qs}` : ''}`);
}

export function getInvoiceDetail(month: string, source?: string, account?: string): Promise<InvoiceDetail> {
  const params = new URLSearchParams();
  if (source) params.set('source', source);
  if (account) params.set('account', account);
  const qs = params.toString();
  return request<InvoiceDetail>(`/api/invoices/${encodeURIComponent(month)}${qs ? `?${qs}` : ''}`);
}

export function getTransferCandidates(): Promise<{ items: TransferCandidate[] }> {
  return request<{ items: TransferCandidate[] }>('/api/transfers/candidates');
}

// ---- Open Finance ----

/**
 * Token efemero para abrir o widget do agregador. As credenciais da aplicacao
 * ficam no servidor; o token so autoriza a criacao de uma conexao.
 */
export function createOpenFinanceConnect(): Promise<{ provider: string; token: string; includeSandbox?: boolean }> {
  return request('/api/openfinance/connect', { method: 'POST' });
}

/** O id do agregador nunca volta: a API trabalha com o id interno da conexao. */
export function listOpenFinanceItems(): Promise<{ items: OpenFinanceItem[] }> {
  return request('/api/openfinance/items');
}

export function registerOpenFinanceItem(externalId: string): Promise<OpenFinanceItem> {
  return request('/api/openfinance/items', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ externalId }),
  });
}

/**
 * Um sync percorre um ano de extrato por conta no agregador, entao o timeout
 * padrao de 20s do `request` cortaria a operacao no meio.
 */
export function syncOpenFinanceItem(id: string): Promise<OpenFinanceSyncResult> {
  return request(`/api/openfinance/items/${encodeURIComponent(id)}/sync`, {
    method: 'POST',
    ...(typeof AbortSignal.timeout === 'function' ? { signal: AbortSignal.timeout(120_000) } : {}),
  });
}

export function deleteOpenFinanceItem(id: string): Promise<void> {
  return request<void>(`/api/openfinance/items/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

/** Exportado para teste: cobre timeout, 204 e corpo invalido sem browser. */
export { request as requestJson };