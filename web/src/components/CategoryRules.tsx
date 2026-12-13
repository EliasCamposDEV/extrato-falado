import { useEffect, useState } from 'react';
import {
  getCategoryRules,
  createCategoryRule,
  updateCategoryRule,
  deleteCategoryRule,
} from '../lib/api.ts';
import type { CategoryRule } from '../types.ts';

interface Props {
  categories: string[];
  onChanged: () => void;
  locked?: boolean;
}

const FALLBACK_CATEGORIES = ['Outros', 'Alimentação', 'Moradia', 'Transporte', 'Saúde', 'Renda', 'Lazer', 'Assinaturas', 'Contas'];

export function CategoryRules({ categories, onChanged, locked = false }: Props) {
  const options = [...new Set([...FALLBACK_CATEGORIES, ...categories])];
  const [items, setItems] = useState<CategoryRule[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [keyword, setKeyword] = useState('');
  const [category, setCategory] = useState(options[0] ?? 'Outros');
  const [editingId, setEditingId] = useState<string | null>(null);

  async function reload() {
    setLoading(true);
    setError(null);
    try {
      const r = await getCategoryRules();
      setItems(r.items);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Erro ao carregar regras');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { reload(); }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const clean = keyword.trim();
    if (clean.length < 2) { setError('Use ao menos 2 caracteres na palavra-chave'); return; }
    try {
      if (editingId) {
        await updateCategoryRule(editingId, { keyword: clean, category });
      } else {
        await createCategoryRule({ keyword: clean, category });
      }
      setKeyword('');
      setEditingId(null);
      await reload();
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar regra');
    }
  }

  function startEdit(rule: CategoryRule) {
    setEditingId(rule.id);
    setKeyword(rule.keyword);
    setCategory(rule.category);
  }

  async function remove(id: string) {
    if (!confirm('Excluir esta regra? As transações já recategorizadas não voltam automaticamente.')) return;
    try {
      await deleteCategoryRule(id);
      await reload();
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao excluir');
    }
  }

  function cancelEdit() {
    setEditingId(null);
    setKeyword('');
  }

  return (
    <div className="category-rules">
      <h3>Regras por palavra-chave</h3>
      <p className="hint">Quando a descrição ou o estabelecimento contém a palavra, a transação vira a categoria escolhida. A regra vale para o que já foi importado e para as próximas importações.</p>

      {locked ? (
        <p className="section-note" role="note">
          Aceite o aviso de privacidade no topo para criar ou excluir regras.
        </p>
      ) : (
        <form onSubmit={submit} className="manual-form">
          <div className="row">
            <label>Palavra-chave
              <input type="text" value={keyword} onChange={(e) => setKeyword(e.target.value)} placeholder="Ex.: padaria, uber, farmácia" required />
            </label>
            <label>Categoria
              <select value={category} onChange={(e) => setCategory(e.target.value)}>
                {options.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </label>
          </div>
          <div className="row actions">
            <button type="submit">{editingId ? 'Salvar' : 'Adicionar'}</button>
            {editingId && <button type="button" onClick={cancelEdit}>Cancelar</button>}
          </div>
          {error && <p className="error">{error}</p>}
        </form>
      )}

      {loading ? <p>Carregando regras.</p> : (
        <ul className="manual-list">
          {items.map((rule) => (
            <li key={rule.id}>
              <span className="cat">{rule.category}</span>
              <span className="desc">contém “{rule.keyword}”</span>
              {locked ? null : (
                <div className="ops">
                  <button onClick={() => startEdit(rule)}>Editar</button>
                  <button onClick={() => void remove(rule.id)}>Excluir</button>
                </div>
              )}
            </li>
          ))}
          {items.length === 0 && <li className="empty">Nenhuma regra cadastrada ainda.</li>}
        </ul>
      )}
    </div>
  );
}
