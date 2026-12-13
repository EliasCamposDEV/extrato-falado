import { useEffect, useState } from 'react';
import type { Transaction } from '../types.ts';
import { categoryCode } from '../lib/codes.ts';
import { countLabel, dayMonth, moneySigned } from '../lib/format.ts';
import { filterTransactions } from '../lib/filters.ts';

interface TransactionsProps {
  items: Transaction[];
  totalCount: number;
  allLoaded: boolean;
  loadingAll: boolean;
  /** "mês" ou "período": o recorte em tela, para os textos não mentirem. */
  periodLabel: string;
  categories: string[];
  notice?: string | null;
  onLoadAll: () => void;
  onRecategorize: (id: string, category: string, applyAll: boolean) => Promise<void>;
  onBulkRecategorize?: (ids: string[], category: string) => Promise<void>;
  onToggleInternalTransfer?: (id: string, value: boolean) => Promise<void>;
  onToggleRefund?: (id: string, value: boolean) => Promise<void>;
  onExplain?: (id: string) => Promise<string | null>;
  /** demo publica: categoria so leitura, sem menu de edicao */
  readOnly?: boolean;
}

function reaisToCents(value: string): number | null {
  if (value.trim() === '') return null;
  const reais = Number(value);
  return Number.isFinite(reais) ? Math.round(reais * 100) : null;
}

export function Transactions({ items, totalCount, allLoaded, loadingAll, periodLabel, categories, notice, onLoadAll, onRecategorize, onBulkRecategorize, onToggleInternalTransfer, onToggleRefund, onExplain, readOnly }: TransactionsProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [menuId, setMenuId] = useState<string | null>(null);
  const [explainText, setExplainText] = useState<string>('');
  const [filterText, setFilterText] = useState('');
  const [filterCategory, setFilterCategory] = useState('');
  const [minReais, setMinReais] = useState('');
  const [maxReais, setMaxReais] = useState('');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkCategory, setBulkCategory] = useState('');
  const [bulkBusy, setBulkBusy] = useState(false);

  // fecha o menu ao clicar fora ou pressionar Esc (acessibilidade por teclado)
  useEffect(() => {
    if (!menuId) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenuId(null); };
    const onClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && !target.closest('.category-cell')) setMenuId(null);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onClick);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onClick);
    };
  }, [menuId]);
  const canLoadMore = !allLoaded && totalCount > items.length;
  const minCents = reaisToCents(minReais);
  const maxCents = reaisToCents(maxReais);
  const filtered = filterTransactions(items, { text: filterText, category: filterCategory, minCents, maxCents });
  const filtersActive = Boolean(filterText.trim() || filterCategory || minReais.trim() || maxReais.trim());
  const clearFilters = () => {
    setFilterText('');
    setFilterCategory('');
    setMinReais('');
    setMaxReais('');
  };

  const selectable = filtered.filter((t) => t.id);
  const allVisibleSelected = selectable.length > 0 && selectable.every((t) => selectedIds.has(t.id!));
  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };
  const toggleSelectAllVisible = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) selectable.forEach((t) => next.delete(t.id!));
      else selectable.forEach((t) => next.add(t.id!));
      return next;
    });
  };
  const applyBulk = async () => {
    if (!onBulkRecategorize || !bulkCategory || selectedIds.size === 0) return;
    setBulkBusy(true);
    try {
      await onBulkRecategorize([...selectedIds], bulkCategory);
      setSelectedIds(new Set());
    } finally {
      setBulkBusy(false);
    }
  };

  const handleSave = async (id: string, category: string, applyAll: boolean) => {
    setSaving(true);
    try {
      await onRecategorize(id, category, applyAll);
      setEditingId(null);
    } finally {
      setSaving(false);
    }
  };

  const handleExplain = async (id: string) => {
    setExplainText('Carregando…');
    try {
      const reason = onExplain ? await onExplain(id) : null;
      setExplainText(reason ?? 'Sem explicação');
    } catch {
      setExplainText('Não foi possível explicar');
    }
  };

  const toggleMenu = (id: string) => {
    if (menuId === id) { setMenuId(null); return; }
    setMenuId(id);
    setExplainText('');
  };

  return (
    <section id="lancamentos" className="section" aria-labelledby="lancamentos-title">
      <div className="section-head">
        <h2 id="lancamentos-title">Lançamentos do {periodLabel}</h2>
        <p>
          {filtersActive
            ? `${filtered.length} de ${items.length}`
            : <>{countLabel(items.length, 'linha', 'linhas')} de {countLabel(totalCount, 'lançamento', 'lançamentos')}</>}
        </p>
      </div>

      <div className="transaction-filters" role="group" aria-label="Filtros de lançamentos">
        <div className="field">
          <label htmlFor="transactions-filter-text">Buscar lançamento</label>
          <input
            id="transactions-filter-text"
            type="search"
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            placeholder="Merchant ou descrição"
          />
        </div>
        <div className="field">
          <label htmlFor="transactions-filter-category">Categoria</label>
          <select id="transactions-filter-category" value={filterCategory} onChange={(e) => setFilterCategory(e.target.value)}>
            <option value="">Todas as categorias</option>
            {categories.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="transactions-filter-min">Valor mínimo (R$)</label>
          <input
            id="transactions-filter-min"
            type="number"
            step="0.01"
            value={minReais}
            onChange={(e) => setMinReais(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="transactions-filter-max">Valor máximo (R$)</label>
          <input
            id="transactions-filter-max"
            type="number"
            step="0.01"
            value={maxReais}
            onChange={(e) => setMaxReais(e.target.value)}
          />
        </div>
        {filtersActive ? (
          <button type="button" className="source-clear" onClick={clearFilters}>Limpar filtros</button>
        ) : null}
      </div>

      {!readOnly && onBulkRecategorize ? (
        <div className="transaction-bulk" role="group" aria-label="Editar categoria em massa">
          <label className="bulk-select-all">
            <input type="checkbox" checked={allVisibleSelected} onChange={toggleSelectAllVisible} />
            Selecionar os {selectable.length} visíveis
          </label>
          <label className="field">
            Nova categoria
            <select value={bulkCategory} onChange={(e) => setBulkCategory(e.target.value)}>
              <option value="">Escolha…</option>
              {categories.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </label>
          <button type="button" onClick={() => void applyBulk()} disabled={bulkBusy || selectedIds.size === 0 || !bulkCategory}>
            {bulkBusy ? 'Aplicando…' : `Aplicar a ${selectedIds.size} selecionado(s)`}
          </button>
        </div>
      ) : null}

      {filtered.length === 0 ? (
        <p className="section-empty">
          {items.length === 0 ? `Nenhum lançamento neste ${periodLabel}.` : 'Nenhum lançamento com esses filtros.'}
        </p>
      ) : (
        <div className="expenses">
          <div className="expenses-head">
            <span>Data</span>
            <span>Histórico</span>
            <span className="right">Categoria</span>
            <span className="right">Valor</span>
          </div>

          {filtered.map((item, index) => (
            <div className="expense" key={item.id ?? `${item.postedAt}-${item.merchant}-${index}`}>
              <span className="code">
                {!readOnly && item.id ? (
                  <input
                    type="checkbox"
                    className="row-select"
                    aria-label={`Selecionar lançamento ${item.merchant}`}
                    checked={selectedIds.has(item.id)}
                    onChange={() => toggleSelect(item.id!)}
                  />
                ) : null}
                {dayMonth(item.postedAt)}
              </span>
              <span className="expense-label">
                {item.merchant}
                <small>{item.description}</small>
                {item.isInternalTransfer ? <small className="tag">Transferência interna</small> : null}
                {item.isRefund ? <small className="tag">Estorno</small> : null}
              </span>
              <span className="expense-category">
                {editingId === item.id && item.id && !readOnly ? (
                  <select
                    autoFocus
                    aria-label="Categoria do lançamento"
                    defaultValue={item.category}
                    disabled={saving}
                    onChange={(e) => {
                      const value = e.target.value;
                      if (value && value !== item.category) {
                        const applyAll = window.confirm('Aplicar essa categoria a todos os lançamentos deste estabelecimento?');
                        void handleSave(item.id!, value, applyAll);
                      } else {
                        setEditingId(null);
                      }
                    }}
                    onBlur={() => setEditingId(null)}
                  >
                    {categories.map((c) => (
                      <option key={c} value={c}>{c}</option>
                    ))}
                  </select>
                ) : readOnly ? (
                  <span className="category-cell">
                    <span className="code">{categoryCode(item.category)}</span> {item.category}
                  </span>
                ) : (
                  <div className="category-cell">
                    <button
                      type="button"
                      className="category-edit"
                      onClick={() => item.id && setEditingId(item.id)}
                      title="Corrigir categoria"
                    >
                      <span className="code">{categoryCode(item.category)}</span> {item.category}
                    </button>
                    {item.id && (onExplain || onToggleInternalTransfer || onToggleRefund) ? (
                      <button
                        type="button"
                        className="more-button"
                        onClick={() => toggleMenu(item.id!)}
                        title="Mais ações"
                        aria-label="⋯ mais ações"
                        aria-haspopup="menu"
                        aria-expanded={menuId === item.id}
                      >
                        ⋯
                      </button>
                    ) : null}
                    {menuId === item.id ? (
                      <div className="row-menu" role="menu">
                        {onExplain ? (
                          <button type="button" role="menuitem" onClick={() => void handleExplain(item.id!)}>
                            ? Por que essa categoria
                          </button>
                        ) : null}
                        {onToggleInternalTransfer ? (
                          <button type="button" role="menuitem" onClick={() => { void onToggleInternalTransfer(item.id!, !item.isInternalTransfer); setMenuId(null); }}>
                            {item.isInternalTransfer ? '✓ ' : ''}Transferência interna
                          </button>
                        ) : null}
                        {onToggleRefund ? (
                          <button type="button" role="menuitem" onClick={() => { void onToggleRefund(item.id!, !item.isRefund); setMenuId(null); }}>
                            {item.isRefund ? '✓ ' : ''}Estorno
                          </button>
                        ) : null}
                        {explainText ? <span className="row-menu-note">{explainText}</span> : null}
                      </div>
                    ) : null}
                  </div>
                )}
              </span>
              <span className={`expense-value ${item.amountCents > 0 ? 'is-in' : ''}`}>
                {moneySigned(item.amountCents)}
              </span>
            </div>
          ))}
        </div>
      )}

      <div className="section-foot">
        {notice ? <span className="section-note">{notice}</span> : null}
        {canLoadMore ? (
          <button type="button" className="text-button" onClick={onLoadAll} disabled={loadingAll}>
            {loadingAll ? 'Abrindo a caderneta…' : `Ver todos os ${totalCount} lançamentos`}
          </button>
        ) : (
          <span className="section-note">
            {items.length > 0 ? `todos os lançamentos do ${periodLabel} na folha` : 'nada para listar'}
          </span>
        )}
        <span className="section-note">Valor calculado por SQLite</span>
      </div>
    </section>
  );
}