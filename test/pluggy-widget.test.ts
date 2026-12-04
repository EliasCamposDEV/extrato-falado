import test from 'node:test';
import assert from 'node:assert/strict';

/**
 * O widget da Pluggy e a unica parte do cliente que conversa com um terceiro, e
 * nao da para exercita-lo sem credenciais. O que da para travar aqui e o
 * contrato do carregador: script unico, retry depois de falha e mapeamento dos
 * callbacks. O DOM e falso e montado antes de importar o modulo.
 */

interface FakeListener {
  type: string;
  run: () => void;
}

class FakeScript {
  src = '';
  removed = false;
  private listeners: FakeListener[] = [];

  addEventListener(type: string, run: () => void): void {
    this.listeners.push({ type, run });
  }

  remove(): void {
    this.removed = true;
  }

  fire(type: 'load' | 'error'): void {
    for (const listener of this.listeners.filter((item) => item.type === type)) listener.run();
  }
}

interface CapturedOptions {
  connectToken: string;
  includeSandbox?: boolean;
  onSuccess?: (data: { item: { id: string } }) => void;
  onError?: (error: { message?: string }) => void;
  onClose?: () => void;
}

const scripts: FakeScript[] = [];
const widgets: CapturedOptions[] = [];
const fakeWindow: { PluggyConnect?: unknown } = {};

(globalThis as unknown as { document: unknown }).document = {
  createElement: (tag: string) => {
    assert.equal(tag, 'script');
    return new FakeScript();
  },
  head: {
    append: (element: FakeScript) => {
      scripts.push(element);
    },
  },
};
(globalThis as unknown as { window: unknown }).window = fakeWindow;

const { openConnectWidget } = await import('../web/src/lib/pluggyWidget.ts');

function handlers(seen: string[] = []) {
  return {
    seen,
    onItem: (id: string) => seen.push(`item:${id}`),
    onError: (message: string) => seen.push(`error:${message}`),
    onClose: () => seen.push('close'),
  };
}

function installWidget(): void {
  fakeWindow.PluggyConnect = class {
    constructor(options: CapturedOptions) {
      widgets.push(options);
    }

    init(): void {
      // o widget real abre o modal aqui; no teste basta a instancia ter chegado
    }
  };
}

test('widget: provedor desconhecido e recusado antes de carregar script', async () => {
  await assert.rejects(
    openConnectWidget({ provider: 'outro', token: 't' }, handlers()),
    /não é suportada/,
  );
  assert.equal(scripts.length, 0);
});

test('widget: falha no CDN pode ser tentada de novo', async () => {
  const first = openConnectWidget({ provider: 'pluggy', token: 't' }, handlers());
  assert.equal(scripts.length, 1);
  scripts[0]!.fire('error');
  await assert.rejects(first, /não foi possível carregar o widget do banco/);
  assert.equal(scripts[0]!.removed, true, 'o script que falhou sai do documento');

  // a promessa quebrada nao pode envenenar a proxima tentativa
  const second = openConnectWidget({ provider: 'pluggy', token: 't' }, handlers());
  assert.equal(scripts.length, 2);
  scripts[1]!.fire('error');
  await assert.rejects(second);
});

test('widget: duas aberturas simultaneas carregam o script uma vez e mapeiam callbacks', async () => {
  const seen: string[] = [];
  const a = openConnectWidget({ provider: 'pluggy', token: 'tok-1' }, handlers(seen));
  const b = openConnectWidget({ provider: 'pluggy', token: 'tok-2' }, handlers(seen));
  assert.equal(scripts.length, 3, 'o script e unico por pagina');

  installWidget();
  scripts[2]!.fire('load');
  await Promise.all([a, b]);

  assert.equal(widgets.length, 2);
  assert.equal(widgets[0]!.connectToken, 'tok-1');
  assert.equal(widgets[1]!.connectToken, 'tok-2');

  widgets[0]!.onSuccess?.({ item: { id: 'item-1' } });
  widgets[0]!.onError?.({});
  widgets[0]!.onClose?.();
  assert.deepEqual(seen, ['item:item-1', 'error:o banco não concluiu a conexão', 'close']);
});

test('widget: includeSandbox so vai ao widget quando o servidor libera', async () => {
  // o widget ja esta instalado do teste anterior, entao nao ha script novo aqui
  const semSandbox = openConnectWidget({ provider: 'pluggy', token: 'tok-a' }, handlers());
  const comSandbox = openConnectWidget(
    { provider: 'pluggy', token: 'tok-b', includeSandbox: true },
    handlers(),
  );
  await Promise.all([semSandbox, comSandbox]);

  const widgetSem = widgets.find((item) => item.connectToken === 'tok-a');
  const widgetCom = widgets.find((item) => item.connectToken === 'tok-b');
  assert.ok(widgetSem && widgetCom);
  assert.equal(widgetSem.includeSandbox, undefined, 'sem liberacao, a opcao nem e enviada');
  assert.equal(widgetCom.includeSandbox, true);
});
