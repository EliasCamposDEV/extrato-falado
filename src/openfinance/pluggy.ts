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

/** /v2/transactions pagina por cursor: `next` volta como `after` na proxima. */
interface PluggyCursorPage<T> {
  results?: T[];
  next?: string | null;
}

export function createPluggyProvider(config: PluggyConfig): OfProvider {
  let apiKey: string | null = null;
  let apiKeyExpires = 0;
  // nome do banco fica no conector do item, nao na conta; o cache evita repetir
  const connectorNames = new Map<string, string>();

  async function connectorName(itemId: string): Promise<string | null> {
    const cached = connectorNames.get(itemId);
    if (cached) return cached;
    try {
      const item = await json<{ connector?: { name?: string } }>(`/items/${encodeURIComponent(itemId)}`);
      const name = item.connector?.name?.trim();
      if (name) connectorNames.set(itemId, name);
      return name || null;
    } catch {
      // rotulo e conveniencia: banco lento ou erro aqui nao derruba a sincronizacao
      return null;
    }
  }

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
      const accounts = Array.isArray(body.results) ? body.results : [];
      const bankName = await connectorName(externalItemId);
      // banco, tipo e ultimos digitos: sem o conector o rotulo perdia o banco
      return bankName
        ? accounts.map((account) => ({ ...account, bankName: account.bankName ?? bankName }))
        : accounts;
    },

    async listTransactions(externalItemId, accountId, range = {}) {
      // o itemId nao entra na consulta da Pluggy, mas passa por parametro para
      // deixar claro de quem e a conta quando a interface tiver outro provedor
      void externalItemId;
      const collected: OfTransaction[] = [];
      let after: string | null = null;
      for (let i = 0; i < MAX_PAGES; i++) {
        // /v2 nao aceita page, pageSize, from nem to: filtra por dateFrom/dateTo
        // e pagina por cursor (o valor de next volta no parametro after)
        const query = new URLSearchParams({ accountId });
        if (range.from) query.set('dateFrom', range.from);
        if (range.to) query.set('dateTo', range.to);
        if (after) query.set('after', after);
        const body = await json<PluggyCursorPage<OfTransaction>>(`/v2/transactions?${query.toString()}`);
        const results = Array.isArray(body.results) ? body.results : [];
        collected.push(...results);
        after = body.next ?? null;
        if (!after || results.length === 0) return collected;
      }
      // teto de paginas: melhor falhar com mensagem do que varrer sem fim
      throw new OfProviderError('pluggy: paginacao de transacoes passou do teto de 20 paginas');
    },

    async itemStatus(externalItemId: string) {
      const body = await json<{ status?: string; connector?: { name?: string } }>(
        `/items/${encodeURIComponent(externalItemId)}`,
      );
      const connector = body.connector?.name?.trim();
      if (connector) connectorNames.set(externalItemId, connector);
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
