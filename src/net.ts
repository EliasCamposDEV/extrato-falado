/**
 * De onde vem o IP do cliente quando ha proxy na frente.
 *
 * `X-Forwarded-For` nasce com o cliente e cada proxy acrescenta o IP de quem
 * falou com ele. A ponta esquerda e texto livre (o atacante escreve o que
 * quiser); a direita foi escrita pelo ultimo proxy. Por isso o numero de
 * proxies confiaveis precisa ser configurado: com N hops, o cliente e a
 * entrada N posicoes antes do fim. Sem proxy (0), o header e ignorado.
 */
export function parseTrustProxyHops(raw: string | undefined): number {
  const value = (raw ?? '').trim();
  if (value === '') return 1;
  const hops = Number(value);
  if (!Number.isInteger(hops) || hops < 0 || hops > 10) {
    throw new Error(`TRUST_PROXY_HOPS invalido: "${value}" (use um inteiro de 0 a 10; 1 atras de um proxy)`);
  }
  return hops;
}

/** IP do cliente a partir da cadeia de proxies; cai no socket quando nao da para confiar. */
export function clientIpFrom(forwarded: string | undefined, socketIp: string, hops: number): string {
  if (hops === 0) return socketIp;
  const chain = String(forwarded ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  return chain[chain.length - hops] ?? socketIp;
}
