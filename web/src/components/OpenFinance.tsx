import { useCallback, useEffect, useState } from 'react';

import {
  deleteOpenFinanceItem,
  listOpenFinanceItems,
  registerOpenFinanceItem,
  syncOpenFinanceItem,
} from '../lib/api.ts';
import { countLabel, dayMonth } from '../lib/format.ts';
import type { OpenFinanceItem, OpenFinanceSyncResult } from '../types.ts';

interface Props {
  /** A seção está na tela: a lista é pedida ao abrir, não no boot. */
  active: boolean;
  /** Sem consentimento aceito, registrar e sincronizar ficam bloqueados. */
  locked: boolean;
  /** O sync gravou extrato: a tela principal recarrega os lançamentos. */
  onSynced: () => void;
}

const STATUS_LABEL: Record<OpenFinanceItem['status'], string> = {
  pending: 'aguardando aprovação no banco',
  ready: 'conectada',
  error: 'erro na conexão',
  revoked: 'revogada',
};

/** Qual linha está ocupada; `register` é o formulário, não uma conexão. */
type Busy = { kind: 'register' } | { kind: 'item'; id: string } | null;

function messageOf(error: unknown): string {
  return error instanceof Error && error.message ? error.message : 'Erro inesperado';
}

export function OpenFinance({ active, locked, onSynced }: Props) {
  const [items, setItems] = useState<OpenFinanceItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [externalId, setExternalId] = useState('');
  const [busy, setBusy] = useState<Busy>(null);
  const [receipt, setReceipt] = useState<OpenFinanceSyncResult | null>(null);

  const reload = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await listOpenFinanceItems();
      setItems(res.items);
    } catch (loadError) {
      setError(messageOf(loadError));
    } finally {
      setLoading(false);
    }
  }, []);

  // pedir a lista ao abrir a seção, e não no boot, evita bater na rota em toda
  // visita ao app; voltar à seção relê, o que também serve de nova tentativa
  useEffect(() => {
    if (active) void reload();
  }, [active, reload]);

  async function register(event: React.FormEvent) {
    event.preventDefault();
    const id = externalId.trim();
    if (!id) return;
    setBusy({ kind: 'register' });
    setError(null);
    setReceipt(null);
    try {
      const item = await registerOpenFinanceItem(id);
      setExternalId('');
      setItems((prev) => [item, ...prev.filter((existing) => existing.id !== item.id)]);
    } catch (registerError) {
      setError(messageOf(registerError));
    } finally {
      setBusy(null);
    }
  }

  async function sync(item: OpenFinanceItem) {
    setBusy({ kind: 'item', id: item.id });
    setError(null);
    setReceipt(null);
    try {
      const result = await syncOpenFinanceItem(item.id);
      setReceipt(result);
      setItems((prev) => prev.map((existing) => (existing.id === result.item.id ? result.item : existing)));
      onSynced();
    } catch (syncError) {
      setError(messageOf(syncError));
    } finally {
      setBusy(null);
    }
  }

  async function revoke(item: OpenFinanceItem) {
    const label = item.label ?? item.provider;
    if (!confirm(`Revogar a conexão ${label}? Os lançamentos já importados continuam no extrato.`)) return;
    setBusy({ kind: 'item', id: item.id });
    setError(null);
    try {
      await deleteOpenFinanceItem(item.id);
      setItems((prev) => prev.filter((existing) => existing.id !== item.id));
    } catch (revokeError) {
      setError(messageOf(revokeError));
    } finally {
      setBusy(null);
    }
  }

  const busyId = busy?.kind === 'item' ? busy.id : null;

  return (
    <>
      <h2>Open Finance</h2>
      <p className="hint">
        Traga o extrato do último ano direto do banco, sem exportar arquivo. O acesso à conta fica no agregador; aqui
        ficam só o registro da conexão e os lançamentos que ela devolve.
      </p>

      {error ? (
        <p className="section-note is-error" role="alert">
          {error}
        </p>
      ) : null}

      {receipt ? (
        <div className="of-receipt" role="status">
          <p className="slip-kicker">Sincronização Open Finance</p>
          <p className="slip-text">
            {countLabel(receipt.inserted, 'lançamento novo', 'lançamentos novos')} ·{' '}
            {countLabel(receipt.duplicates, 'já existia', 'já existiam')}
            {receipt.skipped ? ` · ${countLabel(receipt.skipped, 'linha ignorada', 'linhas ignoradas')}` : ''}
            {receipt.transfers
              ? ` · ${countLabel(receipt.transfers, 'transferência interna detectada', 'transferências internas detectadas')}`
              : ''}
          </p>
        </div>
      ) : null}

      {loading ? (
        <p className="section-note">Carregando conexões…</p>
      ) : items.length === 0 ? (
        <p className="section-empty">Nenhuma conexão registrada.</p>
      ) : (
        <ul className="of-list">
          {items.map((item) => (
            <li key={item.id} className="of-item">
              <div className="of-info">
                <span className="of-name">{item.label ?? item.provider}</span>
                <span className="of-meta">
                  {STATUS_LABEL[item.status]}
                  {item.lastSyncAt ? ` · última sincronização ${dayMonth(item.lastSyncAt.slice(0, 10))}` : ''}
                </span>
              </div>
              <div className="of-actions">
                <button
                  type="button"
                  className="text-button"
                  disabled={busy !== null || locked}
                  onClick={() => void sync(item)}
                >
                  {busyId === item.id ? 'Sincronizando…' : 'Sincronizar'}
                </button>
                <button type="button" className="text-button" disabled={busy !== null} onClick={() => void revoke(item)}>
                  Revogar
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      {locked ? (
        <p className="section-note" role="note">
          Aceite o aviso de privacidade no topo para conectar uma conta.
        </p>
      ) : (
        <form className="of-form" onSubmit={register}>
          <label htmlFor="of-external-id">Código da conexão no agregador</label>
          <input
            id="of-external-id"
            type="text"
            placeholder="item do agregador"
            value={externalId}
            onChange={(e) => setExternalId(e.target.value)}
          />
          <button type="submit" className="text-button" disabled={busy !== null || !externalId.trim()}>
            {busy?.kind === 'register' ? 'Registrando…' : '+ registrar conexão'}
          </button>
        </form>
      )}

      <p className="section-note">
        Sem PLUGGY_CLIENT_ID e PLUGGY_CLIENT_SECRET no servidor, as rotas de conexão respondem 501.
      </p>
    </>
  );
}
