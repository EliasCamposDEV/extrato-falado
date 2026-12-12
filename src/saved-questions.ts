import { randomUUID } from 'node:crypto';
import type { Db } from './db.ts';
import type { Scope } from './privacy.ts';

/** Pergunta frequente guardada pelo usuario para reuso num clique. */
export interface SavedQuestion {
  id: string;
  question: string;
  createdAt: string;
}

export const MAX_SAVED_QUESTION_LENGTH = 500;
export const SAVED_QUESTIONS_LIMIT = 50;

/** Erro de validacao de pergunta salva (a rota converte em HTTP 400). */
export class SavedQuestionError extends Error {}

/** `session_hash IS ?` compara NULL com NULL: sem sessao, so as globais. */
function scopeSql(scope: Scope): { sql: string; hash: string | null } {
  return { sql: 'session_hash IS ?', hash: scope.sessionHash ?? null };
}

function validateQuestion(question: unknown): string {
  if (typeof question !== 'string') throw new SavedQuestionError('pergunta obrigatoria');
  const trimmed = question.trim();
  if (!trimmed) throw new SavedQuestionError('pergunta obrigatoria');
  if (trimmed.length > MAX_SAVED_QUESTION_LENGTH) {
    throw new SavedQuestionError(`pergunta muito longa (max ${MAX_SAVED_QUESTION_LENGTH} caracteres)`);
  }
  return trimmed;
}

function rowToSavedQuestion(r: any): SavedQuestion {
  return {
    id: String(r.id),
    question: String(r.question),
    createdAt: String(r.created_at),
  };
}

/** Perguntas salvas da sessao, mais recentes primeiro. */
export function listSavedQuestions(db: Db, scope: Scope = {}): SavedQuestion[] {
  const scoped = scopeSql(scope);
  const rows = db.prepare(`SELECT id, question, created_at FROM saved_questions
    WHERE ${scoped.sql} ORDER BY created_at DESC, rowid DESC LIMIT ?`)
    .all(scoped.hash, SAVED_QUESTIONS_LIMIT) as any[];
  return rows.map(rowToSavedQuestion);
}

/** Pergunta salva identica (ja trimada) no mesmo escopo, se existir. */
export function findSavedQuestion(db: Db, question: string, scope: Scope = {}): SavedQuestion | null {
  const scoped = scopeSql(scope);
  const row = db.prepare(`SELECT id, question, created_at FROM saved_questions
    WHERE question = ? AND ${scoped.sql} ORDER BY created_at DESC, rowid DESC LIMIT 1`)
    .get(question.trim(), scoped.hash);
  return row ? rowToSavedQuestion(row) : null;
}

/**
 * Cria a pergunta salva. Question e validada (trim, 1..500); se ja existe
 * pergunta identica no mesmo escopo, devolve a existente em vez de duplicar.
 */
export function createSavedQuestion(db: Db, question: string, scope: Scope = {}): SavedQuestion {
  const clean = validateQuestion(question);
  const existing = findSavedQuestion(db, clean, scope);
  if (existing) return existing;
  const id = `saved-${randomUUID()}`;
  const createdAt = new Date().toISOString();
  db.prepare(`INSERT INTO saved_questions (id, question, session_hash, created_at) VALUES (?, ?, ?, ?)`)
    .run(id, clean, scope.sessionHash ?? null, createdAt);
  return { id, question: clean, createdAt };
}

/** Remove a pergunta salva se pertencer ao escopo. */
export function deleteSavedQuestion(db: Db, id: string, scope: Scope = {}): boolean {
  const scoped = scopeSql(scope);
  const res = db.prepare(`DELETE FROM saved_questions WHERE id = ? AND ${scoped.sql}`)
    .run(id, scoped.hash);
  return Number(res.changes ?? 0) > 0;
}
