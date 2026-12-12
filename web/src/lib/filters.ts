import type { Transaction } from '../types.ts';

export interface TransactionFilters {
  text?: string;
  category?: string;
  minCents?: number | null;
  maxCents?: number | null;
}

/** Filtros client-side sobre os lancamentos ja carregados. */
export function filterTransactions(items: Transaction[], filters: TransactionFilters = {}): Transaction[] {
  const needle = (filters.text ?? '').trim().toLowerCase();
  const category = filters.category ?? '';
  const minCents = filters.minCents ?? null;
  const maxCents = filters.maxCents ?? null;

  return items.filter((item) => {
    if (needle) {
      const haystack = `${item.merchant ?? ''} ${item.description ?? ''}`.toLowerCase();
      if (!haystack.includes(needle)) return false;
    }
    if (category && item.category !== category) return false;
    if (minCents != null && item.amountCents < minCents) return false;
    if (maxCents != null && item.amountCents > maxCents) return false;
    return true;
  });
}
