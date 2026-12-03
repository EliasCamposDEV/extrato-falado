/** Gate simples para ignorar respostas de requisições obsoletas. */
export function createRequestGate() {
  let current = 0;
  return {
    begin(): number {
      current += 1;
      return current;
    },
    isCurrent(id: number): boolean {
      return id === current;
    },
  };
}