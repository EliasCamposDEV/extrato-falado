import { useCallback, useEffect, useState } from 'react';

import {
  createOpenFinanceConnect,
  deleteOpenFinanceItem,
  listOpenFinanceItems,
  registerOpenFinanceItem,
  syncOpenFinanceItem,
} from '../lib/api.ts';
import { countLabel, dayMonth } from '../lib/format.ts';
import { openConnectWidget } from '../lib/pluggyWidget.ts';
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

/** Qual ação está em curso; `item` se refere a uma conexão já registrada. */
type Busy = { kind: 'connect' } | { kind: 'register' } | { kind: 'item'; id: string } | null;

function messageOf(error: unknown): string {
  return error instanceof Error && error.message ? error.message : 'Erro inesperado';
}

export function OpenFinance({ active, locked, onSynced }: Props) {
  const [items, setItems] = useState<OpenFinanceItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [receipt, setReceipt] = useState<OpenFinanceSyncResult | null>(null);
  // conexao criada no agregador que o servidor ainda nao registrou: refazer o
  // login do banco so para isso seria desperdicar o que ja deu certo
  const [pendingItemId, setPendingItemId] = useState<string | null>(null);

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

  /** O id entregue pelo widget é registrado na hora: ninguém copia código à mão. */
  async function register(itemId: string) {
    setBusy({ kind: 'register' });
    setError(null);
    try {
      const item = await registerOpenFinanceItem(itemId);
      setPendingItemId(null);
      setItems((prev) => [item, ...prev.filter((existing) => existing.id !== item.id)]);
    } catch (registerError) {
      setPendingItemId(itemId);
      setError(messageOf(registerError));
    } finally {
      setBusy(null);
    }
  }

  /**
   * O widget é quem fala com o banco: a senha não passa por esta página. Ele
   * devolve o id da conexão criada; o registro segue pela mesma rota de antes,
   * que valida o item no agregador antes de gravar.
   */
  async function connect() {
    setBusy({ kind: 'connect' });
    setError(null);
    setReceipt(null);
    // o modal fecha ao concluir; se o registro ainda estiver em curso, ele
    // mantém o próprio estado e limpa no fim
    const releaseConnect = () => setBusy((current) => (current?.kind === 'connect' ? null : current));
    try {
      const token = await createOpenFinanceConnect();
      await openConnectWidget(token, {
        onItem: (itemId) => void register(itemId),
        onError: (message) => {
          setError(message);
          releaseConnect();
        },
        onClose: releaseConnect,
      });
    } catch (connectError) {
      setError(messageOf(connectError));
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

      {pendingItemId ? (
        <p className="section-note">
          A conexão foi criada no banco, mas o registro não terminou.{' '}
          <button
            type="button"
            className="text-button"
            disabled={busy !== null}
            onClick={() => void register(pendingItemId)}
          >
            Tentar registrar de novo
          </button>
        </p>
      ) : null}

      {receipt ? (
        <div className="slip" role="status">
          <div>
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
        <div className="of-form">
          <button type="button" className="of-connect" disabled={busy !== null} onClick={() => void connect()}>
            {busy?.kind === 'connect'
              ? 'Abrindo o widget…'
              : busy?.kind === 'register'
                ? 'Registrando…'
                : '+ conectar conta pelo banco'}
          </button>
          <p className="section-note">
            A senha do banco é digitada no widget da Pluggy; este app não vê nem guarda.
          </p>
        </div>
      )}
    </>
  );
}
