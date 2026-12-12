import { useEffect, useState } from 'react';

import { getDigest } from '../lib/api.ts';
import { dayMonth, money } from '../lib/format.ts';
import type { DigestResponse, Range, Source } from '../types.ts';

interface Props {
  month: string;
  range?: Range | null;
  source: Source;
  account?: string;
  includeInternal?: boolean;
}

/** Resumo do periodo: totais, comparacao com o periodo anterior, semanas, top categorias e maior gasto. */
export function Digest({ month, range, source, account, includeInternal }: Props) {
  const [data, setData] = useState<DigestResponse | null>(null);

  useEffect(() => {
    let alive = true;
    const period = range ? { from: range.from, to: range.to } : month;
    setData(null);
    getDigest(period, source, account, includeInternal)
      .then((res) => {
        if (alive) setData(res);
      })
      .catch(() => {
        // resumo e opcional: falha nao derruba a tela
        if (alive) setData(null);
      });
    return () => { alive = false; };
  }, [month, range, source, account, includeInternal]);

  if (!data) return null;

  const missing = data.netCents < 0;
  const deltaLabel = data.deltaOutPct == null
    ? 'sem período anterior para comparar'
    : `${data.deltaOutPct >= 0 ? '+' : ''}${data.deltaOutPct.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}% vs período anterior`;

  return (
    <section className="compare digest" aria-label="Resumo do período">
      <h3 className="compare-title">Resumo do período</h3>
      <ul className="compare-list">
        <li className="compare-item">
          <span className="compare-cat">{missing ? 'Faltou' : 'Sobrou'}</span>
          <span className="compare-delta">{money(Math.abs(data.netCents))}</span>
        </li>
        <li className="compare-item">
          <span className="compare-cat">Saídas <small>{data.count} lançamentos</small></span>
          <span className="compare-delta">{money(data.outCents)}</span>
        </li>
        <li className="compare-item">
          <span className="compare-cat">Entradas</span>
          <span className="compare-delta">{money(data.inCents)}</span>
        </li>
        <li className="compare-item">
          <span className="compare-cat">Gastos</span>
          <span className="compare-delta">{deltaLabel}</span>
        </li>
        {data.biggestExpense ? (
          <li className="compare-item">
            <span className="compare-cat">
              Maior gasto: {data.biggestExpense.merchant} <small>{data.biggestExpense.category} · {dayMonth(data.biggestExpense.date)}</small>
            </span>
            <span className="compare-delta">{money(data.biggestExpense.amountCents)}</span>
          </li>
        ) : null}
      </ul>

      {data.topCategories.length > 0 ? (
        <ul className="compare-list">
          {data.topCategories.map((c) => (
            <li key={c.category} className="compare-item">
              <span className="compare-cat">{c.category} <small>{c.sharePct.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}% das saídas</small></span>
              <span className="compare-delta">{money(c.amountCents)}</span>
            </li>
          ))}
        </ul>
      ) : null}

      {data.weeks.length > 1 ? (
        <ul className="compare-list">
          {data.weeks.map((w, i) => (
            <li key={`${w.from}-${i}`} className="compare-item">
              <span className="compare-cat">Semana {i + 1} <small>{dayMonth(w.from)}–{dayMonth(w.to)}</small></span>
              <span className="compare-delta">{money(w.outCents)}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
