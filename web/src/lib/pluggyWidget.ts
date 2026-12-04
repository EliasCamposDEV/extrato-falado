/**
 * Ponte para o widget do agregador de Open Finance. O token que chega aqui e
 * efemero e vive so nesta pagina: ele autoriza o widget a criar uma conexao,
 * entao nunca vai para storage, log ou URL.
 *
 * A UI pede "abra o widget do provedor X"; cada provedor novo vira um ramo de
 * `openConnectWidget`, no mesmo espirito do `OfProvider` do servidor.
 */

/** Versao fixa: o CDN nao publica URL estavel, entao subir de versao e revisao. */
const PLUGGY_SCRIPT = 'https://cdn.pluggy.ai/pluggy-connect/v2.8.2/pluggy-connect.js';

export interface ConnectWidgetHandlers {
  /** O agregador criou a conexao; o id e o `externalId` que o servidor registra. */
  onItem(itemId: string): void;
  onError(message: string): void;
  onClose(): void;
}

interface PluggyWidgetOptions {
  connectToken: string;
  /** Mostra o Pluggy Bank de teste na lista; so quando o servidor libera. */
  includeSandbox?: boolean;
  onSuccess?: (data: { item: { id: string } }) => void;
  onError?: (error: { message?: string }) => void;
  onClose?: () => void;
}

interface PluggyWidgetInstance {
  init(): void;
}

declare global {
  interface Window {
    PluggyConnect?: new (options: PluggyWidgetOptions) => PluggyWidgetInstance;
  }
}

let loading: Promise<void> | null = null;

/** Carrega o script sob demanda, uma vez por pagina; falha libera nova tentativa. */
function loadPluggy(): Promise<void> {
  if (window.PluggyConnect) return Promise.resolve();
  loading ??= new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = PLUGGY_SCRIPT;
    script.async = true;
    script.addEventListener('load', () => resolve(), { once: true });
    script.addEventListener(
      'error',
      () => {
        script.remove();
        loading = null;
        reject(new Error('não foi possível carregar o widget do banco'));
      },
      { once: true },
    );
    document.head.append(script);
  });
  return loading;
}

/**
 * Abre o widget numa conexao nova. Quem chama decide o que fazer com o id
 * entregue; fechar o widget e responsabilidade dele.
 */
export async function openConnectWidget(
  connect: { provider: string; token: string; includeSandbox?: boolean },
  handlers: ConnectWidgetHandlers,
): Promise<void> {
  if (connect.provider !== 'pluggy') {
    throw new Error(`conexão com ${connect.provider} não é suportada`);
  }
  await loadPluggy();
  const Widget = window.PluggyConnect;
  if (!Widget) throw new Error('widget do banco indisponível');
  new Widget({
    connectToken: connect.token,
    ...(connect.includeSandbox ? { includeSandbox: true } : {}),
    onSuccess: ({ item }) => handlers.onItem(item.id),
    onError: ({ message }) => handlers.onError(message || 'o banco não concluiu a conexão'),
    onClose: handlers.onClose,
  }).init();
}
