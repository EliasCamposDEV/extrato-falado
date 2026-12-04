import { parseDateToISO } from './normalize.ts';
import { redactDescription } from '../privacy.ts';
import type { ImportRow } from './types.ts';

/** Interfaces minimas do Pluggy v2. Campos extras sao ignorados. */
export interface OfAccount {
  id: string;
  name?: string | null;
  type?: 'BANK' | 'CREDIT' | 'CHECKING' | 'SAVINGS' | 'CREDIT_CARD' | string | null;
  number?: string | null;
  bankName?: string | null;
}

export interface OfTransaction {
  id: string;
  date: string;
  amount: number;
  type: 'CREDIT' | 'DEBIT' | string;
  description?: string | null;
  descriptionRaw?: string | null;
  category?: string | null;
  merchant?: { name?: string | null } | null;
  creditCardMetadata?: {
    billId?: string | null;
    installmentNumber?: number | null;
    totalInstallments?: number | null;
  } | null;
}

/** Nome estavel entre sincronizacoes, porque detectInternalTransfers compara account. */
export function accountLabel(account: OfAccount): string {
  const base = account.bankName ?? account.name ?? account.id;
  const type = account.type?.toUpperCase() ?? '';
  let suffix: string;
  if (type === 'CREDIT' || type === 'CREDIT_CARD') suffix = 'cartao';
  else if (type === 'SAVINGS') suffix = 'poupanca';
  else suffix = 'conta';
  let label = `${base} ${suffix}`;
  if (account.number) {
    const last4 = account.number.replace(/\D/g, '').slice(-4);
    if (last4) label += ` ****${last4}`;
  } else {
    // sem number: usa ultimos 4 alfanumericos do id para diferenciar contas do mesmo banco/tipo
    const idTail = account.id.replace(/[^a-zA-Z0-9]/g, '').slice(-4);
    if (idTail) label += ` ****${idTail}`;
  }
  // sanitizar caracteres de controle e limitar a 60 caracteres
  label = label.replace(/[\u0000-\u001f\u007f]/g, '');
  return label.slice(0, 60);
}

/**
 * A Pluggy manda a data em UTC e o extrato e local: um lancamento as 22h de
 * Brasilia chega com data do dia seguinte. Converte antes de cortar o dia.
 */
const brtDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Sao_Paulo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

function postedDate(value: string): string {
  if (!value.includes('T')) return parseDateToISO(value);
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return parseDateToISO(value);
  const parts = brtDate.formatToParts(parsed);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  const year = get('year');
  const month = get('month');
  const day = get('day');
  if (!year || !month || !day) return parseDateToISO(value);
  return `${year}-${month}-${day}`;
}

/**
 * Converte transacoes do agregador para o formato interno.
 * Uma transacao estranha nao pode derrubar a sincronizacao inteira,
 * mas o numero de descartes precisa chegar ao caller.
 */
export function toParsedRows(
  txs: OfTransaction[],
  opts: { provider?: string; redactPii?: boolean; billMonths?: Record<string, string> } = {},
): { rows: ImportRow[]; skipped: number } {
  const provider = opts.provider ?? 'pluggy';
  const redactPii = opts.redactPii ?? false;
  const billMonths = opts.billMonths ?? {};
  const rows: ImportRow[] = [];
  let skipped = 0;

  for (const tx of txs) {
    try {
      // Validar amount
      if (!Number.isFinite(tx.amount)) {
        skipped++;
        continue;
      }

      // id vazio ou so espaco => fitid colide no indice unico
      const id = typeof tx.id === 'string' ? tx.id.trim() : '';
      if (!id) {
        skipped++;
        continue;
      }

      // Normaliza tipo: DEBIT => saida, CREDIT => entrada, desconhecido => usa sinal do amount
      // tipo desconhecido usa o sinal do valor em vez de adivinhar entrada
      const kind = (tx.type ?? '').toUpperCase();
      let amountCents: number;
      if (kind === 'DEBIT') {
        amountCents = -Math.round(Math.abs(tx.amount) * 100);
      } else if (kind === 'CREDIT') {
        amountCents = Math.round(Math.abs(tx.amount) * 100);
      } else {
        amountCents = Math.round(tx.amount * 100);
      }

      // valor zero nao muda total nem categoria, so polui
      if (amountCents === 0) {
        skipped++;
        continue;
      }

      // ISO em UTC: postedDate converte para o dia em Brasilia antes de cortar
      const postedAt = postedDate(tx.date);

      // Fallback de descricao: primeira nao vazia entre description, descriptionRaw, merchant.name, category
      let description = tx.description?.trim() ?? '';
      if (!description) description = tx.descriptionRaw?.trim() ?? '';
      if (!description && tx.merchant?.name) description = tx.merchant.name.trim();
      if (!description && tx.category) description = tx.category.trim();
      if (!description) {
        skipped++;
        continue;
      }

      if (redactPii) description = redactDescription(description);

      const fitid = `of:${provider}:${id}`;

      // invoiceMonth via billId -> billMonths
      let invoiceMonth: string | null = null;
      const billId = tx.creditCardMetadata?.billId;
      if (billId && billMonths[billId]) {
        invoiceMonth = billMonths[billId];
      }

      // installmentNo/installmentTotal quando ambos sao inteiros positivos
      let installmentNo: number | null = null;
      let installmentTotal: number | null = null;
      const instNo = tx.creditCardMetadata?.installmentNumber ?? null;
      const instTotal = tx.creditCardMetadata?.totalInstallments ?? null;
      if (
        instNo !== null &&
        instTotal !== null &&
        Number.isInteger(instNo) &&
        instNo > 0 &&
        Number.isInteger(instTotal) &&
        instTotal > 0
      ) {
        installmentNo = instNo;
        installmentTotal = instTotal;
      }

      rows.push({
        postedAt,
        amountCents,
        description,
        fitid,
        invoiceMonth,
        installmentNo,
        installmentTotal,
      });
    } catch {
      // uma transacao estranha nao pode derrubar a sincronizacao inteira,
      // mas o numero de descartes precisa chegar ao caller
      skipped++;
    }
  }

  return { rows, skipped };
}