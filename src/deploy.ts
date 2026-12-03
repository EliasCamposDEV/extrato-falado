/**
 * Regra de subida do servidor, isolada para poder testar sem abrir porta.
 *
 * Sem APP_PASSWORD a API aceita qualquer um. Isso so e seguro se ela escuta em
 * loopback (uso local) ou se a demo publica deixa o extrato somente leitura.
 * Um container mal configurado com HOST=0.0.0.0 e sem senha abriria tudo.
 */
export function unsafeDeployReason(host: string, authEnabled: boolean, publicDemo: boolean): string | null {
  const loopback = host === '' || host === '127.0.0.1' || host === '::1' || host === 'localhost';
  if (loopback || authEnabled || publicDemo) return null;
  return 'APP_PASSWORD e obrigatorio quando HOST nao e loopback (ou defina PUBLIC_DEMO=1)';
}
