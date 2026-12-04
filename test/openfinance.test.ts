import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb, countTransactions } from '../src/db.ts';
import { accountLabel, toParsedRows, type OfTransaction } from '../src/ingest/openfinance.ts';
import { importRows } from '../src/ingest/import.ts';
import { createItem, deleteItemsForSession, ensureOpenFinanceTables, getItem, listItems } from '../src/openfinance/store.ts';
import type { ImportRow } from '../src/ingest/types.ts';

const sampleAccount = {
  id: 'acc_1',
  name: 'Nubank',
  type: 'CREDIT_CARD' as const,
  number: '1234567890123456',
  bankName: 'Nubank',
};

test('accountLabel é estável e diferencia conta de cartão', () => {
  const accLabel = accountLabel(sampleAccount);
  assert.ok(accLabel.includes('Nubank'));
  assert.ok(accLabel.includes('cartao'));
  assert.ok(accLabel.includes('****3456'));
  assert.equal(accountLabel(sampleAccount), accLabel); // estável

  const accountConta = { ...sampleAccount, type: 'CHECKING' as const, number: '1111222233334444' };
  assert.ok(accountLabel(accountConta).includes('conta'));
  assert.ok(accountLabel(accountConta).includes('****4444'));

  const accountPoupanca = { ...sampleAccount, type: 'SAVINGS' as const, number: null };
  assert.ok(accountLabel(accountPoupanca).includes('poupanca'));
  // number null -> usa ultimos 4 alfanumericos do id
  assert.ok(accountLabel(accountPoupanca).includes('****'));

  const accountSemNumero = { ...sampleAccount, number: null };
  // number null -> usa ultimos 4 alfanumericos do id
  assert.ok(accountLabel(accountSemNumero).includes('****'));

  const accountControle = { ...sampleAccount, name: 'Banco\x00ComControle' };
  assert.ok(!accountLabel(accountControle).includes('\x00'));
  assert.ok(accountLabel(accountControle).length <= 60);
});

test('accountLabel: duas contas do mesmo banco/tipo sem number e com id diferentes produzem rótulos diferentes', () => {
  const a1 = { ...sampleAccount, number: null, id: 'acc_abc123' };
  const a2 = { ...sampleAccount, number: null, id: 'acc_xyz789' };
  const l1 = accountLabel(a1);
  const l2 = accountLabel(a2);
  assert.notEqual(l1, l2);
  assert.ok(l1.includes('****c123') || l1.includes('****abc1') || l1.includes('****123'));
  assert.ok(l2.includes('****z789') || l2.includes('****yz78') || l2.includes('****789'));
});

test('toParsedRows: CREDIT vira valor positivo e DEBIT vira negativo, mesmo com amount negativo', () => {
  const txs: OfTransaction[] = [
    { id: '1', date: '2026-10-03', amount: 100.50, type: 'CREDIT', description: 'Salario' },
    { id: '2', date: '2026-10-04', amount: -50.25, type: 'DEBIT', description: 'Compra' },
    { id: '3', date: '2026-10-05', amount: 30.00, type: 'DEBIT', description: 'Compra positiva' }, // amount positivo mas DEBIT
  ];
  const { rows } = toParsedRows(txs);
  assert.equal(rows.length, 3);
  assert.equal(rows[0]!.amountCents, 10050); // CREDIT -> positivo
  assert.equal(rows[1]!.amountCents, -5025); // DEBIT -> negativo (abs)
  assert.equal(rows[2]!.amountCents, -3000); // DEBIT -> negativo mesmo com amount positivo
});

test('toParsedRows: CREDIT com amount negativo (compra no cartão) vira negativo', () => {
  const txs: OfTransaction[] = [
    { id: '1', date: '2026-10-03', amount: -55.90, type: 'CREDIT', description: 'NETFLIX.COM' },
    { id: '2', date: '2026-10-04', amount: -21.90, type: 'CREDIT', description: 'SPOTIFY AB' },
    { id: '3', date: '2026-10-05', amount: -89.90, type: 'CREDIT', description: 'SMART FIT ACADEMIA' },
  ];
  const { rows } = toParsedRows(txs);
  assert.equal(rows.length, 3);
  assert.equal(rows[0]!.amountCents, -5590);
  assert.equal(rows[1]!.amountCents, -2190);
  assert.equal(rows[2]!.amountCents, -8990);
});

test('toParsedRows: type desconhecido usa sinal do amount (negativo sai negativo, positivo sai positivo)', () => {
  const txs: OfTransaction[] = [
    { id: '1', date: '2026-10-03', amount: -100, type: 'TRANSFER', description: 'Transferencia saida' },
    { id: '2', date: '2026-10-04', amount: 50, type: 'TRANSFER', description: 'Transferencia entrada' },
    { id: '3', date: '2026-10-05', amount: -25, type: 'UNKNOWN', description: 'Tipo estranho saida' },
    { id: '4', date: '2026-10-06', amount: 75, type: 'unknown', description: 'Minusculo entrada' },
  ];
  const { rows } = toParsedRows(txs);
  assert.equal(rows.length, 4);
  assert.equal(rows[0]!.amountCents, -10000); // amount negativo -> saida
  assert.equal(rows[1]!.amountCents, 5000);   // amount positivo -> entrada
  assert.equal(rows[2]!.amountCents, -2500);  // amount negativo -> saida
  assert.equal(rows[3]!.amountCents, 7500);   // amount positivo -> entrada
});

test('toParsedRows: data em UTC vira o dia de Brasilia, nao o dia UTC', () => {
  const txs: OfTransaction[] = [
    // 22h de Brasilia do dia 30/11, mas ja 01h UTC do dia 01/12
    { id: '1', date: '2026-12-01T01:00:00.000Z', amount: 100, type: 'CREDIT', description: 'Teste' },
    // 00h de Brasilia do dia 01/12
    { id: '2', date: '2026-12-01T03:00:00.000Z', amount: 50, type: 'DEBIT', description: 'Teste2' },
    { id: '3', date: '2026-11-15T12:00:00.000Z', amount: 25, type: 'CREDIT', description: 'Teste3' },
    { id: '4', date: '2026-10-03', amount: 10, type: 'CREDIT', description: 'Teste4' },
  ];
  const { rows } = toParsedRows(txs);
  assert.equal(rows[0]!.postedAt, '2026-11-30');
  assert.equal(rows[1]!.postedAt, '2026-12-01');
  assert.equal(rows[2]!.postedAt, '2026-11-15');
  assert.equal(rows[3]!.postedAt, '2026-10-03', 'data sem hora nao passa por fuso');
});

test('toParsedRows: fitid é of:pluggy:<id> e estável entre duas chamadas', () => {
  const txs: OfTransaction[] = [
    { id: 'abc123', date: '2026-10-03', amount: 100, type: 'CREDIT', description: 'Teste' },
  ];
  const { rows: r1 } = toParsedRows(txs);
  const { rows: r2 } = toParsedRows(txs);
  assert.equal(r1[0]!.fitid, 'of:pluggy:abc123');
  assert.equal(r2[0]!.fitid, 'of:pluggy:abc123');
  assert.equal(r1[0]!.fitid, r2[0]!.fitid);
});

test('toParsedRows: fallback de descrição — sem description usa merchant.name; sem nenhum conta skipped', () => {
  const txs: OfTransaction[] = [
    { id: '1', date: '2026-10-03', amount: 100, type: 'CREDIT', description: '', merchant: { name: 'Loja X' } },
    { id: '2', date: '2026-10-04', amount: 50, type: 'DEBIT', description: '', descriptionRaw: 'Raw desc' },
    { id: '3', date: '2026-10-05', amount: 30, type: 'CREDIT', description: '', category: 'Alimentação' },
    { id: '4', date: '2026-10-06', amount: 20, type: 'DEBIT' }, // sem nada
  ];
  const { rows, skipped } = toParsedRows(txs);
  assert.equal(rows.length, 3);
  assert.equal(skipped, 1);
  assert.equal(rows[0]!.description, 'Loja X');
  assert.equal(rows[1]!.description, 'Raw desc');
  assert.equal(rows[2]!.description, 'Alimentação');
});

test('toParsedRows: data inválida conta skipped sem lançar', () => {
  const txs: OfTransaction[] = [
    { id: '1', date: 'invalid-date', amount: 100, type: 'CREDIT', description: 'Teste' },
    { id: '2', date: '2026-10-03', amount: 50, type: 'DEBIT', description: 'Valido' },
  ];
  const { rows, skipped } = toParsedRows(txs);
  assert.equal(rows.length, 1);
  assert.equal(skipped, 1);
  assert.equal(rows[0]!.description, 'Valido');
});

test('toParsedRows: creditCardMetadata preenche installmentNo/installmentTotal e invoiceMonth via billMonths', () => {
  const txs: OfTransaction[] = [
    {
      id: '1',
      date: '2026-10-03',
      amount: 100,
      type: 'CREDIT',
      description: 'Compra parcelada',
      creditCardMetadata: { billId: 'bill_1', installmentNumber: 2, totalInstallments: 10 },
    },
    {
      id: '2',
      date: '2026-10-04',
      amount: 50,
      type: 'DEBIT',
      description: 'Sem parcela',
      creditCardMetadata: { billId: 'bill_2', installmentNumber: 1, totalInstallments: 1 },
    },
    {
      id: '3',
      date: '2026-10-05',
      amount: 30,
      type: 'CREDIT',
      description: 'Metadados incompletos',
      creditCardMetadata: { billId: 'bill_3', installmentNumber: 1, totalInstallments: null },
    },
  ];
  const billMonths = { bill_1: '2026-10', bill_2: '2026-10', bill_3: '2026-10' };
  const { rows } = toParsedRows(txs, { billMonths });
  assert.equal(rows.length, 3);
  assert.equal(rows[0]!.installmentNo, 2);
  assert.equal(rows[0]!.installmentTotal, 10);
  assert.equal(rows[0]!.invoiceMonth, '2026-10');
  assert.equal(rows[1]!.installmentNo, 1);
  assert.equal(rows[1]!.installmentTotal, 1);
  assert.equal(rows[1]!.invoiceMonth, '2026-10');
  assert.equal(rows[2]!.installmentNo, null);
  assert.equal(rows[2]!.installmentTotal, null);
  assert.equal(rows[2]!.invoiceMonth, '2026-10');
});

test('toParsedRows: redactPii: true mascara CPF na descrição', () => {
  const txs: OfTransaction[] = [
    { id: '1', date: '2026-10-03', amount: 100, type: 'CREDIT', description: 'PIX 123.456.789-00 Joao' },
  ];
  const { rows } = toParsedRows(txs, { redactPii: true });
  assert.equal(rows.length, 1);
  assert.ok(rows[0]!.description.includes('[CPF]'));
  assert.ok(!rows[0]!.description.includes('123.456.789-00'));
});

test('toParsedRows: amount não finito conta skipped', () => {
  const txs: OfTransaction[] = [
    { id: '1', date: '2026-10-03', amount: NaN, type: 'CREDIT', description: 'Invalido' },
    { id: '2', date: '2026-10-04', amount: Infinity, type: 'DEBIT', description: 'Invalido2' },
    { id: '3', date: '2026-10-05', amount: 100, type: 'CREDIT', description: 'Valido' },
  ];
  const { rows, skipped } = toParsedRows(txs);
  assert.equal(rows.length, 1);
  assert.equal(skipped, 2);
});

test('toParsedRows: amount zero conta skipped', () => {
  const txs: OfTransaction[] = [
    { id: '1', date: '2026-10-03', amount: 0, type: 'CREDIT', description: 'Zero' },
    { id: '2', date: '2026-10-04', amount: 0.001, type: 'DEBIT', description: 'Quase zero' }, // round vira 0
    { id: '3', date: '2026-10-05', amount: 100, type: 'CREDIT', description: 'Valido' },
  ];
  const { rows, skipped } = toParsedRows(txs);
  assert.equal(rows.length, 1);
  assert.equal(skipped, 2);
  assert.equal(rows[0]!.description, 'Valido');
});

test('toParsedRows: id vazio ou só espaços conta skipped', () => {
  const txs: OfTransaction[] = [
    { id: '', date: '2026-10-03', amount: 100, type: 'CREDIT', description: 'Sem id' },
    { id: '   ', date: '2026-10-04', amount: 50, type: 'DEBIT', description: 'Id espaços' },
    { id: 'valido', date: '2026-10-05', amount: 30, type: 'CREDIT', description: 'Valido' },
  ];
  const { rows, skipped } = toParsedRows(txs);
  assert.equal(rows.length, 1);
  assert.equal(skipped, 2);
  assert.equal(rows[0]!.description, 'Valido');
});

test('importRows: insere N linhas; segunda chamada com as mesmas linhas retorna inserted: 0 e duplicates: N', () => {
  const db = openDb(':memory:');
  const rows: ImportRow[] = [
    { postedAt: '2026-10-03', amountCents: 10000, description: 'Salario', fitid: 'of:pluggy:1' },
    { postedAt: '2026-10-04', amountCents: -5000, description: 'Compra', fitid: 'of:pluggy:2' },
  ];
  const r1 = importRows(db, rows, 'conta-teste', 'imported', { format: 'openfinance' });
  assert.equal(r1.inserted, 2);
  assert.equal(r1.duplicates, 0);
  assert.equal(r1.format, 'openfinance');

  const r2 = importRows(db, rows, 'conta-teste', 'imported', { format: 'openfinance' });
  assert.equal(r2.inserted, 0);
  assert.equal(r2.duplicates, 2);
  assert.equal(countTransactions(db), 2);
});

test('importRows com invoiceMonth por linha grava invoice_month diferente por transação', () => {
  const db = openDb(':memory:');
  const rows: ImportRow[] = [
    { postedAt: '2026-09-28', amountCents: -10000, description: 'Compra Set', fitid: 'of:pluggy:a', invoiceMonth: '2026-10' },
    { postedAt: '2026-10-05', amountCents: -5000, description: 'Compra Out', fitid: 'of:pluggy:b', invoiceMonth: '2026-10' },
    { postedAt: '2026-10-20', amountCents: -3000, description: 'Compra Nov', fitid: 'of:pluggy:c', invoiceMonth: '2026-11' },
  ];
  importRows(db, rows, 'cartao-teste', 'imported', { format: 'openfinance' });

  const stored = db.prepare('SELECT posted_at, invoice_month, description FROM transactions ORDER BY posted_at').all() as { posted_at: string; invoice_month: string | null; description: string }[];
  assert.equal(stored.length, 3);
  assert.equal(stored[0]!.invoice_month, '2026-10');
  assert.equal(stored[1]!.invoice_month, '2026-10');
  assert.equal(stored[2]!.invoice_month, '2026-11');
});

test('of_items: duas sessoes registram o mesmo item e cada uma ve so a propria conexao', () => {
  const db = openDb(':memory:');
  ensureOpenFinanceTables(db);
  const a = 'a'.repeat(64);
  const b = 'b'.repeat(64);

  const itemA = createItem(db, a, 'pluggy', 'item-compartilhado');
  const itemB = createItem(db, b, 'pluggy', 'item-compartilhado');
  assert.notEqual(itemA.id, itemB.id);
  assert.throws(() => createItem(db, a, 'pluggy', 'item-compartilhado'), /ja registrada/);

  assert.deepEqual(listItems(db, a).map((item) => item.id), [itemA.id]);
  assert.deepEqual(listItems(db, b).map((item) => item.id), [itemB.id]);
  assert.equal(getItem(db, itemA.id, b), null, 'o id interno de uma sessao nao abre a conexao da outra');

  assert.equal(deleteItemsForSession(db, a), 1);
  assert.deepEqual(listItems(db, a), []);
  assert.deepEqual(listItems(db, b).map((item) => item.id), [itemB.id]);
});