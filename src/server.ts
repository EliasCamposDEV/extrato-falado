import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { openDb, countTransactions, countBySource, deleteImported, distinctAccounts, detectInternalTransfers, applyOverridesToTransactions, setOverrideCategory, bulkSetCategory, upsertBudget, deleteBudget, listCategoryRules, upsertCategoryRule, deleteCategoryRule, applyAllCategoryRules, markInternalTransfer, markRefund, transferCandidates, listSavingsGoals, createSavingsGoal, updateSavingsGoal, deleteSavingsGoal, sessionFilter, type Db } from './db.ts';
import { importExtrato, importPdf, importRows } from './ingest/import.ts';
import { accountLabel, toParsedRows } from './ingest/openfinance.ts';
import {
  createItem,
  ensureOpenFinanceTables,
  getItem,
  listItems,
  markItemSynced,
  revokeItem,
  setItemStatus,
  toPublicItem,
} from './openfinance/store.ts';
import { providerFromEnv, type OfProvider } from './openfinance/provider.ts';
import { OfProviderError } from './openfinance/pluggy.ts';
import { guessAccount } from './ingest/account.ts';
import { parseDateToISO } from './ingest/normalize.ts';
import { explainClassification } from './categorize/classify.ts';
import { compileSpec } from './query/compile.ts';
import { executeSpec } from './query/execute.ts';
import { renderAnswer } from './query/render.ts';
import { monthFromIso, shiftMonth } from './domain/dates.ts';
import { MAX_QUESTION_LENGTH, looksLikeInjection, sanitizeQuestion } from './domain/question.ts';
import { normalizeInvoiceMonth } from './domain/invoice.ts';
import { parseSpec, type QuerySpec } from './query/spec.ts';
import { applyEntityGuard } from './query/guard.ts';
import { isFollowUp, mergeFollowUp } from './query/context.ts';
import { heuristicPlanner, OutOfScopeError, type Planner } from './planner/fake.ts';
import { buildPlanner } from './planner/openai.ts';
import { loadEnvFile } from './env.ts';
import {
  newSessionId,
  hashSession,
  ensurePrivacyTables,
  recordConsent,
  currentConsent,
  revokeConsent,
  sessionData,
  deleteSessionData,
  deleteExpiredSessionData,
  clearAllUserData,
  type Consent,
  type Scope,
} from './privacy.ts';
import {
  anomalies,
  budgetsForPeriod,
  comparePeriods,
  digest,
  invoiceDetail,
  invoices,
  previousPeriod,
  summary,
  transactions,
  whatIf,
  type Period,
} from './stats.ts';
import { buildProofPdf, buildStatementCsv, buildStatementOfx, buildStatementPdf, type AskPayload, type StatementQueryOptions } from './export-pdf.ts';
import {
  createManualEntry,
  getManualEntry,
  listManualWithVirtual,
  manualSummary,
  updateManualEntry,
  deleteManualEntry,
  createRecurringTemplate,
  getRecurringTemplate,
  listRecurringTemplates,
  updateRecurringTemplate,
  deleteRecurringTemplate,
  virtualEntriesForPeriod,
  type ManualEntry,
  type RecurringTemplate,
} from './manual.ts';
import { unsafeDeployReason } from './deploy.ts';
import { clientIpFrom, parseTrustProxyHops } from './net.ts';
import {
  createSavedQuestion,
  deleteSavedQuestion,
  findSavedQuestion,
  listSavedQuestions,
  MAX_SAVED_QUESTION_LENGTH,
  SavedQuestionError,
} from './saved-questions.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
// Antes de qualquer configuracao abaixo: senha, modo demo, porta e hosts
// publicos precisam enxergar o .env (EXTRATO_ENV_FILE permite apontar outro).
loadEnvFile(process.env.EXTRATO_ENV_FILE || join(ROOT, '.env'));

// EXTRATO_DB aponta o banco para outro arquivo (testes de API usam um temporario)
const DB_PATH = process.env.EXTRATO_DB ?? join(ROOT, 'data', 'extrato.db');
const DIST = join(ROOT, 'web', 'dist');
const SAMPLE = join(ROOT, 'data', 'sample-extrato.csv');
// PORT=0 ou vazio cai no padrao: o vite faz proxy de /api para 8787, entao porta aleatoria quebraria a UI
const PORT = Number(process.env.PORT) || 8787;
// import carrega base64 (+33%) de um PDF de ate 8 MB; as demais rotas so
// recebem JSON pequeno (pergunta, spec, modo do reset)
const MAX_IMPORT_BODY = 12 * 1024 * 1024;
const MAX_JSON_BODY = 256 * 1024;
const MAX_ACCOUNT_LENGTH = 40;

/**
 * Senha opcional para deploy público. Localmente fica desligada (a API escuta
 * só em loopback); no container ela evita que qualquer visitante leia o extrato.
 * O navegador mostra o prompt nativo do HTTP Basic.
 */
const AUTH_USER = process.env.APP_USER?.trim() || 'extrato';
const AUTH_PASSWORD = process.env.APP_PASSWORD ?? '';
const AUTH_ENABLED = AUTH_PASSWORD.length > 0;
// Minimizacao opcional no proprio import: mascarar CPF/CNPJ/telefone. Na demo
// publica vale sempre; no uso local a pessoa decide (perde fidelidade do texto).
const REDACT_PII = process.env.REDACT_PII === '1';

// Quantos proxies existem na frente (1 no Render, 0 em uso local). Define qual
// entrada do X-Forwarded-For e confiavel; ver src/net.ts. Validado no boot.
let TRUST_PROXY_HOPS = 1;

function safeEqual(a: string, b: string): boolean {
  // hash antes de comparar: timingSafeEqual exige o mesmo tamanho
  const left = createHash('sha256').update(a).digest();
  const right = createHash('sha256').update(b).digest();
  return timingSafeEqual(left, right);
}

function authorized(req: IncomingMessage): boolean {
  if (!AUTH_ENABLED) return true;
  const header = req.headers.authorization ?? '';
  if (!header.startsWith('Basic ')) return false;
  const decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
  const colon = decoded.indexOf(':');
  if (colon < 0) return false;
  return safeEqual(decoded.slice(0, colon), AUTH_USER) && safeEqual(decoded.slice(colon + 1), AUTH_PASSWORD);
}

function cookieValue(req: IncomingMessage, name: string): string {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const index = part.indexOf('=');
    if (index > 0 && part.slice(0, index).trim() === name) {
      try {
        return decodeURIComponent(part.slice(index + 1).trim());
      } catch {
        return '';
      }
    }
  }
  return '';
}

function appendCookie(res: ServerResponse, cookie: string): void {
  const current = res.getHeader('set-cookie');
  if (!current) res.setHeader('set-cookie', cookie);
  else if (Array.isArray(current)) res.setHeader('set-cookie', [...current, cookie]);
  else res.setHeader('set-cookie', [String(current), cookie]);
}

function secureRequest(req: IncomingMessage): boolean {
  // socket cifrado vale sempre; o header so vale quando ha proxy confiavel na frente
  if ((req.socket as { encrypted?: boolean }).encrypted) return true;
  if (TRUST_PROXY_HOPS === 0) return false;
  const proto = String(req.headers['x-forwarded-proto'] ?? '').toLowerCase();
  // proxies podem encadear varios valores; o que importa e o ultimo (o nosso proxy)
  const parts = proto.split(',').map((p) => p.trim()).filter(Boolean);
  return parts.length > 0 && parts[parts.length - 1] === 'https';
}

/** Sessao anonima: o valor bruto fica so no cookie; no banco guarda-se o hash. */
function sessionScope(req: IncomingMessage, res: ServerResponse): Scope {
  // Em HTTPS o cookie usa o prefixo __Host-: o navegador recusa que outro
  // subdominio defina esse nome, o que fecha a fixacao de sessao por cookie toss.
  const secure = secureRequest(req);
  const name = secure ? HOST_COOKIE : SESSION_COOKIE;
  const existing = cookieValue(req, name);
  const hadSession = /^[a-f0-9]{48}$/.test(existing);
  const sid = hadSession ? existing : newSessionId();
  if (!hadSession) {
    appendCookie(res, `${name}=${sid}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_MAX_AGE}${secure ? '; Secure' : ''}`);
  }
  // Fora da demo, a primeira visita ainda nao trouxe cookie: vale o escopo da
  // instalacao (dados antigos sem hash) e a partir da proxima requisicao o
  // navegador passa a isolar o que sincroniza. Na demo sempre ha sessao.
  if (!PUBLIC_DEMO && !hadSession) return {};
  return { sessionHash: hashSession(sid) };
}

/** IP do cliente: o header so vale quando TRUST_PROXY_HOPS diz quantos proxies existem. */
function clientIp(req: IncomingMessage): string {
  const forwarded = req.headers['x-forwarded-for'] as string | undefined;
  return clientIpFrom(forwarded, String(req.socket.remoteAddress ?? ''), TRUST_PROXY_HOPS);
}

const rateBuckets = new Map<string, { count: number; reset: number }>();
let lastRetentionCleanup = 0;

// teto de memoria: cada balde vive 60 s, entao o mapa so cresce de verdade sob
// ataque; o teto evita crescer sem limite, sem zerar os contadores dos outros.
const MAX_RATE_BUCKETS = 20_000;

/** Remove baldes vencidos antes de criar um novo; o mapa fica limitado ao minuto corrente. */
function pruneRateBuckets(now: number): void {
  for (const [key, bucket] of rateBuckets) {
    if (bucket.reset <= now) rateBuckets.delete(key);
  }
  if (rateBuckets.size < MAX_RATE_BUCKETS) return;
  // Ataque com muitas chaves vivas ao mesmo tempo: limpar reinicia os contadores,
  // mas mantem o processo vivo e sem crescimento ilimitado.
  console.warn(`[lgpd] baldes de rate limit no teto (${rateBuckets.size}): reiniciando contadores`);
  rateBuckets.clear();
}

/** Limite em memoria, sem dado pessoal: a chave e o hash da sessao. */
function rateAllowed(key: string, limit: number): boolean {
  const now = Date.now();
  const current = rateBuckets.get(key);
  if (!current || current.reset <= now) {
    if (rateBuckets.size >= MAX_RATE_BUCKETS) pruneRateBuckets(now);
    rateBuckets.set(key, { count: 1, reset: now + 60_000 });
    return true;
  }
  if (current.count >= limit) return false;
  current.count += 1;
  return true;
}

/** Escrita que trata dados do titular so com consentimento registrado. */
function needsConsent(method: string | undefined, pathname: string): boolean {
  if (method === 'POST') {
    return ['/api/import', '/api/manual', '/api/recurring', '/api/category-rules', '/api/transactions/bulk-category', '/api/budgets', '/api/savings-goals'].includes(pathname);
  }
  if (pathname === '/api/budgets') return method === 'DELETE';
  return (method === 'PUT' || method === 'PATCH' || method === 'DELETE')
    && /^\/api\/(manual|recurring|category-rules|savings-goals)\/[^/]+$/.test(pathname);
}

// POST tambem serve leitura (consulta e PDFs de prova); o resto que nao e GET
// grava no banco. Na demo so os dados da propria sessao podem ser gravados.
const READ_ONLY_POST = new Set(['/api/ask', '/api/export/proof', '/api/spec-check', '/api/what-if']);

function isMutation(method: string | undefined, pathname: string): boolean {
  if (!method || method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return false;
  return !READ_ONLY_POST.has(pathname);
}

// na demo publica o visitante escreve nos manuais e exerce seus direitos
function isDemoManualMutation(method: string | undefined, pathname: string): boolean {
  if (method === 'POST') return pathname === '/api/manual' || pathname === '/api/consent';
  if (method === 'DELETE') return pathname === '/api/consent' || pathname === '/api/me' || /^\/api\/manual\/[^/]+$/.test(pathname);
  return (method === 'PUT' || method === 'PATCH') && /^\/api\/manual\/[^/]+$/.test(pathname);
}
const SECURITY_HEADERS = {
  // O widget do agregador carrega o script do CDN da Pluggy, abre o formulario
  // do banco num iframe do connect e fala com a API do agregador. Sao esses
  // tres dominios exatos; o resto da politica continua 'self'.
  'content-security-policy':
    "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' https://cdn.pluggy.ai; font-src 'self' data:; connect-src 'self' https://api.pluggy.ai; frame-src https://connect.pluggy.ai",
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
};

/** Erro com status HTTP proprio: evita transformar tudo em 400. */
class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function hostnameOf(value: string): string | null {
  try {
    return new URL(value.includes('://') ? value : `http://${value}`).hostname.toLowerCase();
  } catch {
    return null;
  }
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

/**
 * Domínios públicos aceitos além do loopback (deploy atrás do proxy: o Host
 * chega como `app.onrender.com`). Vazio = só loopback, como no uso local.
 */
const PUBLIC_HOSTS = new Set(
  (process.env.PUBLIC_HOSTS ?? '').split(',')
    .map((host) => host.trim().toLowerCase())
    .filter(Boolean),
);

/** Host/Origin de loopback: `localhost:5173`, `127.0.0.1:8787`, `[::1]:1`. */
function allowedHost(value: string): boolean {
  const hostname = hostnameOf(value);
  if (!hostname) return false;
  const bare = hostname.replace(/^\[|\]$/g, '');
  return LOOPBACK_HOSTS.has(bare) || bare.endsWith('.localhost') || PUBLIC_HOSTS.has(bare);
}

/**
 * Demo publica = PUBLIC_DEMO=1. Nela, cada navegador recebe uma sessao opaca,
 * ve so seus proprios lancamentos manuais e nao pode alterar o extrato; fora
 * dela (dev/testes) o comportamento atual continua intacto.
 */
const PUBLIC_DEMO = (process.env.PUBLIC_DEMO ?? '').trim() === '1';
/**
 * Mostra os conectores de sandbox (Pluggy Bank) no widget. E teste local: em
 * producao a lista deve ter so banco de verdade, entao o padrao e desligado.
 */
const INCLUDE_SANDBOX_CONNECTORS = /^(1|true)$/i.test((process.env.PLUGGY_INCLUDE_SANDBOX ?? '').trim());
const SESSION_COOKIE = 'extrato_sid';
// Prefixo __Host- exige Secure e Path=/ e proibe Domain: impede cookie toss.
const HOST_COOKIE = '__Host-extrato_sid';
const SESSION_MAX_AGE = 30 * 24 * 60 * 60;
const RETENTION_DAYS = Math.max(1, Number(process.env.RETENTION_DAYS ?? 30) || 30);
const EPHEMERAL = process.env.DATA_PERSISTENT === 'true'
  ? false
  : DB_PATH.startsWith('/data') || Boolean(process.env.RENDER);

// `node src/server.ts` sobe o servidor; importado por um teste, apenas exporta
// o handler (nada de porta aberta).
const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
// Em container o proxy precisa alcançar: HOST=0.0.0.0. Local continua loopback.
const HOST = process.env.HOST || '127.0.0.1';

// Antes de abrir o banco: configuracao insegura recusa subir e nao cria arquivo.
if (isMain) {
  try {
    TRUST_PROXY_HOPS = parseTrustProxyHops(process.env.TRUST_PROXY_HOPS);
  } catch (error) {
    console.error(`recusando subir: ${error instanceof Error ? error.message : error}`);
    process.exit(1);
  }
  const reason = unsafeDeployReason(HOST, AUTH_ENABLED, PUBLIC_DEMO);
  if (reason) {
    console.error(`recusando subir: ${reason}`);
    process.exit(1);
  }
}

const planner: Planner = buildPlanner();
const db: Db = openDb(DB_PATH);
ensurePrivacyTables(db);
ensureOpenFinanceTables(db);

/**
 * Provedor de Open Finance: avaliado uma vez, na primeira rota que precisa
 * dele. Sem credenciais devolve null e a rota responde 501 em vez de 500.
 */
let ofProviderCache: OfProvider | null | undefined;
function openFinanceProvider(): OfProvider | null {
  if (ofProviderCache === undefined) ofProviderCache = providerFromEnv(process.env);
  return ofProviderCache;
}

function openFinanceUnconfigured(): HttpError {
  // mensagem de tela: sem nome de variavel de ambiente e com acento, ao
  // contrario das mensagens internas de log
  return new HttpError(501, 'Open Finance não está disponível: a conexão com o banco não foi configurada neste servidor.');
}

/** id da rota: `decodeURIComponent` de lixo lanca URIError e viraria 400 feio. */
function itemIdFrom(match: RegExpMatchArray): string {
  try {
    return decodeURIComponent(match[1] ?? '');
  } catch {
    throw new HttpError(400, 'id de conexao invalido');
  }
}

/**
 * `llm` e autorizacao separada: na demo publica, nenhuma pergunta vai a um
 * provedor externo sem o registro dessa opcao no consentimento da sessao.
 */
function plannerFor(scope: Scope): Planner {
  if (!PUBLIC_DEMO) return planner;
  return currentConsent(db, scope.sessionHash ?? '')?.llm === true ? planner : heuristicPlanner;
}

if (countTransactions(db) === 0) {
  try {
    const result = importExtrato(db, readFileSync(SAMPLE, 'utf8'), 'principal', 'sample');
    console.log(`seed: ${result.inserted} lancamentos de exemplo importados`);
  } catch (error) {
    // a amostra vai junto do deploy; se o arquivo faltar, a demo abre vazia
    // em vez de derrubar o handler inteiro
    console.warn(`seed indisponivel em ${SAMPLE}:`, error instanceof Error ? error.message : error);
  }
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
};

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(data),
    'cache-control': 'no-store',
  });
  res.end(data);
}

async function readJson(req: IncomingMessage, maxBytes = MAX_JSON_BODY): Promise<Record<string, unknown>> {
  const type = String(req.headers['content-type'] ?? '').toLowerCase();
  // POST de site externo nao consegue mandar application/json sem passar por
  // preflight: exigir o tipo tambem fecha a porta do formulario cross-site
  if (!type.startsWith('application/json')) {
    throw new HttpError(415, 'envie o corpo como application/json');
  }

  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > maxBytes) throw new HttpError(413, `corpo da requisicao maior que ${Math.round(maxBytes / 1024)} KB`);
    chunks.push(chunk as Buffer);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text.trim()) return {};
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new Error('JSON invalido no corpo da requisicao');
  }
}

function currentMonth(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function addDays(iso: string, delta: number): string {
  const date = new Date(`${iso}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + delta);
  return date.toISOString().slice(0, 10);
}

function validMonth(value: string): boolean {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
}

function periodFromQuery(url: URL): Period {
  const from = url.searchParams.get('from');
  const to = url.searchParams.get('to');
  if (!from && !to) {
    const month = url.searchParams.get('month') ?? currentMonth();
    if (!validMonth(month)) throw new HttpError(400, 'mes invalido (use YYYY-MM)');
    return monthFromIso(month);
  }

  const start = from ? parseDateToISO(from) : '0000-01-01';
  const end = to ? parseDateToISO(to) : '9999-12-31';
  if (start > end) throw new Error('periodo invertido: "de" precisa vir antes de "ate"');
  return { from: start, to: end };
}

function statementExportOptions(url: URL, scope: Scope): StatementQueryOptions {
  const source = url.searchParams.get('source') ?? undefined;
  const account = url.searchParams.get('account') ?? undefined;
  // so aplica periodo quando a tela mandou um recorte: sem isso, cobre tudo
  const hasPeriod = Boolean(url.searchParams.get('from') || url.searchParams.get('to') || url.searchParams.get('month'));
  const period = hasPeriod ? periodFromQuery(url) : null;
  return {
    source: source && source !== 'all' ? source : undefined,
    account,
    includeInternal: url.searchParams.get('includeInternal') === '1',
    includeManual: url.searchParams.get('includeManual') === '1',
    scope,
    from: period?.from,
    to: period?.to,
  };
}

/** Painéis de comparação/orçamento precisam de início e fim explícitos. */
function strictPeriod(url: URL): Period {
  const from = url.searchParams.get('from');
  const to = url.searchParams.get('to');
  if (!from || !to) throw new HttpError(400, 'informe "de" e "ate" juntos');
  const start = parseDateToISO(from);
  const end = parseDateToISO(to);
  if (start > end) throw new Error('periodo invertido: "de" precisa vir antes de "ate"');
  return { from: start, to: end };
}

function monthOrPeriodFromQuery(url: URL): Period {
  const from = url.searchParams.get('from');
  const to = url.searchParams.get('to');
  if (!from && !to) {
    const month = url.searchParams.get('month') ?? currentMonth();
    if (!validMonth(month)) throw new HttpError(400, 'mes invalido (use YYYY-MM)');
    return monthFromIso(month);
  }
  return strictPeriod(url);
}

/** `invoice=2026-10` (ou `outubro de 2026`) → "2026-10"; inválido é erro 400. */
function invoiceMonthParam(url: URL): string | undefined {
  const raw = url.searchParams.get('invoice');
  if (!raw) return undefined;
  const month = normalizeInvoiceMonth(raw);
  if (!month) throw new HttpError(400, 'fatura invalida (use YYYY-MM)');
  return month;
}

function compareScope(url: URL): { period: Period; previous: Period } {  if (url.searchParams.get('from') || url.searchParams.get('to')) {
    const period = strictPeriod(url);
    return { period, previous: previousPeriod(period) };
  }
  const month = url.searchParams.get('month') ?? currentMonth();
  if (!validMonth(month)) throw new HttpError(400, 'mes invalido (use YYYY-MM)');
  // mês compara com o mês fechado anterior, não com "30 dias antes"
  return { period: monthFromIso(month), previous: monthFromIso(shiftMonth(month, -1).from.slice(0, 7)) };
}

/** Fonte da tela: so "sample" e "imported" viram filtro de spec; "all" e ausencia nao filtram. */
function askSource(body: Record<string, unknown>): 'sample' | 'imported' | undefined {
  const raw = body.source;
  if (raw === undefined || raw === null || raw === '' || raw === 'all') return undefined;
  if (raw === 'sample' || raw === 'imported') return raw;
  throw new HttpError(400, 'source deve ser "sample", "imported" ou "all"');
}

async function answerQuestion(body: Record<string, unknown>, scope: Scope): Promise<AskPayload> {
  // valida antes de chamar o planner: fonte invalida nao gasta chamada externa
  const source = askSource(body);
  const rawQuestion = typeof body.question === 'string' ? body.question : '';
  if (rawQuestion.trim().length > MAX_QUESTION_LENGTH) throw new Error('pergunta longa demais (max 300 caracteres)');
  const question = sanitizeQuestion(rawQuestion);
  if (!question) throw new Error('envie {"question": "..."}');
  if (looksLikeInjection(question)) throw new Error('pergunta bloqueada por seguranca');

  const started = performance.now();

  // A folha de prova reenvia a spec exibida: o PDF tem que provar o numero que
  // estava na tela, nao o que o modelo responderia de novo.
  const pinned = body.spec !== undefined && body.spec !== null ? parseSpec(body.spec) : null;
  const followUp = !pinned && isFollowUp(question) && typeof body.context === 'object' && body.context !== null;

  const today = new Date().toISOString().slice(0, 10);
  // período escolhido na tela já é filtro: "quanto gastei" deixa de ser pergunta sem recorte
  const hasRange = Boolean(
    (typeof body.from === 'string' && body.from) || (typeof body.to === 'string' && body.to),
  );

  let planned: QuerySpec;
  let usedPlanner: string;
  if (pinned) {
    planned = pinned;
    usedPlanner = 'spec da consulta (sem replanejamento)';
  } else if (followUp) {
    // o complemento ("e no mes anterior?") e curto e depende do anterior:
    // o heuristico entende periodo/categoria sem deixar o modelo adivinhar.
    planned = await heuristicPlanner.plan({ question, today, allowEmpty: true });
    usedPlanner = `${heuristicPlanner.name} · continuação`;
  } else {
    const activePlanner = plannerFor(scope);
    try {
      planned = await activePlanner.plan({ question, today });
    } catch (error) {
      if (!hasRange || !(error instanceof OutOfScopeError)) throw error;
      planned = await activePlanner.plan({ question, today, allowEmpty: true });
    }
    usedPlanner = activePlanner.name;
  }

  // "e em setembro?" / "e no mes anterior?" continuam a consulta anterior
  let spec = followUp ? mergeFollowUp(parseSpec(body.context), planned, question) : planned;

  if (source) spec.filters.source = source;
  if (typeof body.account === 'string' && body.account) spec.filters.account = body.account;
  if (typeof body.invoice === 'string' && body.invoice) {
    const invoice = normalizeInvoiceMonth(body.invoice);
    if (!invoice) throw new Error('fatura invalida: use o mes no formato aaaa-mm');
    spec.filters.invoice = invoice;
  }
  if (typeof body.includeInternal === 'boolean') spec.filters.includeInternal = body.includeInternal;

  // período livre escolhido na tela manda no recorte da pergunta (a spec fixada, da folha de prova, não é tocada)
  if (!pinned && (typeof body.from === 'string' || typeof body.to === 'string')) {
    const from = typeof body.from === 'string' && body.from ? parseDateToISO(body.from) : undefined;
    const to = typeof body.to === 'string' && body.to ? parseDateToISO(body.to) : undefined;
    if (from) spec.filters.from = from;
    if (to) spec.filters.to = to;
    if (spec.filters.from && spec.filters.to && spec.filters.from > spec.filters.to) {
      throw new Error('periodo invertido: "de" precisa vir antes de "ate"');
    }
  }

  const guarded = applyEntityGuard(db, spec, question, scope);
  spec = guarded.spec;

  const { sql, params } = compileSpec(spec, scope);
  const outcome = executeSpec(db, spec, scope);
  const elapsed = Math.round(performance.now() - started);

  return {
    question,
    spec,
    sql,
    params,
    outcome,
    answer: renderAnswer(spec, outcome),
    ms: elapsed,
    planner: usedPlanner,
    followUp,
    guard: guarded.matched,
  };
}

async function serveStatic(pathname: string, res: ServerResponse): Promise<void> {
  const relative = normalize(decodeURIComponent(pathname)).replace(/^[\\/]+/, '');
  const file = join(DIST, relative);
  if (file !== DIST && !file.startsWith(DIST + sep)) {
    res.writeHead(403).end('forbidden');
    return;
  }

  const candidates = relative === '' ? [join(DIST, 'index.html')] : [file, join(DIST, 'index.html')];
  for (const candidate of candidates) {
    try {
      const info = await stat(candidate);
      if (!info.isFile()) continue;
      const body = await readFile(candidate);
      res.writeHead(200, {
        'content-type': MIME[extname(candidate).toLowerCase()] ?? 'application/octet-stream',
        'content-length': body.length,
        'cache-control': extname(candidate) === '.html' ? 'no-cache' : 'public, max-age=31536000, immutable',
      });
      res.end(body);
      return;
    } catch {
      // tenta o proximo candidato
    }
  }

  res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
  res.end('UI nao construida. Rode `npm run build` ou use `npm run dev`.');
}

/**
 * Handler HTTP usado pelo servidor local (`npm start`) e pelo container de
 * deploy. Nao sobe porta sozinho: quem decide e o bloco de main no fim do arquivo.
 */
export async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value);

  try {
    // DNS rebinding: um site externo que resolve para 127.0.0.1 chega aqui com
    // o Host do dominio dele. A API so atende loopback (ou o dominio declarado
    // em PUBLIC_HOSTS, quando roda atras do proxy do deploy).
    if (req.headers.host && !allowedHost(req.headers.host)) {
      throw new HttpError(403, 'host nao permitido: a API so atende loopback');
    }
    if (req.method === 'POST' && req.headers.origin !== undefined && !allowedHost(req.headers.origin)) {
      throw new HttpError(403, 'origem nao permitida');
    }

    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);

    const scope = sessionScope(req, res);
    // retencao roda no maximo uma vez por hora por processo, sem dados pessoais em log
    if (Date.now() - lastRetentionCleanup > 3_600_000) {
      lastRetentionCleanup = Date.now();
      const expired = deleteExpiredSessionData(db, RETENTION_DAYS);
      if (expired > 0) console.log(`[lgpd] retencao: ${expired} registro(s) de sessao descartado(s)`);
    }
    if (PUBLIC_DEMO) {
      const key = scope.sessionHash ?? '';
      const ip = clientIp(req);
      if (!rateAllowed(`req:${key}`, 120)) throw new HttpError(429, 'muitas requisições: aguarde um minuto');
      // bucket por IP: trocar de cookie nao zera o limite
      if (ip && !rateAllowed(`ip:${ip}`, 300)) throw new HttpError(429, 'muitas requisições: aguarde um minuto');
      if (url.pathname === '/api/ask' && req.method === 'POST' && !rateAllowed(`ask:${key}`, 30)) {
        throw new HttpError(429, 'muitas consultas: aguarde um minuto');
      }
      if (url.pathname === '/api/import' && req.method === 'POST' && !rateAllowed(`import:${key}`, 10)) {
        console.log(`[lgpd] limite de importacoes atingido para uma sessao`);
        throw new HttpError(429, 'muitas importações: aguarde um minuto');
      }
    }

    // demo publica: ninguem importa/edita o extrato. So os dados da propria
    // sessao (lancamentos manuais, consentimento) podem ser gravados.
    if (PUBLIC_DEMO && isMutation(req.method, url.pathname) && !isDemoManualMutation(req.method, url.pathname)) {
      throw new HttpError(403, 'demo: importar e editar o extrato nao estao disponiveis; lancamentos manuais estao abertos');
    }

    if (PUBLIC_DEMO && needsConsent(req.method, url.pathname) && !currentConsent(db, scope.sessionHash ?? '')) {
      throw new HttpError(403, 'aceite o aviso de privacidade antes de registrar dados (veja /privacidade.html)');
    }

    // health fica aberto para o health check da plataforma (e sem detalhes
    // quando há senha); todo o resto exige a credencial
    if (!authorized(req) && url.pathname !== '/api/health') {
      res.setHeader('www-authenticate', 'Basic realm="extrato", charset="UTF-8"');
      res.writeHead(401, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
      res.end('autenticacao necessaria');
      return;
    }

    if (url.pathname === '/api/health') {
      const limits = { maxUploadBytes: null };
      const access = { readOnly: PUBLIC_DEMO, publicDemo: PUBLIC_DEMO };
      const base = { ok: true, ephemeral: EPHEMERAL, limits, ...access };
      // demo publica nao revela contagens, contas nem fontes para quem so le
      if (AUTH_ENABLED || PUBLIC_DEMO) return sendJson(res, 200, base);
      return sendJson(res, 200, { ...base, planner: planner.name, transactions: countTransactions(db, scope), sources: countBySource(db, scope), accounts: distinctAccounts(db, scope) });
    }

    // ---- Privacidade: consentimento, direitos do titular e retencao ----
    if (url.pathname === '/api/consent' && req.method === 'GET') {
      return sendJson(res, 200, {
        required: PUBLIC_DEMO,
        privacyUrl: '/privacidade.html',
        retentionDays: RETENTION_DAYS,
        consent: PUBLIC_DEMO ? currentConsent(db, scope.sessionHash ?? '') : null,
      });
    }

    if (url.pathname === '/api/consent' && req.method === 'POST') {
      const body = await readJson(req);
      if (body.privacy !== true || body.over18 !== true || body.shareNotice !== true) {
        throw new HttpError(400, 'marque o aviso de privacidade, a idade e o aviso de compartilhamento');
      }
      if (typeof body.llm !== 'boolean') throw new HttpError(400, 'informe se autoriza o envio da pergunta a um modelo externo');
      const consent: Consent = recordConsent(db, scope.sessionHash ?? '', {
        privacy: true,
        over18: true,
        shareNotice: true,
        llm: body.llm,
      });
      console.log('[lgpd] consentimento registrado para uma sessao');
      return sendJson(res, 201, { ok: true, consent });
    }

    if (url.pathname === '/api/consent' && req.method === 'DELETE') {
      const revoked = revokeConsent(db, scope.sessionHash ?? '');
      console.log('[lgpd] consentimento retirado para uma sessao');
      return sendJson(res, 200, { ok: true, revoked });
    }

    if (url.pathname === '/api/me' && (req.method === 'GET' || req.method === 'DELETE')) {
      const hash = scope.sessionHash ?? '';
      if (req.method === 'GET') return sendJson(res, 200, sessionData(db, hash));
      const removed = deleteSessionData(db, hash);
      console.log('[lgpd] dados de uma sessao excluidos a pedido do titular');
      return sendJson(res, 200, { ok: true, removed });
    }

    if (url.pathname === '/api/summary' && req.method === 'GET') {
      const source = url.searchParams.get('source') ?? undefined;
      const account = url.searchParams.get('account') ?? undefined;
      const includeInternal = url.searchParams.get('includeInternal') === '1';
      const includeManual = url.searchParams.get('includeManual') === '1';
      return sendJson(res, 200, summary(db, periodFromQuery(url), planner.name, source && source !== 'all' ? source : undefined, account, includeInternal, invoiceMonthParam(url), includeManual, scope));
    }

    if (url.pathname === '/api/what-if' && req.method === 'POST') {
      const body = await readJson(req);

      const category = typeof body.category === 'string' ? body.category : '';
      if (!category || category.trim().length === 0) throw new HttpError(400, 'categoria obrigatoria');
      if (category.length > 60) throw new HttpError(400, 'categoria muito longa');

      const cutPct = body.cutPct;
      if (typeof cutPct !== 'number' || !Number.isFinite(cutPct) || cutPct <= 0 || cutPct > 100) {
        throw new HttpError(400, 'cutPct deve ser numero com 0 < cutPct <= 100');
      }

      const month = typeof body.month === 'string' ? body.month : '';
      const from = typeof body.from === 'string' ? body.from : '';
      const to = typeof body.to === 'string' ? body.to : '';

      let period: Period;
      if (month && validMonth(month)) {
        period = monthFromIso(month);
      } else if (from || to) {
        const target = new URL('http://localhost/');
        if (from) target.searchParams.set('from', from);
        if (to) target.searchParams.set('to', to);
        period = periodFromQuery(target);
      } else {
        period = monthFromIso(currentMonth());
      }

      const source = typeof body.source === 'string' ? body.source : undefined;
      const account = typeof body.account === 'string' && body.account ? body.account : undefined;
      return sendJson(res, 200, whatIf(
        db,
        period,
        { category, cutPct },
        {
          source: source && source !== 'all' ? source : undefined,
          account,
          includeInternal: body.includeInternal === true,
          includeManual: body.includeManual === true,
        },
        scope,
      ));
    }

    if (url.pathname === '/api/invoices' && req.method === 'GET') {
      const source = url.searchParams.get('source') ?? undefined;
      const account = url.searchParams.get('account') ?? undefined;
      return sendJson(res, 200, {
        items: invoices(db, source && source !== 'all' ? source : undefined, account ?? undefined, scope),
      });
    }

    if (url.pathname === '/api/transfers/candidates' && req.method === 'GET') {
      return sendJson(res, 200, { items: transferCandidates(db, scope) });
    }

    const invoiceDetailMatch = url.pathname.match(/^\/api\/invoices\/([^/]+)$/);
    if (invoiceDetailMatch && req.method === 'GET') {
      const raw = decodeURIComponent(invoiceDetailMatch[1] ?? '');
      const month = normalizeInvoiceMonth(raw);
      if (!month) throw new HttpError(400, 'mes da fatura invalido (use YYYY-MM)');
      const source = url.searchParams.get('source') ?? undefined;
      const account = url.searchParams.get('account') ?? undefined;
      const detail = invoiceDetail(db, month, source && source !== 'all' ? source : undefined, account ?? undefined, scope);
      if (!detail) throw new HttpError(404, 'fatura nao encontrada');
      return sendJson(res, 200, detail);
    }

    if (url.pathname === '/api/compare' && req.method === 'GET') {
      const { period, previous } = compareScope(url);
      const source = url.searchParams.get('source') ?? undefined;
      const account = url.searchParams.get('account') ?? undefined;
      const includeInternal = url.searchParams.get('includeInternal') === '1';
      const includeManual = url.searchParams.get('includeManual') === '1';
      return sendJson(res, 200, comparePeriods(db, period, previous, source && source !== 'all' ? source : undefined, account, includeInternal, includeManual, scope));
    }

    if (url.pathname === '/api/digest' && req.method === 'GET') {
      const period = monthOrPeriodFromQuery(url);
      const source = url.searchParams.get('source') ?? undefined;
      const account = url.searchParams.get('account') ?? undefined;
      const includeInternal = url.searchParams.get('includeInternal') === '1';
      const includeManual = url.searchParams.get('includeManual') === '1';
      return sendJson(res, 200, digest(db, period, {
        source: source && source !== 'all' ? source : undefined,
        account: account ?? undefined,
        includeInternal,
        includeManual,
      }, scope));
    }

    if (url.pathname === '/api/budgets' && req.method === 'GET') {
      const period = monthOrPeriodFromQuery(url);
      const source = url.searchParams.get('source') ?? undefined;
      const account = url.searchParams.get('account') ?? undefined;
      const includeInternal = url.searchParams.get('includeInternal') === '1';
      const includeManual = url.searchParams.get('includeManual') === '1';
      return sendJson(res, 200, {
        month: period.to.slice(0, 7),
        from: period.from,
        to: period.to,
        items: budgetsForPeriod(db, period, source && source !== 'all' ? source : undefined, account, includeInternal, includeManual, scope),
      });
    }

    if (url.pathname === '/api/budgets' && req.method === 'POST') {
      const body = await readJson(req);
      const category = typeof body.category === 'string' ? body.category : '';
      const month = typeof body.month === 'string' ? body.month : currentMonth();
      const limitCents = Number(body.limitCents);
      if (!category || !Number.isFinite(limitCents) || limitCents <= 0) throw new HttpError(400, 'categoria e limite obrigatorios');
      if (category.length > 60) throw new HttpError(400, 'categoria muito longa');
      if (!validMonth(month)) throw new HttpError(400, 'mes invalido (use YYYY-MM)');
      upsertBudget(db, category, month, Math.round(limitCents), scope);
      return sendJson(res, 200, { ok: true });
    }

    if (url.pathname === '/api/budgets' && req.method === 'DELETE') {
      const category = url.searchParams.get('category') ?? '';
      const month = url.searchParams.get('month') ?? currentMonth();
      if (!validMonth(month)) throw new HttpError(400, 'mes invalido (use YYYY-MM)');
      if (category.length > 60) throw new HttpError(400, 'categoria muito longa');
      if (!category) throw new HttpError(400, 'categoria obrigatoria');
      deleteBudget(db, category, month, scope);
      return sendJson(res, 200, { ok: true });
    }

    // ---- Metas de poupanca ----
    if (url.pathname === '/api/savings-goals' && req.method === 'GET') {
      return sendJson(res, 200, { items: listSavingsGoals(db, scope) });
    }
    if (url.pathname === '/api/savings-goals' && req.method === 'POST') {
      const body = await readJson(req);
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      const targetCents = Number(body.targetCents);
      const savedCents = body.savedCents == null ? 0 : Number(body.savedCents);
      const deadline = typeof body.deadline === 'string' && body.deadline.trim() ? body.deadline.trim() : null;
      if (!name) throw new HttpError(400, 'nome obrigatorio');
      if (name.length > 80) throw new HttpError(400, 'nome muito longo (max 80)');
      if (!Number.isFinite(targetCents) || targetCents <= 0) throw new HttpError(400, 'meta invalida');
      if (!Number.isFinite(savedCents) || savedCents < 0) throw new HttpError(400, 'valor guardado invalido');
      if (deadline && !/^\d{4}-\d{2}-\d{2}$/.test(deadline)) throw new HttpError(400, 'prazo invalido (use YYYY-MM-DD)');
      const goal = createSavingsGoal(db, { name, targetCents: Math.round(targetCents), savedCents: Math.round(savedCents), deadline }, scope);
      return sendJson(res, 201, goal);
    }
    const goalMatch = url.pathname.match(/^\/api\/savings-goals\/([^/]+)$/);
    if (goalMatch && (req.method === 'PUT' || req.method === 'PATCH')) {
      const id = decodeURIComponent(goalMatch[1] ?? '');
      const body = await readJson(req);
      const patch: { name?: string; targetCents?: number; savedCents?: number; deadline?: string | null } = {};
      if (typeof body.name === 'string') {
        const name = body.name.trim();
        if (!name) throw new HttpError(400, 'nome obrigatorio');
        if (name.length > 80) throw new HttpError(400, 'nome muito longo (max 80)');
        patch.name = name;
      }
      if (body.targetCents !== undefined) {
        const n = Number(body.targetCents);
        if (!Number.isFinite(n) || n <= 0) throw new HttpError(400, 'meta invalida');
        patch.targetCents = Math.round(n);
      }
      if (body.savedCents !== undefined) {
        const n = Number(body.savedCents);
        if (!Number.isFinite(n) || n < 0) throw new HttpError(400, 'valor guardado invalido');
        patch.savedCents = Math.round(n);
      }
      if (body.deadline !== undefined) {
        if (body.deadline === null || body.deadline === '') {
          patch.deadline = null;
        } else if (typeof body.deadline === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.deadline)) {
          patch.deadline = body.deadline;
        } else {
          throw new HttpError(400, 'prazo invalido (use YYYY-MM-DD)');
        }
      }
      const updated = updateSavingsGoal(db, id, patch, scope);
      if (!updated) throw new HttpError(404, 'meta nao encontrada');
      return sendJson(res, 200, updated);
    }
    if (goalMatch && req.method === 'DELETE') {
      const id = decodeURIComponent(goalMatch[1] ?? '');
      if (!deleteSavingsGoal(db, id, scope)) throw new HttpError(404, 'meta nao encontrada');
      res.writeHead(204);
      res.end();
      return;
    }

    if (url.pathname === '/api/upcoming' && req.method === 'GET') {
      const month = url.searchParams.get('month') ?? currentMonth();
      if (!validMonth(month)) throw new HttpError(400, 'mes invalido (use YYYY-MM)');
      const rawDays = url.searchParams.get('days');
      let days = rawDays == null ? 60 : Number(rawDays);
      if (!Number.isFinite(days) || days <= 0) days = 60;
      days = Math.min(120, Math.max(1, Math.floor(days)));
      const hoje = new Date().toISOString().slice(0, 10);
      // horizonte: comeca em hoje ou no inicio do mes pedido, o que for mais tarde
      const from = hoje > `${month}-01` ? hoje : `${month}-01`;
      const to = addDays(from, days);
      const items = virtualEntriesForPeriod(db, from, to, scope)
        .filter((e) => e.postedAt >= hoje && e.postedAt <= to && e.postedAt >= from)
        .sort((a, b) => (a.postedAt < b.postedAt ? -1 : a.postedAt > b.postedAt ? 1 : 0))
        .slice(0, 100)
        .map((e) => ({
          date: e.postedAt,
          description: e.description,
          category: e.category,
          amountCents: e.amountCents,
          direction: e.direction,
        }));
      return sendJson(res, 200, { from, to, items });
    }

    if (url.pathname === '/api/anomalies' && req.method === 'GET') {
      const source = url.searchParams.get('source') ?? undefined;
      const account = url.searchParams.get('account') ?? undefined;
      const includeInternal = url.searchParams.get('includeInternal') === '1';
      const period = periodFromQuery(url);
      const result = anomalies(
        db,
        period,
        { source: source && source !== 'all' ? source : undefined, account, includeInternal },
        scope,
      );
      return sendJson(res, 200, {
        month: period.to.slice(0, 7),
        from: period.from,
        to: period.to,
        items: result.items,
        evaluatedCategories: result.evaluatedCategories,
      });
    }

    if (url.pathname === '/api/transactions' && req.method === 'GET') {
      // Teto generoso: "ver todos" num período livre é uma lista só, não uma paginação.
      const limit = Math.min(Number(url.searchParams.get('limit') ?? 12) || 12, 5000);
      const source = url.searchParams.get('source') ?? undefined;
      const account = url.searchParams.get('account') ?? undefined;
      const includeInternal = url.searchParams.get('includeInternal') === '1';
      const period = periodFromQuery(url);
      return sendJson(res, 200, {
        month: period.to.slice(0, 7),
        items: transactions(db, period, limit, source && source !== 'all' ? source : undefined, account, includeInternal, invoiceMonthParam(url), scope),
      });
    }

    const recatMatch = url.pathname.match(/^\/api\/transactions\/([^/]+)$/);
    const explainMatch = url.pathname.match(/^\/api\/transactions\/([^/]+)\/explain$/);
    if (explainMatch && req.method === 'GET') {
      const id = decodeURIComponent(explainMatch[1] ?? '');
      if (!id) throw new HttpError(400, 'id obrigatorio');
      const session = sessionFilter(scope);
      const row = db.prepare(`SELECT description, merchant, category, category_source FROM transactions WHERE id = ? AND ${session.sql}`)
        .get(id, ...session.params) as
        | { description: string; merchant: string; category: string; category_source: string }
        | undefined;
      if (!row) throw new HttpError(404, 'lancamento nao encontrado');
      const explanation = explainClassification(row.description, row.merchant);
      const reason = row.category_source === 'manual'
        ? `correção manual (categoria fixada em "${row.category}")`
        : explanation.reason;
      return sendJson(res, 200, {
        id,
        category: row.category,
        source: row.category_source,
        reason,
      });
    }
    if (recatMatch && req.method === 'PATCH') {
      const id = decodeURIComponent(recatMatch[1] ?? '');
      if (!id) throw new HttpError(400, 'id obrigatorio');
      const body = await readJson(req);
      const category = typeof body.category === 'string' ? body.category : '';
      const applyAll = body.applyAll === true;
      const internalTransfer = typeof body.internalTransfer === 'boolean' ? body.internalTransfer : null;
      const refund = typeof body.refund === 'boolean' ? body.refund : null;
      if (internalTransfer !== null) {
        const ok = markInternalTransfer(db, id, internalTransfer, scope);
        if (!ok) throw new HttpError(404, 'lancamento nao encontrado');
        return sendJson(res, 200, { ok: true, id, internalTransfer });
      }
      if (refund !== null) {
        const ok = markRefund(db, id, refund, scope);
        if (!ok) throw new HttpError(404, 'lancamento nao encontrado');
        return sendJson(res, 200, { ok: true, id, refund });
      }
      if (!category) throw new HttpError(400, 'categoria obrigatoria');
      if (category.length > 60) throw new HttpError(400, 'categoria muito longa');
      const session = sessionFilter(scope);
      const row = db.prepare(`SELECT merchant FROM transactions WHERE id = ? AND ${session.sql}`).get(id, ...session.params) as { merchant: string } | undefined;
      if (!row) throw new HttpError(404, 'lancamento nao encontrado');
      // applyAll reclassifica TODAS as linhas do merchant em todos os meses (inclusive as
      // manualmente categorizadas de forma diferente). Comportamento intencional: "ensinar"
      // o app a partir de uma correcao. Para restringir, filtrar category_source <> 'manual'.
      if (applyAll) {
        const changed = applyOverridesToTransactions(db, row.merchant, category, scope);
        setOverrideCategory(db, row.merchant, category);
        return sendJson(res, 200, { ok: true, id, category, applyAll, changes: changed });
      } else {
        const upd = db.prepare(`UPDATE transactions SET category = ?, category_source = 'manual' WHERE id = ? AND ${session.sql}`)
          .run(category, id, ...session.params);
        return sendJson(res, 200, { ok: true, id, category, applyAll, changes: Number(upd.changes ?? 0) });
      }
    }

    // ---- Edicao em massa de categoria ----
    if (url.pathname === '/api/transactions/bulk-category' && req.method === 'POST') {
      const body = await readJson(req);
      const category = typeof body.category === 'string' ? body.category.trim() : '';
      if (!category) throw new HttpError(400, 'category obrigatoria');
      if (category.length > 60) throw new HttpError(400, 'categoria muito longa');
      const rawIds = Array.isArray(body.ids) ? body.ids : [];
      const ids = [...new Set(rawIds.filter((v): v is string => typeof v === 'string' && v.length > 0 && v.length < 200))];
      if (ids.length === 0) throw new HttpError(400, 'informe ao menos um id');
      if (ids.length > 1000) throw new HttpError(400, 'no maximo 1000 lancamentos por vez');
      const changed = bulkSetCategory(db, ids, category, scope);
      return sendJson(res, 200, { ok: true, category, requested: ids.length, changes: changed });
    }

    // ---- Lançamentos manuais (isolados do extrato) ----
    if (url.pathname === '/api/manual' && req.method === 'GET') {
      const from = url.searchParams.get('from') ?? undefined;
      const to = url.searchParams.get('to') ?? undefined;
      const month = url.searchParams.get('month') ?? undefined;
      const category = url.searchParams.get('category') ?? undefined;
      const tag = url.searchParams.get('tag') ?? undefined;
      const direction = url.searchParams.get('direction') === 'in' || url.searchParams.get('direction') === 'out'
        ? (url.searchParams.get('direction') as 'in' | 'out')
        : undefined;
      const account = url.searchParams.get('account') ?? undefined;
      const limit = Math.min(Number(url.searchParams.get('limit') ?? 200) || 200, 500);
      const offset = Math.max(Number(url.searchParams.get('offset') ?? 0) || 0, 0);
      const items = listManualWithVirtual(db, { from, to, month, category, tag, direction, account, limit, offset }, scope);
      return sendJson(res, 200, { items });
    }

    if (url.pathname === '/api/manual' && req.method === 'POST') {
      const body = await readJson(req);
      const amount = Number(body.amount);
      const direction = body.direction === 'in' || body.direction === 'out' ? (body.direction as 'in' | 'out') : undefined;
      const postedAt = typeof body.postedAt === 'string' ? body.postedAt : '';
      const category = typeof body.category === 'string' ? body.category : '';
      const description = typeof body.description === 'string' ? body.description : '';
      const tags = Array.isArray(body.tags) ? (body.tags as unknown[]).filter((t): t is string => typeof t === 'string') : [];
      const account = typeof body.account === 'string' ? body.account : undefined;
      if (!Number.isFinite(amount) || amount <= 0) throw new HttpError(400, 'amount deve ser inteiro positivo (centavos)');
      if (!postedAt) throw new HttpError(400, 'postedAt obrigatorio');
      if (!category) throw new HttpError(400, 'category obrigatoria');
      const entry = createManualEntry(db, { amount, direction, postedAt, category, description, tags, account }, scope);
      return sendJson(res, 201, entry);
    }

    if (url.pathname === '/api/manual/summary' && req.method === 'GET') {
      const month = url.searchParams.get('month') ?? undefined;
      if (month && !validMonth(month)) throw new HttpError(400, 'mes invalido (use YYYY-MM)');
      return sendJson(res, 200, manualSummary(db, month, scope));
    }

    const manualMatch = url.pathname.match(/^\/api\/manual\/([^/]+)$/);
    if (manualMatch && req.method === 'GET') {
      const id = decodeURIComponent(manualMatch[1] ?? '');
      const entry = getManualEntry(db, id, scope);
      if (!entry) throw new HttpError(404, 'lancamento nao encontrado');
      return sendJson(res, 200, entry);
    }
    if (manualMatch && (req.method === 'PUT' || req.method === 'PATCH')) {
      const id = decodeURIComponent(manualMatch[1] ?? '');
      const body = await readJson(req);
      const patch: Record<string, unknown> = {};
      // o formulario envia amountCents (mesmo nome da criacao); aceitar os dois
      const rawAmount = body.amount ?? body.amountCents;
      if (rawAmount !== undefined) patch.amount = Number(rawAmount);
      if (body.direction === 'in' || body.direction === 'out') patch.direction = body.direction;
      if (typeof body.postedAt === 'string') patch.postedAt = body.postedAt;
      if (typeof body.category === 'string') patch.category = body.category;
      if (typeof body.description === 'string') patch.description = body.description;
      if (Array.isArray(body.tags)) patch.tags = (body.tags as unknown[]).filter((t): t is string => typeof t === 'string');
      if (typeof body.account === 'string') patch.account = body.account;
      const updated = updateManualEntry(db, id, patch as any, scope);
      if (!updated) throw new HttpError(404, 'lancamento nao encontrado');
      return sendJson(res, 200, updated);
    }
    if (manualMatch && req.method === 'DELETE') {
      const id = decodeURIComponent(manualMatch[1] ?? '');
      const ok = deleteManualEntry(db, id, scope);
      if (!ok) throw new HttpError(404, 'lancamento nao encontrado');
      res.writeHead(204);
      res.end();
      return;
    }

    // ---- Recorrentes ----
    if (url.pathname === '/api/recurring' && req.method === 'GET') {
      const activeOnly = url.searchParams.get('active') === '1';
      return sendJson(res, 200, { items: listRecurringTemplates(db, activeOnly, scope) });
    }
    if (url.pathname === '/api/recurring' && req.method === 'POST') {
      const body = await readJson(req);
      const amount = Number(body.amount);
      const direction = body.direction === 'in' || body.direction === 'out' ? (body.direction as 'in' | 'out') : undefined;
      const category = typeof body.category === 'string' ? body.category : '';
      const description = typeof body.description === 'string' ? body.description : '';
      const frequency = body.frequency === 'weekly' || body.frequency === 'monthly' ? body.frequency : null;
      const startDate = typeof body.startDate === 'string' ? body.startDate : '';
      const endDate = typeof body.endDate === 'string' ? body.endDate : null;
      const dayOfMonth = body.dayOfMonth == null ? null : Number(body.dayOfMonth);
      const weekday = body.weekday == null ? null : Number(body.weekday);
      const active = body.active !== false;
      if (!Number.isFinite(amount) || amount <= 0) throw new HttpError(400, 'amount deve ser inteiro positivo (centavos)');
      if (!category) throw new HttpError(400, 'category obrigatoria');
      if (!frequency) throw new HttpError(400, 'frequency invalida (weekly/monthly)');
      if (!startDate) throw new HttpError(400, 'startDate obrigatorio');
      const tmpl = createRecurringTemplate(db, { amount, direction, category, description, frequency, dayOfMonth, weekday, startDate, endDate, active }, scope);
      return sendJson(res, 201, tmpl);
    }
    const recurringMatch = url.pathname.match(/^\/api\/recurring\/([^/]+)$/);
    if (recurringMatch && req.method === 'GET') {
      const id = decodeURIComponent(recurringMatch[1] ?? '');
      const t = getRecurringTemplate(db, id, scope);
      if (!t) throw new HttpError(404, 'template nao encontrado');
      return sendJson(res, 200, t);
    }
    if (recurringMatch && (req.method === 'PUT' || req.method === 'PATCH')) {
      const id = decodeURIComponent(recurringMatch[1] ?? '');
      const body = await readJson(req);
      const patch: Record<string, unknown> = {};
      if (body.amount !== undefined) patch.amount = Number(body.amount);
      if (body.direction === 'in' || body.direction === 'out') patch.direction = body.direction;
      if (typeof body.category === 'string') patch.category = body.category;
      if (typeof body.description === 'string') patch.description = body.description;
      if (body.frequency === 'weekly' || body.frequency === 'monthly') patch.frequency = body.frequency;
      if (body.dayOfMonth === null || typeof body.dayOfMonth === 'number') patch.dayOfMonth = body.dayOfMonth;
      if (body.weekday === null || typeof body.weekday === 'number') patch.weekday = body.weekday;
      if (typeof body.startDate === 'string') patch.startDate = body.startDate;
      if (body.endDate === null || typeof body.endDate === 'string') patch.endDate = body.endDate;
      if (typeof body.active === 'boolean') patch.active = body.active;
      const updated = updateRecurringTemplate(db, id, patch as any, scope);
      if (!updated) throw new HttpError(404, 'template nao encontrado');
      return sendJson(res, 200, updated);
    }
    if (recurringMatch && req.method === 'DELETE') {
      const id = decodeURIComponent(recurringMatch[1] ?? '');
      const ok = deleteRecurringTemplate(db, id, scope);
      if (!ok) throw new HttpError(404, 'template nao encontrado');
      res.writeHead(204);
      res.end();
      return;
    }

    // ---- Regras de categorizacao por palavra-chave ----
    if (url.pathname === '/api/category-rules' && req.method === 'GET') {
      return sendJson(res, 200, { items: listCategoryRules(db, scope) });
    }
    if (url.pathname === '/api/category-rules' && req.method === 'POST') {
      const body = await readJson(req);
      const keyword = typeof body.keyword === 'string' ? body.keyword.trim() : '';
      const category = typeof body.category === 'string' ? body.category.trim() : '';
      if (keyword.length < 2) throw new HttpError(400, 'palavra-chave deve ter ao menos 2 caracteres');
      if (keyword.length > 60) throw new HttpError(400, 'palavra-chave longa demais (max 60)');
      if (!category) throw new HttpError(400, 'category obrigatoria');
      const rule = upsertCategoryRule(db, keyword, category, scope);
      return sendJson(res, 201, rule);
    }
    const ruleMatch = url.pathname.match(/^\/api\/category-rules\/([^/]+)$/);
    if (ruleMatch && (req.method === 'PUT' || req.method === 'PATCH')) {
      const body = await readJson(req);
      const id = decodeURIComponent(ruleMatch[1] ?? '');
      const keyword = typeof body.keyword === 'string' ? body.keyword.trim() : '';
      const category = typeof body.category === 'string' ? body.category.trim() : '';
      if (keyword.length < 2 || keyword.length > 60) throw new HttpError(400, 'palavra-chave invalida (2 a 60 caracteres)');
      if (!category) throw new HttpError(400, 'category obrigatoria');
      if (!deleteCategoryRule(db, id, scope)) throw new HttpError(404, 'regra nao encontrada');
      const rule = upsertCategoryRule(db, keyword, category, scope);
      return sendJson(res, 200, rule);
    }
    if (ruleMatch && req.method === 'DELETE') {
      const id = decodeURIComponent(ruleMatch[1] ?? '');
      if (!deleteCategoryRule(db, id, scope)) throw new HttpError(404, 'regra nao encontrada');
      res.writeHead(204);
      res.end();
      return;
    }

    // ---- Perguntas salvas (reuso num clique; envio continua explicito em /api/ask) ----
    if (url.pathname === '/api/saved-questions' && req.method === 'GET') {
      return sendJson(res, 200, { items: listSavedQuestions(db, scope) });
    }
    if (url.pathname === '/api/saved-questions' && req.method === 'POST') {
      const body = await readJson(req);
      const rawQuestion = typeof body.question === 'string' ? body.question : '';
      const question = rawQuestion.trim();
      if (!question) throw new HttpError(400, 'pergunta obrigatoria');
      if (question.length > MAX_SAVED_QUESTION_LENGTH) {
        throw new HttpError(400, `pergunta muito longa (max ${MAX_SAVED_QUESTION_LENGTH} caracteres)`);
      }
      const existing = findSavedQuestion(db, question, scope);
      let item;
      try {
        item = createSavedQuestion(db, question, scope);
      } catch (error) {
        if (error instanceof SavedQuestionError) throw new HttpError(400, error.message);
        throw error;
      }
      return sendJson(res, existing ? 200 : 201, item);
    }
    const savedQuestionMatch = url.pathname.match(/^\/api\/saved-questions\/([^/]+)$/);
    if (savedQuestionMatch && req.method === 'DELETE') {
      const id = itemIdFrom(savedQuestionMatch);
      if (!deleteSavedQuestion(db, id, scope)) throw new HttpError(404, 'pergunta salva nao encontrada');
      res.writeHead(204);
      res.end();
      return;
    }

    if (url.pathname === '/api/ask' && req.method === 'POST') {
      const body = await readJson(req);
      return sendJson(res, 200, await answerQuestion(body, scope));
    }

    if (url.pathname === '/api/export/proof' && req.method === 'POST') {
      const body = await readJson(req);
      const payload = await answerQuestion(body, scope);
      const buffer = await buildProofPdf(payload);
      res.writeHead(200, {
        'content-type': 'application/pdf',
        'content-length': buffer.length,
        'content-disposition': 'attachment; filename="folha-de-prova.pdf"',
        'cache-control': 'no-store',
      });
      res.end(buffer);
      return;
    }

    if (url.pathname === '/api/import' && req.method === 'POST') {
      const body = await readJson(req, MAX_IMPORT_BODY);
      const content = typeof body.content === 'string' ? body.content : '';
      const base64 = typeof body.base64 === 'string' ? body.base64 : '';
      if (!content && !base64) throw new Error('envie {"filename": "...", "content": "<texto do arquivo>"} ou "base64" para PDF');
      const filename = typeof body.filename === 'string' ? body.filename.slice(0, 120) : '';
      const explicit = typeof body.account === 'string' ? body.account.trim() : '';
      if (explicit.length > MAX_ACCOUNT_LENGTH) {
        throw new HttpError(400, `nome da conta longo demais (max ${MAX_ACCOUNT_LENGTH} caracteres)`);
      }
      const dryRun = body.dryRun === true;
      // ordem: escolha da pessoa > assinatura do conteúdo/nome > 'principal'.
      // Sem isso, CSV de bancos diferentes virava tudo 'principal' e a
      // transferência interna (que exige contas diferentes) nunca era achada.
      const guess = base64 ? null : guessAccount(filename, content);
      let account = explicit || guess?.account || 'principal';
      account = account.replace(/[\u0000-\u001f\u007f]/g, '');
      if (!account) account = 'principal';

      // fatura de cartão: mês explícito ou detecção pelo texto do próprio arquivo.
      // 'kind' existe para forçar quando o arquivo não se anuncia.
      const kind = body.kind === 'card' ? 'card' : body.kind === 'account' ? 'account' : undefined;
      const invoiceMonth = typeof body.invoiceMonth === 'string' && body.invoiceMonth.trim()
        ? normalizeInvoiceMonth(body.invoiceMonth)
        : null;
      if (body.invoiceMonth && !invoiceMonth) {
        throw new HttpError(400, 'mês da fatura inválido (use YYYY-MM ou MM/AAAA)');
      }
      const importOptions: { kind?: 'account' | 'card'; invoiceMonth?: string | null; redactPii: boolean; dryRun?: boolean } = { kind, invoiceMonth, redactPii: REDACT_PII || PUBLIC_DEMO, dryRun };
      const result = base64
        ? await importPdf(db, Buffer.from(base64, 'base64'), account, 'imported', importOptions)
        : importExtrato(db, content, account, 'imported', importOptions);

      if (dryRun) {
        return sendJson(res, 200, {
          ...result,
          dryRun: true,
          willReplaceSample: (result.read > 0 || result.reportedBalanceCents !== null),
        });
      }
      // a partir de um arquivo reconhecido, deixa de usar dados ficticios. CSV
      // vazio ou binario aleatorio falham antes daqui e nao apagam a amostra.
      if (result.read > 0 || result.reportedBalanceCents !== null) {
        db.exec("DELETE FROM transactions WHERE source = 'sample'");
      }
      // Regras de palavra-chave do usuario valem para o extrato recem-importado.
      applyAllCategoryRules(db, scope);
      const transfers = detectInternalTransfers(db, scope);
      const source = 'imported';
      // o recibo mostra o mes do arquivo importado, nao o mes corrente nem o de outro extrato
      const importedMonth = result.month;
      return sendJson(res, 200, {
        ...result,
        month: importedMonth,
        summary: summary(db, monthFromIso(importedMonth), planner.name, source, undefined, undefined, undefined, undefined, scope),
        sources: countBySource(db, scope),
        transfers,
        accounts: distinctAccounts(db, scope),
      });
    }

    if (url.pathname === '/api/reset' && req.method === 'POST') {
      const body = await readJson(req);
      // modo ausente usa o mais seguro; qualquer outro valor cairia em "all" e apagaria tudo
      const mode = body.mode === undefined ? 'imported' : body.mode;
      if (mode !== 'imported' && mode !== 'sample' && mode !== 'all') {
        throw new HttpError(400, "modo de reset invalido: use 'imported', 'sample' ou 'all'");
      }
      if (mode === 'imported') {
        // so o que esta no alcance da sessao: importacoes globais + as dela
        const removed = deleteImported(db, scope);
        // reversivel: se nao sobrou nada, restaura a amostra ficticia
        if (countTransactions(db, scope) === 0) {
          importExtrato(db, readFileSync(SAMPLE, 'utf8'), 'principal', 'sample');
        }
        return sendJson(res, 200, { removed, sources: countBySource(db, scope), summary: summary(db, monthFromIso(currentMonth()), planner.name, undefined, undefined, undefined, undefined, undefined, scope), accounts: distinctAccounts(db, scope) });
      }
      if (mode === 'sample') {
        const cleared = clearAllUserData(db);
        const result = importExtrato(db, readFileSync(SAMPLE, 'utf8'), 'principal', 'sample');
        return sendJson(res, 200, { removed: result.inserted, cleared, sources: countBySource(db), summary: summary(db, monthFromIso(currentMonth()), planner.name) });
      }
      const removed = countTransactions(db);
      const cleared = clearAllUserData(db);
      console.log('[lgpd] reset completo: todas as tabelas de dados foram limpas');
      return sendJson(res, 200, { removed, cleared, sources: countBySource(db), summary: summary(db, monthFromIso(currentMonth()), planner.name) });
    }

    if (url.pathname === '/api/export/pdf' && req.method === 'GET') {
      const buffer = await buildStatementPdf(db, statementExportOptions(url, scope));
      res.writeHead(200, {
        'content-type': 'application/pdf',
        'content-length': buffer.length,
        'content-disposition': 'attachment; filename="super-extrato.pdf"',
        'cache-control': 'no-store',
      });
      res.end(buffer);
      return;
    }

    if (url.pathname === '/api/export/csv' && req.method === 'GET') {
      const csv = Buffer.from(buildStatementCsv(db, statementExportOptions(url, scope)), 'utf8');
      res.writeHead(200, {
        'content-type': 'text/csv; charset=utf-8',
        'content-length': csv.length,
        'content-disposition': 'attachment; filename="lancamentos.csv"',
        'cache-control': 'no-store',
      });
      res.end(csv);
      return;
    }

    if (url.pathname === '/api/export/ofx' && req.method === 'GET') {
      const ofx = Buffer.from(buildStatementOfx(db, statementExportOptions(url, scope)), 'utf8');
      res.writeHead(200, {
        'content-type': 'application/x-ofx',
        'content-length': ofx.length,
        'content-disposition': 'attachment; filename="lancamentos.ofx"',
        'cache-control': 'no-store',
      });
      res.end(ofx);
      return;
    }

    // Valida que uma spec crua (usada no modo "ver filtro") continua valida.
    if (url.pathname === '/api/spec-check' && req.method === 'POST') {
      return sendJson(res, 200, { spec: parseSpec(await readJson(req)) });
    }

    // ---- Open Finance: conexao com o agregador e sincronizacao ----
    // A conexao e pessoal e exige credenciais reais: na demo nao existe.
    if (url.pathname.startsWith('/api/openfinance/')) {
      if (PUBLIC_DEMO) throw new HttpError(403, 'demo: conexao com banco nao esta disponivel');
      const sessionHash = scope.sessionHash ?? '';

      if (url.pathname === '/api/openfinance/connect' && req.method === 'POST') {
        const provider = openFinanceProvider();
        if (!provider) throw openFinanceUnconfigured();
        // cada token custa duas chamadas ao agregador: nao deixa a rota servir
        // de metralhadora para encher a conta de conexoes
        if (!rateAllowed(`of-connect:${sessionHash}`, 20)) {
          throw new HttpError(429, 'muitas conexoes: aguarde um minuto');
        }
        const token = await provider.createConnectToken(sessionHash || 'local');
        return sendJson(res, 200, {
          provider: provider.name,
          token: token.token,
          // widget: so o teste local mostra o conector Pluggy Bank na lista
          includeSandbox: INCLUDE_SANDBOX_CONNECTORS,
        });
      }

      if (url.pathname === '/api/openfinance/items' && req.method === 'GET') {
        return sendJson(res, 200, { items: listItems(db, sessionHash).map(toPublicItem) });
      }

      if (url.pathname === '/api/openfinance/items' && req.method === 'POST') {
        const provider = openFinanceProvider();
        if (!provider) throw openFinanceUnconfigured();
        const body = await readJson(req);
        const externalId = typeof body.externalId === 'string' ? body.externalId.trim() : '';
        if (!externalId || externalId.length > 200) {
          throw new HttpError(400, 'informe o externalId da conexao (max 200 caracteres)');
        }
        // cada registro consulta o agregador: nao deixa virar metralhadora
        if (!rateAllowed(`of-items:${sessionHash}`, 10)) {
          throw new HttpError(429, 'muitas conexoes: aguarde um minuto');
        }
        const status = await provider.itemStatus(externalId);
        let item;
        try {
          item = createItem(db, sessionHash, provider.name, externalId);
        } catch (error) {
          if (error instanceof Error && error.message === 'conexao ja registrada') {
            throw new HttpError(409, error.message);
          }
          throw error;
        }
        // o rotulo e conveniencia: se o banco demorar, a conexao continua valida
        let label: string | null = null;
        if (status === 'ready') {
          try {
            const accounts = await provider.listAccounts(externalId);
            if (accounts[0]) label = accountLabel(accounts[0]);
          } catch {
            label = null;
          }
        }
        setItemStatus(db, item.id, status, label);
        return sendJson(res, 201, toPublicItem(getItem(db, item.id, sessionHash) ?? item));
      }

      const ofSyncMatch = url.pathname.match(/^\/api\/openfinance\/items\/([^/]+)\/sync$/);
      if (ofSyncMatch && req.method === 'POST') {
        const provider = openFinanceProvider();
        if (!provider) throw openFinanceUnconfigured();
        const id = itemIdFrom(ofSyncMatch);
        const item = getItem(db, id, sessionHash);
        if (!item) throw new HttpError(404, 'conexao nao encontrada');
        if (!rateAllowed(`of-sync:${sessionHash}`, 6)) {
          throw new HttpError(429, 'muitas sincronizacoes: aguarde um minuto');
        }

        const accounts = await provider.listAccounts(item.externalId);
        const receipt: unknown[] = [];
        let inserted = 0;
        let duplicates = 0;
        let skipped = 0;
        const redactPii = REDACT_PII || PUBLIC_DEMO;
        // um ano por sincronizacao: o fitid cuida do que ja existe e puxar a
        // vida inteira da conta a cada clique nao escala
        const today = new Date();
        const range = {
          from: new Date(today.getTime() - 365 * 86_400_000).toISOString().slice(0, 10),
          to: today.toISOString().slice(0, 10),
        };
        for (const account of accounts) {
          const txs = await provider.listTransactions(item.externalId, account.id, range);
          const parsed = toParsedRows(txs, { provider: item.provider, redactPii });
          const label = accountLabel(account);
          const result = parsed.rows.length > 0
            ? importRows(db, parsed.rows, label, 'imported', { redactPii, sessionHash: scope.sessionHash })
            : null;
          inserted += result?.inserted ?? 0;
          duplicates += result?.duplicates ?? 0;
          skipped += parsed.skipped;
          receipt.push({
            account: label,
            read: parsed.rows.length,
            inserted: result?.inserted ?? 0,
            duplicates: result?.duplicates ?? 0,
            skipped: parsed.skipped,
          });
        }
        // mesma regra do /api/import: a partir de dado real, a amostra sai
        if (inserted + duplicates > 0) {
          db.exec("DELETE FROM transactions WHERE source = 'sample'");
        }
        markItemSynced(db, item.id);
        return sendJson(res, 200, {
          item: toPublicItem(getItem(db, item.id, sessionHash) ?? item),
          accounts: receipt,
          inserted,
          duplicates,
          skipped,
          sources: countBySource(db, scope),
          transfers: detectInternalTransfers(db, scope),
        });
      }

      const ofItemMatch = url.pathname.match(/^\/api\/openfinance\/items\/([^/]+)$/);
      if (ofItemMatch && req.method === 'DELETE') {
        const provider = openFinanceProvider();
        if (!provider) throw openFinanceUnconfigured();
        const id = itemIdFrom(ofItemMatch);
        const item = getItem(db, id, sessionHash);
        if (!item) throw new HttpError(404, 'conexao nao encontrada');
        // revoga primeiro no agregador: se falhar (OfProviderError -> 502), o
        // item fica e a pessoa pode tentar de novo em vez de ficar com uma
        // conexao ativa e invisivel aqui dentro
        await provider.deleteItem(item.externalId);
        revokeItem(db, id, sessionHash);
        console.log('[lgpd] conexao de Open Finance revogada');
        res.writeHead(204);
        res.end();
        return;
      }
    }

    if (url.pathname.startsWith('/api/')) {
      return sendJson(res, 404, { error: 'rota inexistente' });
    }

    return await serveStatic(url.pathname, res);
  } catch (err) {
    if (err instanceof HttpError) {
      return sendJson(res, err.status, { error: err.message });
    }
    if (err instanceof OutOfScopeError) {
      return sendJson(res, 422, {
        error: 'Essa pergunta não parece ser sobre o extrato. Tente algo como "quanto gastei com mercado em outubro".',
      });
    }
    // falha do agregador nao e erro do pedido: 502, com mensagem sem segredo
    if (err instanceof OfProviderError) {
      return sendJson(res, 502, { error: err.message });
    }
    const message = err instanceof Error ? err.message : 'erro desconhecido';
    return sendJson(res, 400, { error: message });
  }
}

// `node src/server.ts` sobe o servidor; importado por um teste, apenas exporta
// o handler (nada de porta aberta): ver a guarda de deploy no topo do modulo.
if (isMain) {
  createServer(handler).listen(PORT, HOST, () => {
    console.log(`api   http://${HOST}:${PORT}`);
    console.log(`planner: ${planner.name}`);
  });
}
