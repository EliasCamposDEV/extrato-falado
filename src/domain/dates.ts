/** Limites de mês em ISO. Antes cada camada (planner, contexto, API) tinha a sua cópia. */

export const pad2 = (value: number) => String(value).padStart(2, '0');

export function monthBounds(year: number, month: number): { from: string; to: string } {
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return { from: `${year}-${pad2(month)}-01`, to: `${year}-${pad2(month)}-${pad2(lastDay)}` };
}

/** Valida data de calendario real por componentes UTC.
 *  Date.parse('2026-02-31T00:00:00Z') nao e NaN (normaliza para 03/03), entao conferimos
 *  se os componentes (ano, mes, dia) sobrevivem a ida e volta via Date.UTC. */
export function isValidIsoDate(iso: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() + 1 === month && date.getUTCDate() === day;
}

/** "aaaa-mm" -> primeiro e último dia do mês. */
export function monthFromIso(isoMonth: string): { from: string; to: string } {
  const [year, month] = isoMonth.split('-').map(Number);
  return monthBounds(year!, month!);
}

/** Desloca meses a partir de uma data ISO, em vez de a partir de "hoje". */
export function shiftMonth(iso: string, delta: number): { from: string; to: string } {
  const [year, month] = iso.split('-').map(Number);
  const shifted = new Date(Date.UTC(year!, month! - 1 + delta, 1));
  return monthBounds(shifted.getUTCFullYear(), shifted.getUTCMonth() + 1);
}
