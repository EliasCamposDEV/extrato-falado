import type { OfAccount, OfTransaction } from '../ingest/openfinance.ts';
import type { OfProvider } from './provider.ts';

/**
 * ATENCAO: o contrato abaixo segue a documentacao publica do Pluggy v2 e NAO
 * foi exercitado contra a API real. Os testes usam um servidor falso. Confirme
 * os campos e o nome das rotas antes de usar em producao.
 *
 * O que importa para o resto do sistema: nada aqui decide formato de
 * lancamento; isso fica em `src/ingest/openfinance.ts`, que e testado.
 */

const AUTH_TTL_MS = 30 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 15_000;
const MAX_PAGES = 20;

export interface PluggyConfig {
  clientId: string;
  clientSecret: string;
  baseUrl: string;
}

/** Falha do agregador vira 502 na API, nao 400: o problema nao e do pedido. */
export class OfProviderError extends Error {}

interface PluggyPage<T> {
  results?: T[];
  page?: number;
  totalPages?: number;
}

export function createPluggyProvider(config: PluggyConfig): OfProvider {
  let apiKey: string | null = null;
  let apiKeyExpires = 0;

  async function safeFetch(url: string, init: RequestInit): Promise<Response> {
    try {
      return await fetch(url, init);
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'falha de rede';
      throw new OfProviderError(`pluggy: nao foi possivel falar com o agregador (${reason})`);
    }
  }

  async function authenticate(): Promise<string> {
    if (apiKey && Date.now() < apiKeyExpires) return apiKey;
    const response = await safeFetch(`${config.baseUrl}/auth`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ clientId: config.clientId, clientSecret: config.clientSecret }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) throw new OfProviderError(`pluggy: autenticacao falhou (HTTP ${response.status})`);
    const body = (await response.json()) as { apiKey?: string };
    if (!body.apiKey) throw new OfProviderError('pluggy: resposta de autenticacao sem apiKey');
    apiKey = body.apiKey;
    apiKeyExpires = Date.now() + AUTH_TTL_MS;
    return apiKey;
  }

  async function call(path: string, init: RequestInit = {}, retry = true): Promise<Response> {
    const key = await authenticate();
    const response = await safeFetch(`${config.baseUrl}${path}`, {
      ...init,
      headers: {
        'content-type': 'application/json',
        ...(init.headers ?? {}),
        'x-api-key': key,
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    // chave vencida antes do TTL previsto: refaz o login uma vez
    if (response.status === 401 && retry) {
      apiKey = null;
      apiKeyExpires = 0;
      return call(path, init, false);
    }
    return response;
  }

  async function json<T>(path: string, init: RequestInit = {}): Promise<T> {
    const response = await call(path, init);
    // A mensagem vai para o cliente: nao repete caminho nem id do item, senao o
    // id do agregador sairia numa resposta HTTP por esta porta.
    if (!response.ok) throw new OfProviderError(`pluggy: consulta ao agregador respondeu HTTP ${response.status}`);
    return (await response.json()) as T;
  }

  return {
    name: 'pluggy',

    async createConnectToken(clientUserId: string) {
      const body = await json<{ accessToken?: string }>('/connect_token', {
        method: 'POST',
        body: JSON.stringify({ options: { clientUserId } }),
      });
      if (!body.accessToken) throw new OfProviderError('pluggy: connect_token sem accessToken');
      return { token: body.accessToken };
    },

    async listAccounts(externalItemId: string) {
      const body = await json<PluggyPage<OfAccount>>(
        `/accounts?itemId=${encodeURIComponent(externalItemId)}`,
      );
      return Array.isArray(body.results) ? body.results : [];
    },

    async listTransactions(externalItemId, accountId, range = {}) {
      // o itemId nao entra na consulta da Pluggy, mas passa por parametro para
      // deixar claro de quem e a conta quando a interface tiver outro provedor
      void externalItemId;
      const collected: OfTransaction[] = [];
      let page = 1;
      for (let i = 0; i < MAX_PAGES; i++) {
        const query = new URLSearchParams({
          accountId,
          pageSize: '500',
          page: String(page),
        });
        if (range.from) query.set('from', range.from);
        if (range.to) query.set('to', range.to);
        const body = await json<PluggyPage<OfTransaction>>(`/v2/transactions?${query.toString()}`);
        const results = Array.isArray(body.results) ? body.results : [];
        collected.push(...results);
        const totalPages = Number(body.totalPages ?? 1);
        if (results.length === 0 || page >= totalPages) return collected;
        page += 1;
      }
      // teto de paginas: melhor falhar com mensagem do que varrer sem fim
      throw new OfProviderError('pluggy: paginacao de transacoes passou do teto de 20 paginas');
    },

    async itemStatus(externalItemId: string) {
      const body = await json<{ status?: string }>(`/items/${encodeURIComponent(externalItemId)}`);
      const status = (body.status ?? '').toUpperCase();
      if (status === 'UPDATED' || status === 'OUTDATED') return 'ready';
      if (status === 'LOGIN_ERROR') return 'error';
      return 'pending';
    },

    async deleteItem(externalItemId: string) {
      const response = await call(`/items/${encodeURIComponent(externalItemId)}`, { method: 'DELETE' });
      // 404 = ja nao existe no agregador; para nos, revogado
      if (!response.ok && response.status !== 404) {
        throw new OfProviderError(`pluggy: DELETE do item respondeu HTTP ${response.status}`);
      }
    },
  };
}
