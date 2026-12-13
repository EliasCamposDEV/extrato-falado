import { useEffect, useState } from 'react';
import { getSavingsGoals, createSavingsGoal, updateSavingsGoal, deleteSavingsGoal } from '../lib/api.ts';
import type { SavingsGoal } from '../types.ts';

interface Props {
  locked?: boolean;
  onChanged?: () => void;
}

function money(cents: number): string {
  return (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

export function SavingsGoals({ locked = false, onChanged }: Props) {
  const [items, setItems] = useState<SavingsGoal[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [target, setTarget] = useState('');
  const [saved, setSaved] = useState('');
  const [deadline, setDeadline] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);

  async function reload() {
    setLoading(true);
    setError(null);
    try {
      const r = await getSavingsGoals();
      setItems(r.items);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Erro ao carregar metas');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { reload(); }, []);

  function resetForm() {
    setName(''); setTarget(''); setSaved(''); setDeadline(''); setEditingId(null);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const targetCents = Math.round(Number(target.replace(',', '.')) * 100);
    const savedCents = saved.trim() ? Math.round(Number(saved.replace(',', '.')) * 100) : 0;
    if (!name.trim()) { setError('Dê um nome para a meta'); return; }
    if (!Number.isFinite(targetCents) || targetCents <= 0) { setError('Informe um valor de meta válido'); return; }
    if (!Number.isFinite(savedCents) || savedCents < 0) { setError('Valor guardado inválido'); return; }
    try {
      if (editingId) {
        await updateSavingsGoal(editingId, { name: name.trim(), targetCents, savedCents, deadline: deadline || null });
      } else {
        await createSavingsGoal({ name: name.trim(), targetCents, savedCents, deadline: deadline || null });
      }
      resetForm();
      await reload();
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar meta');
    }
  }

  function startEdit(g: SavingsGoal) {
    setEditingId(g.id);
    setName(g.name);
    setTarget((g.targetCents / 100).toFixed(2));
    setSaved((g.savedCents / 100).toFixed(2));
    setDeadline(g.deadline ?? '');
  }

  async function remove(id: string) {
    if (!confirm('Excluir esta meta?')) return;
    try {
      await deleteSavingsGoal(id);
      await reload();
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao excluir');
    }
  }

  async function quickAdd(g: SavingsGoal) {
    const raw = prompt(`Quanto quer somar à meta "${g.name}"? (em reais)`, '0');
    if (raw == null) return;
    const delta = Math.round(Number(raw.replace(',', '.')) * 100);
    if (!Number.isFinite(delta) || delta === 0) return;
    const next = Math.max(0, g.savedCents + delta);
    try {
      await updateSavingsGoal(g.id, { savedCents: next });
      await reload();
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao atualizar');
    }
  }

  return (
    <div className="savings-goals">
      <h3>Metas de poupança</h3>
      <p className="hint">Defina um objetivo e acompanhe quanto já guardou. O valor guardado é informado por você.</p>

      {locked ? (
        <p className="section-note" role="note">Aceite o aviso de privacidade no topo para criar metas.</p>
      ) : (
        <form onSubmit={submit} className="manual-form">
          <div className="row">
            <label>Nome
              <input type="text" value={name} onChange={(e) => setName(e.target.value)} placeholder="Ex.: reserva de emergência" required />
            </label>
            <label>Meta (R$)
              <input type="number" step="0.01" min="0.01" value={target} onChange={(e) => setTarget(e.target.value)} required />
            </label>
            <label>Já guardado (R$)
              <input type="number" step="0.01" min="0" value={saved} onChange={(e) => setSaved(e.target.value)} />
            </label>
            <label>Prazo (opcional)
              <input type="date" value={deadline} onChange={(e) => setDeadline(e.target.value)} />
            </label>
          </div>
          <div className="row actions">
            <button type="submit">{editingId ? 'Salvar' : 'Criar meta'}</button>
            {editingId && <button type="button" onClick={resetForm}>Cancelar</button>}
          </div>
          {error && <p className="error">{error}</p>}
        </form>
      )}

      {loading ? <p>Carregando metas.</p> : (
        <ul className="manual-list">
          {items.map((g) => {
            const pct = g.targetCents > 0 ? Math.min(100, Math.round((g.savedCents / g.targetCents) * 100)) : 0;
            const remaining = Math.max(0, g.targetCents - g.savedCents);
            return (
              <li key={g.id}>
                <span className="cat">{pct}%</span>
                <span className="desc">
                  <strong>{g.name}</strong> — {money(g.savedCents)} de {money(g.targetCents)}
                  {remaining > 0 ? ` (faltam ${money(remaining)})` : ' (meta atingida)'}
                  {g.deadline ? ` · até ${g.deadline}` : ''}
                </span>
                {!locked && (
                  <div className="ops">
                    <button type="button" onClick={() => void quickAdd(g)}>+ valor</button>
                    <button type="button" onClick={() => startEdit(g)}>Editar</button>
                    <button type="button" onClick={() => void remove(g.id)}>Excluir</button>
                  </div>
                )}
              </li>
            );
          })}
          {items.length === 0 && <li className="empty">Nenhuma meta cadastrada ainda.</li>}
        </ul>
      )}
    </div>
  );
}
