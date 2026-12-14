import { useEffect, useState } from 'react';
import { getInvoices, getInvoiceDetail } from '../lib/api.ts';
import type { InvoiceDetail, InvoiceItem } from '../types.ts';

interface Props {
  /** filtro de fonte já escolhido na barra (all/imported/sample) */
  source?: string;
  account?: string;
  /** muda quando o extrato é reimportado, para recarregar a lista */
  refreshKey?: number;
}

function money(cents: number): string {
  return (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function monthLabel(month: string): string {
  const [year, m] = month.split('-');
  const name = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'][Number(m) - 1];
  return name ? `${name}/${year}` : month;
}

export function Invoices({ source, account, refreshKey = 0 }: Props) {
  const [items, setItems] = useState<InvoiceItem[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<InvoiceDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    getInvoices(source, account)
      .then((r) => {
        if (cancelled) return;
        setItems(r.items);
        setSelected((current) => {
          if (current && r.items.some((it) => it.month === current)) return current;
          return r.items[0]?.month ?? null;
        });
      })
      .catch((e) => { if (!cancelled) setError(e instanceof Error ? e.message : 'Erro ao carregar faturas'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [source, account, refreshKey]);

  useEffect(() => {
    if (!selected) { setDetail(null); return; }
    let cancelled = false;
    setError(null);
    getInvoiceDetail(selected, source, account)
      .then((d) => { if (!cancelled) setDetail(d); })
      .catch((e) => { if (!cancelled) setError(e instanceof Error ? e.message : 'Erro ao carregar a fatura'); })
      .finally(() => { if (cancelled) return; });
    return () => { cancelled = true; };
  }, [selected, source, account, refreshKey]);

  if (loading && items.length === 0) return <div className="invoices"><h3>Faturas do cartão</h3><p>Carregando faturas.</p></div>;
  if (items.length === 0) {
    return (
      <div className="invoices">
        <h3>Faturas do cartão</h3>
        <p className="hint">Nenhuma fatura por aqui. Importe um extrato de cartão para ver as faturas mês a mês.</p>
        {error && <p className="error">{error}</p>}
      </div>
    );
  }

  return (
    <div className="invoices">
      <h3>Faturas do cartão</h3>
      <p className="hint">Cada mês mostra o que caiu na fatura, não o mês da compra. Parcelas aparecem na fatura certa.</p>

      <div className="invoice-picker" role="tablist" aria-label="Meses de fatura">
        {items.map((it) => (
          <button
            key={it.month}
            type="button"
            role="tab"
            aria-selected={selected === it.month}
            className={selected === it.month ? 'active' : undefined}
            onClick={() => setSelected(it.month)}
          >
            {monthLabel(it.month)}
            <span className="invoice-picker-total">{money(it.totalCents)}</span>
          </button>
        ))}
      </div>

      {error && <p className="error">{error}</p>}
      {detail && (
        <div className="invoice-detail">
          <p className="invoice-total">
            <strong>{money(detail.totalCents)}</strong>
            {' '}em {detail.count} {detail.count === 1 ? 'lançamento' : 'lançamentos'}
            {detail.installments > 0 ? ` · ${detail.installments} ${detail.installments === 1 ? 'parcela' : 'parcelas'}` : ''}
          </p>
          {detail.previous && detail.deltaPct !== null && (
            <p className="invoice-delta">
              {detail.deltaPct > 0 ? '+' : ''}{detail.deltaPct}% contra {monthLabel(detail.previous.month)} ({money(detail.previous.totalCents)})
            </p>
          )}

          <ul className="invoice-categories">
            {detail.categories.map((c) => {
              const pct = detail.totalCents > 0 ? Math.round((c.totalCents / detail.totalCents) * 100) : 0;
              return (
                <li key={c.label}>
                  <span className="cat">{c.label}</span>
                  <span className="bar" aria-hidden="true"><span style={{ width: `${pct}%` }} /></span>
                  <span className="amount">{money(c.totalCents)}</span>
                </li>
              );
            })}
          </ul>

          <ul className="manual-list invoice-items">
            {detail.transactions.map((t) => (
              <li key={t.id}>
                <span className="date">{t.postedAt.slice(5)}</span>
                <span className="desc">
                  {t.description}
                  {t.installmentNo && t.installmentTotal ? ` · ${t.installmentNo}/${t.installmentTotal}` : ''}
                </span>
                <span className="cat">{t.category}</span>
                <span className={`amount ${t.amountCents < 0 ? 'out' : 'in'}`}>{money(t.amountCents)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
