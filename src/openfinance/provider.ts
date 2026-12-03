import type { OfAccount, OfTransaction } from '../ingest/openfinance.ts';
import { createPluggyProvider } from './pluggy.ts';

/**
 * O que o extrato precisa de um agregador de Open Finance. A interface existe
 * para que a rota nao saiba se fala com Pluggy, Belvo ou um falso de teste:
 * trocar de provedor vira um arquivo, nao uma reescrita do servidor.
 */
export interface OfProvider {
  readonly name: string;
  createConnectToken(clientUserId: string): Promise<{ token: string }>;
  listAccounts(externalItemId: string): Promise<OfAccount[]>;
  listTransactions(
    externalItemId: string,
    accountId: string,
    range?: { from?: string; to?: string },
  ): Promise<OfTransaction[]>;
  itemStatus(externalItemId: string): Promise<'pending' | 'ready' | 'error'>;
  deleteItem(externalItemId: string): Promise<void>;
}

/** Sem credenciais a integracao nao existe: as rotas respondem 501, nao 500. */
export function providerFromEnv(env: NodeJS.ProcessEnv): OfProvider | null {
  const clientId = env.PLUGGY_CLIENT_ID?.trim() ?? '';
  const clientSecret = env.PLUGGY_CLIENT_SECRET?.trim() ?? '';
  if (!clientId || !clientSecret) return null;
  return createPluggyProvider({
    clientId,
    clientSecret,
    baseUrl: env.PLUGGY_BASE_URL?.trim() || 'https://api.pluggy.ai',
  });
}
