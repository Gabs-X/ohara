// Ferramentas de leitura da Ohara-AI além do PC: internet (pesquisa, páginas, cotação, clima) e
// projetos (git). Tudo só leitura e sem cota: o que antes precisava do Claude, o modelo local faz.
const { execFile } = require('child_process');
const path = require('path');
const { listRepos } = require('./system');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const MAX_PAGE_CHARS = 5000;

const clip = (t, n) => (String(t).length > n ? `${String(t).slice(0, n)}…` : String(t));

function decodeEntities(s) {
  return String(s || '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
}

const stripTags = (s) => decodeEntities(String(s || '').replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();

/** HTML → texto legível (sem scripts, estilos, menus e rodapés). */
function htmlToText(html) {
  const body = String(html || '')
    .replace(/<(head|script|style|noscript|svg|nav|footer|header|form|iframe)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\/(p|div|li|h[1-6]|tr|br|section|article)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n');
  return decodeEntities(body.replace(/<[^>]+>/g, ' '))
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter((l) => l.length > 1)
    .join('\n');
}

async function get(url, { fetchImpl = fetch, timeout = 15_000, json = false } = {}) {
  const res = await fetchImpl(url, { headers: { 'user-agent': UA, 'accept-language': 'pt-BR,pt;q=0.9,en;q=0.6' }, signal: AbortSignal.timeout(timeout), redirect: 'follow' });
  if (!res.ok) throw new Error(`o site respondeu ${res.status}`);
  return json ? res.json() : res.text();
}

// Resultados do DuckDuckGo (versão HTML, sem chave): [{ titulo, url, trecho }].
function parseDuckDuckGo(html) {
  const out = [];
  const re = /<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?(?:<a[^>]+class="result__snippet"[^>]*>([\s\S]*?)<\/a>|<\/div>)/g;
  let m;
  while ((m = re.exec(html)) && out.length < 8) {
    let url = decodeEntities(m[1]);
    const real = /[?&]uddg=([^&]+)/.exec(url);
    if (real) url = decodeURIComponent(real[1]);
    if (url.startsWith('//')) url = `https:${url}`;
    if (/duckduckgo\.com\/y\.js|[?&]ad_provider=/.test(url)) continue; // anúncio
    out.push({ titulo: stripTags(m[2]), url, trecho: stripTags(m[3] || '') });
  }
  return out;
}

// Link do Bing ("bing.com/ck/a?...&u=a1<base64url>") → endereço real.
function bingTarget(href) {
  const url = decodeEntities(href);
  const u = /[?&]u=a1([^&]+)/.exec(url);
  if (!u) return url;
  try {
    return Buffer.from(u[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
  } catch {
    return url;
  }
}

// Resultados do Bing (página HTML, sem chave): [{ titulo, url, trecho }].
function parseBing(html) {
  const out = [];
  for (const block of String(html || '').split('class="b_algo"').slice(1)) {
    const a = /<h2[^>]*>\s*<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(block);
    if (!a) continue;
    const url = bingTarget(a[1]);
    if (!/^https?:\/\//.test(url)) continue;
    const p = /<p[^>]*>([\s\S]*?)<\/p>/.exec(block.replace(/<a class="b_algoReadMore"[\s\S]*?<\/a>/g, ''));
    out.push({ titulo: stripTags(a[2]), url, trecho: stripTags(p ? p[1] : '') });
    if (out.length >= 8) break;
  }
  return out;
}

// Bing primeiro (traz os trechos); o DuckDuckGo é a reserva quando um deles bloqueia ou não acha nada.
const ENGINES = [
  { nome: 'Bing', url: (q) => `https://www.bing.com/search?q=${encodeURIComponent(q)}&setlang=pt-BR&cc=BR`, parse: parseBing },
  { nome: 'DuckDuckGo', url: (q) => `https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}&kl=br-pt`, parse: parseDuckDuckGo },
];

async function pesquisar_web({ consulta } = {}, { fetchImpl } = {}) {
  const q = String(consulta || '').trim();
  if (!q) throw new Error('faltou o que pesquisar');
  const falhas = [];
  for (const e of ENGINES) {
    try {
      const resultados = e.parse(await get(e.url(q), { fetchImpl }));
      if (resultados.length) return { consulta: q, fonte: e.nome, resultados, dica: 'se os trechos não bastarem, leia a página mais promissora com ler_pagina' };
      falhas.push(`${e.nome}: sem resultados`);
    } catch (err) {
      falhas.push(`${e.nome}: ${err.message}`);
    }
  }
  return { consulta: q, resultados: [], aviso: `a pesquisa não trouxe resultados (${falhas.join('; ')})` };
}

async function ler_pagina({ url } = {}, { fetchImpl } = {}) {
  const u = String(url || '').trim();
  if (!/^https?:\/\/[^\s]+$/i.test(u)) throw new Error('endereço inválido (precisa começar com http:// ou https://)');
  const host = new URL(u).hostname;
  // Só internet pública: nada de rede local, roteador ou o próprio PC.
  if (/^(localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1\]?$|0\.)/i.test(host)) throw new Error('só leio páginas da internet pública');
  const html = await get(u, { fetchImpl });
  const title = stripTags((/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html) || [])[1] || '');
  const texto = htmlToText(html);
  return { url: u, titulo: title, texto: clip(texto, MAX_PAGE_CHARS), ...(texto.length > MAX_PAGE_CHARS ? { aviso: 'página longa: mostrei só o começo' } : {}) };
}

// Cotação pela AwesomeAPI (economia.awesomeapi.com.br, sem chave).
const COINS = { dolar: 'USD', usd: 'USD', euro: 'EUR', eur: 'EUR', libra: 'GBP', gbp: 'GBP', iene: 'JPY', peso: 'ARS', bitcoin: 'BTC', btc: 'BTC', ethereum: 'ETH', eth: 'ETH', 'dolar canadense': 'CAD', franco: 'CHF', yuan: 'CNY' };
async function cotacao({ moedas } = {}, { fetchImpl } = {}) {
  const list = (Array.isArray(moedas) ? moedas : String(moedas || 'USD').split(/[,\s]+/))
    .map((m) => String(m).trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, ''))
    .filter(Boolean)
    .map((m) => COINS[m] || m.toUpperCase())
    .filter((m) => /^[A-Z]{3,4}$/.test(m) && m !== 'BRL');
  const codes = [...new Set(list.length ? list : ['USD'])].slice(0, 5);
  const j = await get(`https://economia.awesomeapi.com.br/json/last/${codes.map((c) => `${c}-BRL`).join(',')}`, { fetchImpl, json: true });
  const out = Object.values(j || {}).map((c) => ({
    moeda: c.name,
    compra: Number(c.bid),
    venda: Number(c.ask),
    variacaoDia: `${Number(c.pctChange).toFixed(2)}%`,
    atualizado: c.create_date,
  }));
  if (!out.length) throw new Error('não achei essa moeda');
  return { cotacoes: out, fonte: 'AwesomeAPI' };
}

// Clima pelo Open-Meteo (sem chave).
const WMO = { 0: 'céu limpo', 1: 'quase limpo', 2: 'parcialmente nublado', 3: 'nublado', 45: 'neblina', 48: 'neblina', 51: 'garoa fraca', 53: 'garoa', 55: 'garoa forte', 61: 'chuva fraca', 63: 'chuva', 65: 'chuva forte', 71: 'neve fraca', 73: 'neve', 75: 'neve forte', 80: 'pancadas de chuva fracas', 81: 'pancadas de chuva', 82: 'pancadas de chuva fortes', 95: 'trovoada', 96: 'trovoada com granizo', 99: 'trovoada com granizo' };
async function clima({ cidade, dias } = {}, { fetchImpl, defaultCity = 'São Paulo' } = {}) {
  const name = String(cidade || defaultCity).trim();
  const geo = await get(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(name)}&count=1&language=pt&format=json`, { fetchImpl, json: true });
  const place = geo?.results?.[0];
  if (!place) throw new Error(`não achei a cidade "${name}"`);
  const n = Math.max(1, Math.min(7, Number(dias) || 3));
  const w = await get(
    `https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=auto&forecast_days=${n}`,
    { fetchImpl, json: true },
  );
  const c = w.current || {};
  const d = w.daily || {};
  return {
    local: [place.name, place.admin1, place.country].filter(Boolean).join(', '),
    agora: { temperatura: `${c.temperature_2m}°C`, sensacao: `${c.apparent_temperature}°C`, umidade: `${c.relative_humidity_2m}%`, vento: `${c.wind_speed_10m} km/h`, tempo: WMO[c.weather_code] || `código ${c.weather_code}` },
    previsao: (d.time || []).map((t, i) => ({ dia: t, min: `${d.temperature_2m_min[i]}°C`, max: `${d.temperature_2m_max[i]}°C`, chuva: `${d.precipitation_probability_max?.[i] ?? '?'}%`, tempo: WMO[d.weather_code[i]] || '' })),
    fonte: 'Open-Meteo',
  };
}

// Feriados nacionais pela BrasilAPI (sem chave). Devolve os próximos a partir de hoje.
async function feriados({ ano } = {}, { fetchImpl, now = new Date() } = {}) {
  const today = now.toISOString().slice(0, 10);
  const y = Number(ano) || now.getFullYear();
  const years = ano ? [y] : [y, y + 1];
  const all = [];
  for (const yr of years) {
    const list = await get(`https://brasilapi.com.br/api/feriados/v1/${yr}`, { fetchImpl, json: true });
    for (const f of list || []) all.push({ data: f.date, nome: f.name, diaDaSemana: f.weekday || null });
  }
  const proximos = all.filter((f) => f.data >= today);
  return ano ? { ano: y, feriados: all, hoje: today } : { hoje: today, proximos: proximos.slice(0, 6), fonte: 'BrasilAPI (só os nacionais)' };
}

// ---------- Projetos (git, só leitura) ----------

function git(cwd, args) {
  return new Promise((resolve, reject) => {
    execFile('git', args, { cwd, windowsHide: true, timeout: 20_000, maxBuffer: 4 * 1024 * 1024 }, (err, out, stderr) => (err ? reject(new Error(String(stderr || err.message).trim().split('\n')[0])) : resolve(String(out).trim())));
  });
}

const flat = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[-_\s]+/g, '');

/** Repositório pelo nome (parcial, sem acento, hífen ou espaço). */
function findRepo(name, root, list = null) {
  const repos = list || listRepos(root);
  const q = flat(name);
  if (!q) return null;
  return repos.find((r) => flat(path.basename(r)) === q) || repos.find((r) => flat(path.basename(r)).includes(q)) || repos.find((r) => q.includes(flat(path.basename(r)))) || null;
}

async function projeto_git({ projeto, horas } = {}, { workspaceRoot, repos = null, gitImpl = git } = {}) {
  if (!workspaceRoot) throw new Error('pasta dos repositórios não configurada');
  const all = repos || listRepos(workspaceRoot);
  if (!projeto) return { projetos: all.map((r) => path.basename(r)) };
  const dir = findRepo(projeto, workspaceRoot, all);
  if (!dir) return { erro: `não achei o projeto "${projeto}"`, projetos: all.map((r) => path.basename(r)) };
  const h = Math.max(1, Math.min(24 * 90, Number(horas) || 24));
  const [branch, log, status, last] = await Promise.all([
    gitImpl(dir, ['rev-parse', '--abbrev-ref', 'HEAD']).catch(() => '?'),
    gitImpl(dir, ['log', '--all', `--since=${h} hours ago`, '--no-merges', '--pretty=format:%h|%an|%ar|%D|%s', '-n', '60']).catch(() => ''),
    gitImpl(dir, ['status', '--porcelain']).catch(() => ''),
    gitImpl(dir, ['log', '-1', '--pretty=format:%h|%an|%ar|%s']).catch(() => ''),
  ]);
  const commits = log ? log.split('\n').map((l) => {
    const [hash, autor, quando, refs, ...msg] = l.split('|');
    return { hash, autor, quando, mensagem: msg.join('|'), ...(refs ? { refs } : {}) };
  }) : [];
  const [lh, la, lq, ...lm] = (last || '').split('|');
  return {
    projeto: path.basename(dir),
    pasta: dir,
    branchAtual: branch,
    periodo: `últimas ${h} horas`,
    totalCommits: commits.length,
    commits: commits.slice(0, 25),
    ultimoCommit: last ? { hash: lh, autor: la, quando: lq, mensagem: lm.join('|') } : null,
    alteracoesNaoCommitadas: status ? status.split('\n').length : 0,
  };
}

// ---------- Definições para o modelo ----------

const obj = (properties = {}, required = []) => ({ type: 'object', properties, required });
const WEB_DEFS = [
  { name: 'pesquisar_web', description: 'Pesquisa na internet (DuckDuckGo) e devolve título, link e trecho dos primeiros resultados. Use para notícias, fatos recentes, preços, leis, versões, pessoas e empresas públicas, resultado de jogos e qualquer coisa que você não sabe com certeza.', parameters: obj({ consulta: { type: 'string', description: 'o que pesquisar, em poucas palavras' } }, ['consulta']) },
  { name: 'ler_pagina', description: 'Lê o texto de uma página da internet (um link dos resultados da pesquisa ou que ele mandou).', parameters: obj({ url: { type: 'string', description: 'endereço completo, com https://' } }, ['url']) },
  { name: 'cotacao', description: 'Cotação de moedas e cripto em reais agora (dólar, euro, libra, bitcoin...).', parameters: obj({ moedas: { type: 'string', description: 'códigos ou nomes separados por vírgula, ex.: "USD,EUR" ou "bitcoin"' } }) },
  { name: 'feriados', description: 'Feriados nacionais do Brasil: os próximos a partir de hoje ou todos de um ano.', parameters: obj({ ano: { type: 'integer', description: 'opcional: ano para listar todos' } }) },
  { name: 'clima', description: 'Tempo agora e previsão (temperatura, chuva, vento) de uma cidade.', parameters: obj({ cidade: { type: 'string', description: 'nome da cidade (padrão: a cidade dele)' }, dias: { type: 'integer', description: 'dias de previsão, 1 a 7 (padrão 3)' } }) },
].map((f) => ({ type: 'function', function: f }));
const PROJECT_DEFS = [
  { name: 'projeto_git', description: 'Informações de um projeto (repositório git) dele, só leitura: branch atual, commits das últimas N horas (de todas as branches), último commit e quantos arquivos têm alterações não commitadas. Sem "projeto", lista os projetos.', parameters: obj({ projeto: { type: 'string', description: 'nome do projeto, ex.: "imlaw", "ohara"' }, horas: { type: 'integer', description: 'janela em horas (padrão 24; 7 dias = 168)' } }) },
].map((f) => ({ type: 'function', function: f }));
const WEB_NAMES = new Set(WEB_DEFS.map((d) => d.function.name));
const PROJECT_NAMES = new Set(PROJECT_DEFS.map((d) => d.function.name));

/** Executa uma ferramenta de internet/projeto. Nunca lança: erro vira { erro }. */
async function runWebTool(name, args = {}, opts = {}) {
  const a = args && typeof args === 'object' ? args : {};
  const impl = { pesquisar_web, ler_pagina, cotacao, clima, feriados, projeto_git }[name];
  if (!impl) return { erro: `ferramenta desconhecida: ${name}` };
  try {
    return await impl(a, opts);
  } catch (e) {
    return { erro: e.message || String(e) };
  }
}

// ---------- Quando usar ----------

const norm = (t) => ` ${String(t || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ')} `;
// Informação atual ou da internet: a Ohara-AI pesquisa sozinha.
const WEB_RE = /\b(hoje|agora|atual\w*|ultim[oa]s?|recente\w*|noticias?|cotac\w*|dolar|euro|libra|bitcoin|btc|cripto\w*|bolsa|ibovespa|acoes|selic|cdi|ipca|inflacao|poupanca|preco|precos|quanto custa|quanto (ta|esta) (o|a)|clima|previsao|temperatura|chover|chuva|vai chover|placar|resultado do jogo|jogo d[oa]|campeonato|brasileirao|lancamento|lancou|versao mais nova|nova versao|pesquis\w*|procur\w* na (internet|web)|busca na (internet|web)|google|na internet|na web|quem foi|o que aconteceu|eleic\w*|lei \d|decreto|feriados?|emenda)\b/;
const WEB_CODE_RE = /\b(codigo|repositorio|commit|branch|deploy|bug)\b/;
const COIN_RE = /\b(cotac\w*|dolar|euro|libra|bitcoin|btc|ethereum)\b/;

function asksWeb(text) {
  const t = norm(text);
  return WEB_RE.test(t) && !WEB_CODE_RE.test(t);
}

// Pergunta (só leitura) sobre o andamento de um projeto: commits, branch, alterações.
const GIT_TOPIC_RE = /\b(commits?|branch(es)?|ultimo commit|alteracoes (pendentes|nao commitadas)|o que mudou|quem (mexeu|commitou)|historico do (projeto|repo\w*)|andamento do projeto)\b/;
const GIT_QUESTION_RE = /\b(quant\w*|qua(l|is)|o que|teve|tem|houve|mostra|lista|me (diz|fala|mostra)|resum\w*|como (esta|ta)|status)\b/;
const GIT_CHANGE_RE = /\b(corrig\w*|conserta\w*|implement\w*|cri[ae]\w*|alter[ae]\w*|ajust\w*|refator\w*|adicion\w*|remov\w*|apag\w*|faz (o |um )?commit|commita\w*|push\w*|merge\w*|rebase|revert\w*|deploy\w*|publi\w*|abre|abrir|orca)\b/;
function asksProjectInfo(text) {
  const t = norm(text);
  return GIT_TOPIC_RE.test(t) && GIT_QUESTION_RE.test(t) && !GIT_CHANGE_RE.test(t);
}

/** Leituras óbvias pelo assunto, feitas antes do modelo (ele às vezes não chama a ferramenta sozinho). */
function guessWebTools(text) {
  const t = norm(text);
  if (!asksWeb(text)) return [];
  if (/\bferiados?\b/.test(t)) return [{ name: 'feriados', args: {} }];
  if (COIN_RE.test(t)) {
    const moedas = ['dolar', 'euro', 'libra', 'bitcoin', 'btc', 'ethereum'].filter((m) => t.includes(` ${m}`));
    return [{ name: 'cotacao', args: { moedas: (moedas.length ? moedas : ['dolar']).join(',') } }];
  }
  return [];
}

module.exports = {
  WEB_DEFS, PROJECT_DEFS, WEB_NAMES, PROJECT_NAMES, runWebTool, asksWeb, asksProjectInfo, guessWebTools,
  parseDuckDuckGo, parseBing, htmlToText, findRepo, pesquisar_web, ler_pagina, cotacao, clima, feriados, projeto_git,
};
