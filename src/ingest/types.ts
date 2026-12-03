import type { ParsedRow } from './csv.ts';

/** Linha normalizada que a camada de persistencia aceita: o parser de arquivo
 *  entrega so o ParsedRow; o Open Finance acrescenta fatura e parcela por
 *  transacao, porque o agregador ja entrega esses dados prontos. */
export interface ImportRow extends ParsedRow {
  invoiceMonth?: string | null;
  installmentNo?: number | null;
  installmentTotal?: number | null;
}