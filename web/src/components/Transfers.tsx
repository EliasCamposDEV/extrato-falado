import { useEffect, useState } from 'react';
import { getTransferCandidates, patchTransaction } from '../lib/api.ts';
import type { TransferCandidate } from '../types.ts';

interface Props {
  locked?: boolean;
  /** muda quando o extrato é reimportado ou recategorizado */
  refreshKey?: number;
}

function money(cents: number): string {
  return (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function when(iso: string): string {
  return `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
}

export function Transfers({ locked = false, refreshKey = 0 }: Props) {
  const [items, setItems] = useState<TransferCandidate[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  async function reload() {
    try {
      const r = await getTransferCandidates();
      setItems(r.items);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Erro ao carregar transferências');
    }
  }

  useEffect(() => { void reload(); }, [refreshKey]);

  async function decide(c: TransferCandidate, isTransfer: boolean) {
    const key = `${c.outId}:${c.inId}`;
    setBusy(key);
    setError(null);
    try {
      await patchTransaction(c.outId, { internalTransfer: isTransfer });
      await patchTransaction(c.inId, { internalTransfer: isTransfer });
      await reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Erro ao atualizar');
    } finally {
      setBusy(null);
    }
  }

  if (items.length === 0) {
    return error ? <div className="transfers"><p className="error">{error}</p></div> : null;
  }

  return (
    <div className="transfers">
      <h3>Transferências entre suas contas</h3>
      <p className="hint">
        Pares com o mesmo valor, em contas diferentes e com poucos dias de diferença. Confirme para tirar do total de gastos, ou descarte se for outra coisa.
      </p>
      <ul className="transfer-list">
        {items.map((c) => {
          const key = `${c.outId}:${c.inId}`;
          return (
            <li key={key} className={c.detected ? 'detected' : undefined}>
              <span className="amount">{money(c.amountCents)}</span>
              <span className="desc">
                <strong>{c.outDescription}</strong> ({c.outAccount}, {when(c.outDate)})
                {' → '}
                <strong>{c.inDescription}</strong> ({c.inAccount}, {when(c.inDate)})
                {c.reason === 'data' ? ' · só o valor e a data batem' : ''}
              </span>
              <span className="status">{c.detected ? 'já marcada' : 'sugestão'}</span>
              {locked ? null : (
                <div className="ops">
                  {!c.detected && (
                    <button type="button" disabled={busy === key} onClick={() => void decide(c, true)}>
                      É transferência
                    </button>
                  )}
                  <button type="button" disabled={busy === key} onClick={() => void decide(c, false)}>
                    Descartar
                  </button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {error && <p className="error">{error}</p>}
    </div>
  );
}
