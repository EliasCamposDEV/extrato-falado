import { useEffect, useState } from 'react';
import {
  getRecurringTemplates,
  createRecurringTemplate,
  updateRecurringTemplate,
  deleteRecurringTemplate,
} from '../lib/api.ts';
import type { RecurringTemplate } from '../types.ts';

interface Props {
  categories: string[];
  onChanged: () => void;
  locked?: boolean;
}

const FALLBACK_CATEGORIES = ['Outros', 'Alimentação', 'Moradia', 'Transporte', 'Saúde', 'Renda', 'Lazer', 'Assinaturas', 'Contas'];
const WEEKDAYS = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];

export function Recurring({ categories, onChanged, locked = false }: Props) {
  const options = [...new Set([...FALLBACK_CATEGORIES, ...categories])];
  const [items, setItems] = useState<RecurringTemplate[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [amount, setAmount] = useState('');
  const [direction, setDirection] = useState<'in' | 'out'>('out');
  const [category, setCategory] = useState(options[0] ?? 'Outros');
  const [description, setDescription] = useState('');
  const [frequency, setFrequency] = useState<'weekly' | 'monthly'>('monthly');
  const [dayOfMonth, setDayOfMonth] = useState('5');
  const [weekday, setWeekday] = useState('1');
  const [startDate, setStartDate] = useState(new Date().toISOString().slice(0, 10));
  const [endDate, setEndDate] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);

  async function reload() {
    setLoading(true);
    setError(null);
    try {
      const r = await getRecurringTemplates();
      setItems(r.items);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Erro ao carregar recorrências');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { reload(); }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const cents = Math.round(Number(amount.replace(',', '.')) * 100);
    if (!Number.isFinite(cents) || cents <= 0) { setError('Valor inválido'); return; }
    if (frequency === 'monthly') {
      const day = Number(dayOfMonth);
      if (!Number.isInteger(day) || day < 1 || day > 31) { setError('Dia do mês deve ficar entre 1 e 31'); return; }
    }
    if (!startDate) { setError('Informe a data de início'); return; }
    const payload = {
      amountCents: cents,
      direction,
      category,
      description,
      frequency,
      dayOfMonth: frequency === 'monthly' ? Number(dayOfMonth) : null,
      weekday: frequency === 'weekly' ? Number(weekday) : null,
      startDate,
      endDate: endDate || null,
    };
    try {
      if (editingId) {
        await updateRecurringTemplate(editingId, payload);
      } else {
        await createRecurringTemplate(payload);
      }
      setAmount('');
      setDescription('');
      setEditingId(null);
      await reload();
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar recorrência');
    }
  }

  function startEdit(t: RecurringTemplate) {
    setEditingId(t.id);
    setAmount((t.amountCents / 100).toFixed(2).replace('.', ','));
    setDirection(t.direction);
    setCategory(t.category);
    setDescription(t.description);
    setFrequency(t.frequency);
    setDayOfMonth(t.dayOfMonth != null ? String(t.dayOfMonth) : '5');
    setWeekday(t.weekday != null ? String(t.weekday) : '1');
    setStartDate(t.startDate);
    setEndDate(t.endDate ?? '');
  }

  async function toggleActive(t: RecurringTemplate) {
    try {
      await updateRecurringTemplate(t.id, { active: !t.active });
      await reload();
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao alterar');
    }
  }

  async function remove(id: string) {
    if (!confirm('Excluir esta recorrência?')) return;
    try {
      await deleteRecurringTemplate(id);
      await reload();
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao excluir');
    }
  }

  function cancelEdit() {
    setEditingId(null);
    setAmount('');
    setDescription('');
    setEndDate('');
  }

  function schedule(t: RecurringTemplate) {
    return t.frequency === 'monthly'
      ? `todo dia ${t.dayOfMonth ?? '?'}`
      : `toda ${WEEKDAYS[t.weekday ?? 0] ?? '?'}`;
  }

  return (
    <div className="recurring-templates">
      <h3>Recorrências</h3>
      <p className="hint">Cadastre contas e receitas que se repetem (aluguel, assinaturas, salário). Elas entram automaticamente nas projeções dos próximos meses.</p>

      {locked ? (
        <p className="section-note" role="note">
          Aceite o aviso de privacidade no topo para registrar, editar ou excluir recorrências.
        </p>
      ) : (
        <form onSubmit={submit} className="manual-form">
          <div className="row">
            <label>Valor (R$)
              <input type="text" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} required />
            </label>
            <label>Direção
              <select value={direction} onChange={(e) => setDirection(e.target.value as 'in' | 'out')}>
                <option value="out">Saída</option>
                <option value="in">Entrada</option>
              </select>
            </label>
            <label>Frequência
              <select value={frequency} onChange={(e) => setFrequency(e.target.value as 'weekly' | 'monthly')}>
                <option value="monthly">Mensal</option>
                <option value="weekly">Semanal</option>
              </select>
            </label>
          </div>
          <div className="row">
            {frequency === 'monthly' ? (
              <label>Dia do mês
                <input type="number" min={1} max={31} value={dayOfMonth} onChange={(e) => setDayOfMonth(e.target.value)} />
              </label>
            ) : (
              <label>Dia da semana
                <select value={weekday} onChange={(e) => setWeekday(e.target.value)}>
                  {WEEKDAYS.map((label, index) => <option key={index} value={index}>{label}</option>)}
                </select>
              </label>
            )}
            <label>Categoria
              <select value={category} onChange={(e) => setCategory(e.target.value)}>
                {options.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </label>
            <label>Descrição
              <input type="text" value={description} onChange={(e) => setDescription(e.target.value)} />
            </label>
          </div>
          <div className="row">
            <label>Início
              <input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} required />
            </label>
            <label>Fim (opcional)
              <input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} />
            </label>
          </div>
          <div className="row actions">
            <button type="submit">{editingId ? 'Salvar' : 'Adicionar'}</button>
            {editingId && <button type="button" onClick={cancelEdit}>Cancelar</button>}
          </div>
          {error && <p className="error">{error}</p>}
        </form>
      )}

      {loading ? <p>Carregando recorrências.</p> : (
        <ul className="manual-list">
          {items.map((t) => (
            <li key={t.id}>
              <span className="date">{t.startDate}{t.endDate ? ` até ${t.endDate}` : ''}</span>
              <span className="cat">{t.category}</span>
              <span className="desc">{t.description || 'Sem descrição'} · {schedule(t)}</span>
              <span className={`amount ${t.direction}`}>{t.direction === 'out' ? '-' : '+'} R$ {(t.amountCents / 100).toFixed(2)}</span>
              <span className={`status ${t.active ? 'active' : 'inactive'}`}>{t.active ? 'ativa' : 'pausada'}</span>
              {locked ? null : (
                <div className="ops">
                  <button onClick={() => startEdit(t)}>Editar</button>
                  <button onClick={() => void toggleActive(t)}>{t.active ? 'Pausar' : 'Ativar'}</button>
                  <button onClick={() => void remove(t.id)}>Excluir</button>
                </div>
              )}
            </li>
          ))}
          {items.length === 0 && <li className="empty">Nenhuma recorrência cadastrada ainda.</li>}
        </ul>
      )}
    </div>
  );
}
