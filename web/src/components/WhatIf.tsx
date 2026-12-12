import { useState } from 'react';

import { getWhatIf } from '../lib/api.ts';
import { money } from '../lib/format.ts';
import type { Range, Source, WhatIfInput, WhatIfResponse } from '../types.ts';

interface Props {
  month: string;
  range?: Range | null;
  source: Source;
  account?: string;
  includeInternal?: boolean;
  categories: string[];
}

/** Simulacao "e se": quanto economizaria cortando um percentual de uma categoria. Nada e gravado. */
export function WhatIf({ month, range, source, account, includeInternal, categories }: Props) {
  const [category, setCategory] = useState('');
  const [pct, setPct] = useState('10');
  const [result, setResult] = useState<WhatIfResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const chosen = category || categories[0] || '';

  const simulate = async () => {
    setError(null);
    setResult(null);
    const cutPct = Number(pct.replace(',', '.'));
    if (!chosen) {
      setError('Escolha uma categoria.');
      return;
    }
    if (!Number.isFinite(cutPct) || cutPct <= 0 || cutPct > 100) {
      setError('Informe um percentual entre 1 e 100.');
      return;
    }
    const period = range ? { from: range.from, to: range.to } : { month };
    const payload: WhatIfInput = {
      ...period,
      category: chosen,
      cutPct,
      source: source && source !== 'all' ? source : undefined,
      account,
      includeInternal,
    };
    setBusy(true);
    try {
      const response = await getWhatIf(payload);
      setResult(response);
    } catch (simulateError) {
      setError(simulateError instanceof Error ? simulateError.message : 'não consegui simular agora');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="compare whatif" aria-label="E se...?">
      <h3 className="compare-title">E se...?</h3>
      <p className="hint">Simule o impacto de cortar um percentual de uma categoria. Nada é alterado.</p>
      <div className="whatif-form">
        <div className="field">
          <label htmlFor="whatif-category">Categoria</label>
          <select
            id="whatif-category"
            value={chosen}
            onChange={(e) => setCategory(e.target.value)}
            disabled={categories.length === 0}
          >
            {categories.length === 0 ? (
              <option value="">Sem categorias</option>
            ) : (
              categories.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))
            )}
          </select>
        </div>
        <div className="field">
          <label htmlFor="whatif-pct">Cortar (%)</label>
          <input
            id="whatif-pct"
            type="number"
            min="1"
            max="100"
            step="1"
            value={pct}
            onChange={(e) => setPct(e.target.value)}
          />
        </div>
        <button type="button" onClick={() => void simulate()} disabled={busy || !chosen}>
          {busy ? 'Simulando.' : 'Simular'}
        </button>
      </div>
      {error ? <p className="error" role="alert">{error}</p> : null}
      {result ? (
        <p className="whatif-result" role="status">
          Economizaria {money(result.savingCents)}. O gasto do mês cairia de {money(result.currentOutCents)} para {money(result.projectedOutCents)}.
        </p>
      ) : null}
    </section>
  );
}
