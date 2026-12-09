// Ações locais instantâneas (sem IA): abrir aplicativos/sites, abrir endereços e pesquisar no
// navegador (Google, YouTube, Mercado Livre...). Pensadas para a voz ("Ohara, abre o Spotify"),
// mas valem no chat também. Só pedidos simples entram aqui; qualquer coisa a mais
// ("abre o LinkedIn e procura vagas", "pesquisa X e me diz o preço") segue para a IA.
const { execFile, spawn } = require('child_process');

const strip = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim();

// Sites conhecidos: "abre o youtube" abre no navegador.
const SITES = {
  youtube: 'https://www.youtube.com',
  google: 'https://www.google.com',
  gmail: 'https://mail.google.com',
  'google agenda': 'https://calendar.google.com',
  agenda: 'https://calendar.google.com',
  'google drive': 'https://drive.google.com',
  drive: 'https://drive.google.com',
  github: 'https://github.com',
  linkedin: 'https://www.linkedin.com',
  netflix: 'https://www.netflix.com',
  'chat gpt': 'https://chatgpt.com',
  chatgpt: 'https://chatgpt.com',
  claude: 'https://claude.ai',
  instagram: 'https://www.instagram.com',
  twitter: 'https://x.com',
  x: 'https://x.com',
  twitch: 'https://www.twitch.tv',
  'whatsapp web': 'https://web.whatsapp.com',
};

// Busca dentro de um site: "pesquisa X no youtube" abre a página de resultados dele.
const SEARCH_SITES = {
  youtube: (q) => `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`,
  'google imagens': (q) => `https://www.google.com/search?tbm=isch&q=${encodeURIComponent(q)}`,
  'google maps': (q) => `https://www.google.com/maps/search/${encodeURIComponent(q)}`,
  maps: (q) => `https://www.google.com/maps/search/${encodeURIComponent(q)}`,
  mapa: (q) => `https://www.google.com/maps/search/${encodeURIComponent(q)}`,
  'google noticias': (q) => `https://news.google.com/search?q=${encodeURIComponent(q)}&hl=pt-BR&gl=BR&ceid=BR:pt-419`,
  'mercado livre': (q) => `https://lista.mercadolivre.com.br/${encodeURIComponent(q)}`,
  amazon: (q) => `https://www.amazon.com.br/s?k=${encodeURIComponent(q)}`,
  shopee: (q) => `https://shopee.com.br/search?keyword=${encodeURIComponent(q)}`,
  wikipedia: (q) => `https://pt.wikipedia.org/w/index.php?search=${encodeURIComponent(q)}`,
  github: (q) => `https://github.com/search?q=${encodeURIComponent(q)}`,
  linkedin: (q) => `https://www.linkedin.com/search/results/all/?keywords=${encodeURIComponent(q)}`,
  spotify: (q) => `https://open.spotify.com/search/${encodeURIComponent(q)}`,
  twitter: (q) => `https://x.com/search?q=${encodeURIComponent(q)}`,
  x: (q) => `https://x.com/search?q=${encodeURIComponent(q)}`,
};
const SITE_NAMES = { 'google imagens': 'Google Imagens', 'google maps': 'Google Maps', maps: 'Google Maps', mapa: 'Google Maps', 'google noticias': 'Google Notícias', 'mercado livre': 'Mercado Livre', youtube: 'YouTube', github: 'GitHub', linkedin: 'LinkedIn', wikipedia: 'Wikipédia', x: 'X', twitter: 'X' };
const siteName = (k) => SITE_NAMES[k] || k.charAt(0).toUpperCase() + k.slice(1);
const alt = (keys) => keys.slice().sort((a, b) => b.length - a.length).map((k) => k.replace(/ /g, '\\s+')).join('|');
const SEARCH_ALT = alt(Object.keys(SEARCH_SITES));

// Apelidos falados → nome no menu Iniciar ou comando do Windows.
const ALIASES = {
  calculadora: { cmd: 'calc' },
  'bloco de notas': { cmd: 'notepad' },
  notepad: { cmd: 'notepad' },
  explorador: { cmd: 'explorer' },
  'explorador de arquivos': { cmd: 'explorer' },
  explorer: { cmd: 'explorer' },
  configuracoes: { uri: 'ms-settings:' },
  configuracao: { uri: 'ms-settings:' },
  'gerenciador de tarefas': { cmd: 'taskmgr' },
  terminal: { cmd: 'wt' },
  powershell: { cmd: 'powershell' },
  paint: { cmd: 'mspaint' },
  navegador: { url: 'https://www.google.com' },
  'vs code': { app: 'Visual Studio Code' },
  vscode: { app: 'Visual Studio Code' },
  code: { app: 'Visual Studio Code' },
  word: { app: 'Word' },
  excel: { app: 'Excel' },
  'power point': { app: 'PowerPoint' },
  powerpoint: { app: 'PowerPoint' },
  obs: { app: 'OBS Studio' },
};

// "abriu"/"abri": o Whisper às vezes transcreve "abre" assim.
const OPEN = /^(?:abr[ae]|abrir|abriu|abri|abre ai|inici[ae]|iniciar|execut[ae]|executar|ligue|liga|rod[ae])\s+(?:(?:o|a|os|as|meu|minha)\s+)?(.+)$/;
const GOOGLE = [
  /^(?:pesquis\w*|busc\w*|procur\w*|googl\w*)\s+(?:(?:no|pelo|na)\s+google|na internet|na web)\s+(?:(?:por|sobre|o que e|o que sao)\s+)?(.+)$/,
  /^(?:pesquis\w*|busc\w*|procur\w*)\s+(.+?)\s+(?:no|pelo)\s+google$/,
  /^(?:googl\w*|da um google em|da um google sobre)\s+(.+)$/,
];

/**
 * Interpreta o pedido. Retorna null quando não é uma ação simples (aí vai para a IA).
 * @returns {{ type: 'google', query: string } | { type: 'open', target: string } | null}
 */
const SEARCH_VERB = '(?:pesquis|busc|procur)\\w*';
// "no chrome, ...", "abre o navegador e ...": o navegador é dito, então "pesquisa X" abre a busca nele.
const BROWSER_PREFIX = /^(?:(?:no|pelo|usando o) (?:google )?(?:chrome|navegador),?\s+|(?:abr[ae]|abrir|abriu|abri) (?:o )?(?:google )?(?:chrome|navegador)(?: pra mim)?(?: e|,)\s+)/;
const BROWSER_SUFFIX = /\s+(?:(?:no|pelo|na|em uma|numa) (?:(?:aba|guia)(?: nova)?(?: do| no)? )?(?:google )?(?:chrome|navegador)|(?:em uma|numa) (?:aba|guia) nova)$/;
const POLITE_SUFFIX = /\s+(?:pra mim|para mim|por favor|pf|pfv)$/;
// Depois da busca vem outra tarefa ("e me diz o preço", "e clica no primeiro"): é para a IA.
const MORE_STEPS = /\b(?:e|depois|ai|entao)\s+(?:me\s+|ja\s+)?(?:clic|abr|entr|ve\b|ver\b|vej|le\b|ler\b|lei|mand|envi|respond|salv|baix|compar|resum|diz|diga|fal|cont|list|escolh|compr|adicion|preench|anot|copi|mostr|separ|analis|traz|faz|fac|inscrev|candidat)/;
// Vagas têm rotina própria com o Claude (procura, avalia o perfil, gera currículo).
const CLAUDE_ONLY = /\b(vagas?|candidat\w*|curriculo)\b/;
const FILE_EXT = /\.(pdf|docx?|xlsx?|pptx?|txt|csv|md|json|js|ts|py|exe|msi|zip|rar|7z|png|jpe?g|gif|mp[34]|wav|lnk|bat|ps1|log|ini|html?)$/;
const URL_RE = /^((?:https?:\/\/)?(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,6}(?:[/?#]\S*)?)$/i;

// Endereço escrito ("g1.com.br", "https://...") → URL. Nome de arquivo ("relatorio.pdf") não conta.
function asUrl(target) {
  const m = URL_RE.exec(target);
  if (!m) return null;
  const host = target.replace(/^https?:\/\//, '').split(/[/?#]/)[0];
  if (FILE_EXT.test(host)) return null;
  return /^https?:\/\//i.test(target) ? target : `https://${target}`;
}

function parseQuickAction(text) {
  let raw = String(text || '').trim().replace(/[.!?]+$/, '');
  let t = strip(raw);
  if (!t || t.length > 160) return null;

  // Tira o "no navegador"/"pra mim" das pontas (mesmas posições no original, que tem o mesmo tamanho).
  let inBrowser = false;
  for (let changed = true; changed;) {
    changed = false;
    const p = BROWSER_PREFIX.exec(t);
    if (p) { raw = raw.slice(p[0].length); t = t.slice(p[0].length); inBrowser = changed = true; }
    for (const re of [BROWSER_SUFFIX, POLITE_SUFFIX]) {
      const s = re.exec(t);
      if (s) { raw = raw.slice(0, s.index); t = t.slice(0, s.index); changed = true; if (re === BROWSER_SUFFIX) inBrowser = true; }
    }
  }
  if (!t) return null;
  const orig = (piece) => {
    const start = t.lastIndexOf(piece);
    return (start >= 0 ? raw.slice(start, start + piece.length) : piece).trim();
  };
  const searchIn = (site, query) => {
    const q = orig(query).replace(/^(?:por|sobre)\s+/i, '').trim();
    if (!q || CLAUDE_ONLY.test(strip(q)) || MORE_STEPS.test(strip(q))) return null;
    if (site === 'google') return { type: 'google', query: q };
    return { type: 'search', site, query: q };
  };
  const siteKey = (s) => s.replace(/\s+/g, ' ');

  // "pesquisa X no youtube", "procura no mercado livre X", "abre o youtube e pesquisa X", "toca X no youtube".
  const siteSearch = [
    new RegExp(`^${SEARCH_VERB}\\s+(.+?)\\s+(?:no|na|pelo|pela)\\s+(${SEARCH_ALT})$`),
    new RegExp(`^(?:abr[ae]|abrir|abriu|abri|entr[ae]|entrar|acess[ae]|acessar|vai|va)\\s+(?:(?:o|a|no|na)\\s+)?(${SEARCH_ALT}|google)\\s*(?:e|,)\\s+${SEARCH_VERB}\\s+(.+)$`),
    new RegExp(`^${SEARCH_VERB}\\s+(?:no|na|pelo|pela)\\s+(${SEARCH_ALT})\\s+(.+)$`),
    /^(?:toc[ae]|coloc[ae]|poe|bot[ae])\s+(.+?)\s+no\s+(youtube|spotify)$/,
  ];
  for (const [i, re] of siteSearch.entries()) {
    const m = t.match(re);
    if (!m) continue;
    const [site, query] = i === 0 || i === 3 ? [m[2], m[1]] : [m[1], m[2]];
    return searchIn(siteKey(site), query);
  }

  for (const re of GOOGLE) {
    const m = t.match(re);
    if (m) {
      // Mantém acentos e maiúsculas do texto original na busca.
      const start = t.lastIndexOf(m[1]);
      const query = raw.slice(start, start + m[1].length).trim() || m[1];
      return query ? { type: 'google', query } : null;
    }
  }

  // Com o navegador dito: "abre o navegador e pesquisa X" é uma busca no Google.
  if (inBrowser) {
    const m = t.match(new RegExp(`^${SEARCH_VERB}\\s+(?:(?:no|na)\\s+(?:google|internet|web)\\s+)?(.+)$`));
    if (m) return searchIn('google', m[1]);
  }

  // "entra no g1.com.br", "abre https://...", "acessa o site da caixa", "vai no youtube".
  const go = t.match(/^(?:abr[ae]|abrir|abriu|abri|entr[ae]|entrar|acess[ae]|acessar|vai|va)\s+(?:(?:no|na|em|o|a|pro|pra|ao|para o|para a)\s+)?(?:(?:meu|minha)\s+)?(.+)$/);
  if (go) {
    const url = asUrl(orig(go[1]));
    if (url) return { type: 'url', url };
    const site = go[1].match(/^site\s+(?:d[oa]s?|de)\s+(.+)$/);
    if (site) {
      const name = site[1].trim();
      if (!name || name.split(' ').length > 5 || MORE_STEPS.test(name) || /\b(e|depois)\b/.test(name)) return null;
      return SITES[name] ? { type: 'open', target: name } : { type: 'site', name: orig(name) };
    }
    const key = go[1].trim();
    // "entra no youtube", "vai no gmail": só sites conhecidos ("vai chover?" não é ação).
    if (!/^(?:abr|abri)/.test(t) && (SITES[key] || (inBrowser && ALIASES[key]?.url))) return { type: 'open', target: key };
  }
  // "abre uma aba nova no chrome" ("abre o gmail no chrome" já cai no abrir normal, sem o "no chrome").
  if (inBrowser && /^(?:abr[ae]|abrir|abri) (?:uma )?(?:nova )?(?:aba|guia)(?: nova)?$/.test(t)) return { type: 'url', url: 'https://www.google.com' };

  const m = t.match(OPEN);
  if (!m) return null;
  const target = m[1].trim();
  // "abre o spotify e toca X", "abre a pasta do projeto"...: deixa para a IA.
  if (!target || target.split(' ').length > 4 || /\b(e|depois|pasta|arquivo|projeto|repositorio|site d[oa])\b/.test(target)) return null;
  return { type: 'open', target };
}

// Rótulo da ação (prévia e resposta).
function quickLabel(action) {
  if (action.type === 'google') return 'Pesquisa no Google';
  if (action.type === 'search') return `Pesquisa no ${siteName(action.site)}`;
  return 'Abrir app/site';
}

function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

function googleUrl(query) {
  return `https://www.google.com/search?q=${encodeURIComponent(query)}`;
}

// ---- Execução ----
let startAppsCache = null;
let startAppsAt = 0;

// Lista os apps do menu Iniciar (Name + AppID). Fica em cache por 10 min.
function listStartApps() {
  if (startAppsCache && Date.now() - startAppsAt < 10 * 60_000) return Promise.resolve(startAppsCache);
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', '[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-StartApps | Select-Object Name, AppID | ConvertTo-Json -Compress'],
      { windowsHide: true, timeout: 15000, maxBuffer: 8 * 1024 * 1024 },
      (err, stdout) => {
        if (err) return resolve(startAppsCache || []);
        try {
          const list = JSON.parse(stdout || '[]');
          startAppsCache = (Array.isArray(list) ? list : [list]).filter((a) => a?.Name && a?.AppID);
          startAppsAt = Date.now();
        } catch {
          startAppsCache = startAppsCache || [];
        }
        resolve(startAppsCache);
      },
    );
  });
}

// Melhor app para o nome falado: igual > começa com > contém (preferindo nomes curtos). Ignora desinstaladores.
function matchStartApp(name, apps) {
  const q = strip(name);
  const candidates = apps.filter((a) => !/uninstall|desinstal/i.test(a.Name));
  const by = (fn) => candidates.filter((a) => fn(strip(a.Name))).sort((a, b) => a.Name.length - b.Name.length)[0];
  if (!q) return null;
  // Nome muito curto ("ia", "tv") casaria com qualquer app pelo meio do nome: só aceita se for igual ou palavra inteira.
  const loose = q.length >= 3;
  return by((n) => n === q) || (loose && by((n) => n.startsWith(q))) || by((n) => n.split(/[\s.-]+/).includes(q)) || (loose && by((n) => n.includes(q))) || null;
}

function launch(file, args = []) {
  const child = spawn(file, args, { detached: true, stdio: 'ignore', windowsHide: false });
  child.on('error', () => {});
  child.unref();
}

/**
 * Executa a ação. `openExternal` abre URLs/URIs no navegador ou app padrão (shell.openExternal do Electron).
 * Retorna { ok, text } com a frase para mostrar/ler, ou null se não souber resolver (aí vai para a IA).
 */
async function runQuickAction(action, { openExternal, search = null }) {
  if (action.type === 'google') {
    await openExternal(googleUrl(action.query));
    return { ok: true, text: `Pesquisando no Google: **${action.query}**` };
  }
  if (action.type === 'search') {
    await openExternal(SEARCH_SITES[action.site](action.query));
    return { ok: true, text: `Pesquisando no ${siteName(action.site)}: **${action.query}**` };
  }
  if (action.type === 'url') {
    await openExternal(action.url);
    return { ok: true, text: `Abrindo ${hostOf(action.url)}.` };
  }
  if (action.type === 'site') {
    // Acha o site oficial pela pesquisa (sem IA); sem resultado, abre a busca no Google.
    let url = null;
    if (search) {
      try {
        const r = await search(`${action.name} site oficial`);
        url = (r?.resultados || []).map((x) => x.url).find((u) => /^https?:\/\//.test(u) && !/(wikipedia|youtube|facebook|instagram|reclameaqui)\./i.test(u)) || null;
      } catch {
        url = null;
      }
    }
    if (!url) {
      await openExternal(googleUrl(`site ${action.name}`));
      return { ok: true, text: `Não achei o endereço certo do site de **${action.name}**; abri a busca no Google.` };
    }
    url = url.replace(/([?&])msockid=[^&]*&?/, '$1').replace(/[?&]$/, ''); // rastreio do Bing
    await openExternal(url);
    return { ok: true, text: `Abrindo o site de ${action.name} (${hostOf(url)}).` };
  }

  const key = strip(action.target);
  const alias = ALIASES[key];
  if (alias?.url || SITES[key]) {
    await openExternal(alias?.url || SITES[key]);
    return { ok: true, text: `Abrindo ${action.target}.` };
  }
  if (alias?.uri) {
    await openExternal(alias.uri);
    return { ok: true, text: `Abrindo ${action.target}.` };
  }
  if (alias?.cmd) {
    launch(alias.cmd);
    return { ok: true, text: `Abrindo ${action.target}.` };
  }

  const app = matchStartApp(alias?.app || action.target, await listStartApps());
  if (app) {
    launch('explorer.exe', [`shell:AppsFolder\\${app.AppID}`]);
    return { ok: true, text: `Abrindo ${app.Name}.` };
  }
  return null;
}

module.exports = { parseQuickAction, runQuickAction, matchStartApp, googleUrl, quickLabel, SEARCH_SITES };
