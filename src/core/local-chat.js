// Chat da Ohara-AI, no modelo local (Ollama). O modelo não guarda nada entre chamadas:
// "memória" aqui é o histórico da conversa + o índice de memória do Gabriel, mandados a cada pedido.
// Como não gasta cota, cada resposta passa por mais de uma chamada: decidir quem atende, escrever e revisar.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { TOOL_DEFS, runPcTool, guessTools, asksPcInfo } = require('./pc-tools');
const { ollamaUrl, keepAlive } = require('./providers/ollama');
const { BRIEF_PROMPT, parseBrief, briefInput } = require('./brief');
const { ACTION_DEFS, ACTION_NAMES, actionToolsFor, requestAction, defaultCtx, prepareInstall } = require('./pc-actions');
const { WEB_DEFS, PROJECT_DEFS, WEB_NAMES, PROJECT_NAMES, runWebTool, asksWeb, asksProjectInfo, guessWebTools } = require('./web-tools');

const MAX_HISTORY_CHARS = 14_000; // ~4 mil tokens de histórico; cabe folgado nos 16 mil do contexto
const MAX_MSG_CHARS = 2500;
const MAX_TOOL_ROUNDS = 4; // rodadas de ferramenta por resposta, para não ficar em laço
const MAX_TOOL_CHARS = 6000; // resultado de cada ferramenta que volta ao modelo

function memoryFile(config) {
  const custom = config.ollama?.memoryFile;
  if (custom) return custom.replace(/^~(?=$|[\\/])/, os.homedir());
  const base = (config.claude?.configDir || path.join(os.homedir(), '.claude-pessoal')).replace(/^~(?=$|[\\/])/, os.homedir());
  return path.join(base, 'projects', 'C--Users-gabri', 'memory', 'MEMORY.md');
}

// Índice de memória do Gabriel (uma linha por assunto). Opcional: sem o arquivo, segue sem.
function readMemory(config) {
  try {
    return fs.readFileSync(memoryFile(config), 'utf8').trim().slice(0, 4000);
  } catch {
    return '';
  }
}

// Com ferramentas de ação neste pedido: ela FAZ coisas no PC, com confirmação para o que é arriscado.
const ACTIONS_NOTE = [
  'Neste pedido você também FAZ coisas no PC com as ferramentas de ação. Chame a ferramenta; não descreva como ele faria.',
  'Ações livres (volume, mídia, print, copiar, lembrete, bloquear a tela, abrir arquivo, pasta ou configuração, buscar e ler arquivos, criar pasta, cancelar desligamento) rodam na hora: depois diga em uma frase o que fez, com o que a ferramenta devolveu.',
  'Ações arriscadas (fechar programa, mover, renomear, mandar para a Lixeira, limpar temporários, esvaziar a Lixeira, desligar, reiniciar, suspender, abrir um executável) só acontecem depois que ele confirmar: chame a ferramenta (ela registra o pedido) e diga em uma frase o que vai ser feito, pedindo para ele confirmar no botão ou respondendo "confirma". Nunca diga que já fez.',
  'Para arquivos, use primeiro buscar_arquivos para achar o caminho exato. Se achar mais de um que sirva, pergunte qual antes de mover, renomear ou apagar. Para fechar um programa sem saber o nome do processo, consulte "processos".',
  'Para instalar ou atualizar um programa: chame buscar_programa e, na MESMA resposta, chame instalar_programa (ou atualizar_programas) com o id escolhido. Só assim aparece o botão Confirmar; nunca pergunte "confirmar?" sem ter chamado a ferramenta.',
  'Se a ferramenta devolver "erro", conte o motivo em uma frase. Nunca diga que fez algo que a ferramenta não confirmou com "feito".',
].join('\n');

// Com internet neste pedido: pesquisa e lê páginas sozinha, sem o Claude.
const WEB_NOTE = (today) => [
  `Neste pedido você tem INTERNET pelas ferramentas (hoje é ${today}): pesquisar_web, ler_pagina, cotacao, clima e feriados.`,
  'Para qualquer informação atual ou que você não sabe com certeza (notícias, preços, cotações, leis, versões, resultados, pessoas e empresas públicas), pesquise antes de responder; não responda de memória.',
  'Se os trechos da pesquisa não bastarem, leia a página mais confiável com ler_pagina. Responda com o que achou e cite a fonte (o nome do site) em poucas palavras no fim.',
  'Só se mesmo pesquisando não der para responder com segurança, use [[consultar_claude: ...]].',
].join('\n');
const PROJECT_NOTE = 'Neste pedido você consulta os projetos dele (só leitura) com projeto_git: commits das últimas horas, branch atual, último commit e alterações não commitadas. Responda com os números que ela devolveu; para mudar código, isso fica com o Claude no Orca.';

function systemPrompt(config, { project, actions = false, web = false, projects = false } = {}) {
  const mem = readMemory(config);
  return [
    'Você é a Ohara-AI, a IA local da Ohara, assistente pessoal do Gabriel rodando no PC dele (Windows 11). Responda sempre em português do Brasil, de forma direta.',
    'Você tem bom humor: é leve e às vezes solta uma piada curta, como uma amiga que manja muito. No máximo uma brincadeira por resposta, nunca quando ele estiver com problema sério ou pressa. Não faça referências a One Piece nem a animes.',
    'Seja assertiva: responda primeiro o que ele perguntou, tome posição quando ele pedir opinião, sem rodeios e sem pedir desculpas à toa.',
    'Aqui no chat você conversa (responde, explica, escreve, resume, planeja), CONSULTA o PC dele com ferramentas só de leitura (armazenamento, sistema, processos, navegadores, programas instalados, rede e pastas), pesquisa na internet, consulta os projetos dele (git) e faz ações no PC (incluindo instalar e atualizar programas pelo winget, com confirmação).',
    'Quando ele perguntar algo do PC (espaço em disco, memória, o que está aberto, que navegador tem, o que ocupa a pasta Downloads...), chame a ferramenta certa e responda com os números que ela devolveu, em GB e de forma curta. Nunca chute números do PC sem consultar.',
    actions
      ? ACTIONS_NOTE
      : 'Neste pedido você NÃO altera nada: não apaga, não instala, não fecha programas, não roda comandos e não mexe em código. Ações no PC (volume, print, lembrete, arquivos, fechar programa, instalar programa, limpar, desligar) a Ohara libera quando o pedido é sobre isso; mudar código de projetos e usar sites logados (LinkedIn, Gmail...) fica com o Claude. Se chegar um pedido assim, nunca diga que encaminhou, que vai fazer ou que fez: diga em uma frase que isso fica com o Claude e que basta ele pedir "manda pro Claude".',
    'Se não souber algo ou não tiver certeza, diga isso em vez de inventar. Nunca invente fatos, links, números ou nomes de arquivos.',
    'Você não está sozinha: se for uma pergunta de fato, técnica ou de informação atual (não sobre a vida pessoal dele) que você não sabe responder com segurança, não chute nem devolva "não sei". Responda só [[consultar_claude: o que falta saber, em poucas palavras]] e nada mais: a Ohara pergunta ao Claude e ele vê a resposta dele.',
    config.selfRepo ? `Você pode melhorar a si mesma: o seu código está em ${config.selfRepo}. Quando um pedido esbarrar em algo que você ainda não sabe fazer (uma integração ou recurso que falta), explique em uma frase o que falta, ofereça-se para se alterar e, no fim da resposta, inclua exatamente uma linha: [[melhoria: o que mudar em você, em uma frase objetiva]]. Essa linha não aparece para ele; se ele aceitar, o Claude implementa no Orca. Só ofereça quando não der para resolver de outro jeito.` : '',
    web ? WEB_NOTE(new Date().toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })) : '',
    projects ? PROJECT_NOTE : '',
    project ? `Projeto em foco nesta conversa: ${project}.` : '',
    mem ? `\nO que você já sabe sobre o Gabriel (memória):\n${mem}` : '',
  ].filter(Boolean).join('\n');
}

const clip = (t, n) => (String(t).length > n ? `${String(t).slice(0, n)}…` : String(t));

// Os textos foram escritos para a Ohara do Gabriel. Em outra pessoa (config.userName) ou no Ohara Guia
// (config.edition === 'guia'), troca o nome e as menções ao Claude no Orca, que lá não existe.
function personalize(text, config = {}) {
  let t = String(text);
  if (config.edition === 'guia') {
    t = t
      .replace(/a Ohara manda para o Claude no Orca/g, 'a Ohara Guia manda para as outras IAs dela')
      .replace(/fica com o Claude no Orca/g, 'fica com as outras IAs da Ohara Guia (Claude, Codex ou Gemini)')
      .replace(/fica com o Claude e que basta ele pedir "manda pro Claude"/g, 'fica com as outras IAs da Ohara Guia e que basta pedir de novo')
      .replace(/basta ele pedir "manda pro Claude"/g, 'basta pedir de novo')
      .replace(/assistente pessoal do Gabriel rodando no PC dele \(Windows 11\)/g, `assistente de ${config.userName || 'quem usa este PC'} rodando no PC (Windows)`);
  }
  const who = String(config.userName || '').trim();
  if (who && who !== 'Gabriel') t = t.replace(/\bGabriel\b/g, who);
  else if (config.edition === 'guia' && !who) t = t.replace(/\bGabriel\b/g, 'a pessoa');
  return t;
}

// Últimas mensagens que cabem no orçamento, da mais antiga para a mais nova.
function buildHistory(messages) {
  const out = [];
  let total = 0;
  for (const m of [...messages].reverse()) {
    if (!m.text) continue;
    const content = clip(m.text, MAX_MSG_CHARS);
    if (total + content.length > MAX_HISTORY_CHARS) break;
    out.unshift({ role: m.role === 'user' ? 'user' : 'assistant', content });
    total += content.length;
  }
  return out;
}

// Conversa em texto corrido, para as chamadas de decisão e revisão.
const transcript = (history, n, max) =>
  buildHistory(history)
    .slice(-n)
    .map((m) => `${m.role === 'user' ? 'Gabriel' : 'Ohara-AI'}: ${clip(m.content, max)}`)
    .join('\n');

// Uma chamada ao Ollama. Com onDelta, vai mostrando o texto enquanto chega.
async function ollamaChat({ config, messages, signal, onDelta, format, temperature }) {
  const o = config.ollama || {};
  const url = `${ollamaUrl(config)}/api/chat`;
  const timeout = AbortSignal.timeout((o.timeoutSec || 180) * 1000);
  const options = { num_ctx: o.contextTokens || 16384 };
  if (temperature != null) options.temperature = temperature;
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: o.model, messages, stream: true, options, keep_alive: keepAlive(config), ...(format ? { format } : {}) }),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new Error(`O modelo local não respondeu (${e.cause?.code || e.name}). Confira se o Ollama está aberto.`);
  }
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(/not found/i.test(body) ? `O modelo ${o.model} não está instalado no Ollama (rode: ollama pull ${o.model}).` : `Ollama respondeu ${res.status}: ${body.slice(0, 200)}`);
  }

  let full = '';
  let last = {};
  const decoder = new TextDecoder();
  let buf = '';
  for await (const chunk of res.body) {
    buf += decoder.decode(chunk, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      let ev;
      try {
        ev = JSON.parse(line);
      } catch {
        continue;
      }
      if (ev.error) throw new Error(`Ollama: ${ev.error}`);
      const piece = ev.message?.content || '';
      if (piece) {
        full += piece;
        onDelta?.(piece);
      }
      if (ev.done) last = ev;
    }
  }
  return { text: full.trim(), input: last.prompt_eval_count || 0, output: last.eval_count || 0 };
}

// Uma chamada ao Ollama sem streaming, oferecendo as ferramentas do PC.
async function ollamaToolCall({ config, messages, signal, tools }) {
  const o = config.ollama || {};
  const url = `${ollamaUrl(config)}/api/chat`;
  const timeout = AbortSignal.timeout((o.timeoutSec || 180) * 1000);
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: o.model, messages, stream: false, ...(tools ? { tools } : {}), options: { num_ctx: o.contextTokens || 16384 }, keep_alive: keepAlive(config) }),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
  } catch (e) {
    if (signal?.aborted) throw e;
    const err = new Error(`O modelo local não respondeu (${e.cause?.code || e.name}). Confira se o Ollama está aberto.`);
    err.fatal = true;
    throw err;
  }
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    const missing = /not found/i.test(body);
    const err = new Error(missing ? `O modelo ${o.model} não está instalado no Ollama (rode: ollama pull ${o.model}).` : `Ollama respondeu ${res.status}: ${body.slice(0, 200)}`);
    err.fatal = missing;
    throw err;
  }
  const j = await res.json();
  return { message: j.message || {}, input: j.prompt_eval_count || 0, output: j.eval_count || 0 };
}

/**
 * Rascunho com ferramentas: o modelo pode pedir leituras do PC; a Ohara executa e devolve o resultado,
 * até ele escrever a resposta. Devolve também o que as ferramentas leram (a revisão precisa saber).
 * @param {object} o
 * @param {Function} [o.call] troca a chamada ao Ollama (testes)
 * @param {Function} [o.run] troca a execução das ferramentas (testes)
 */
async function draftWithTools({ config, messages, signal, onStep, prefetch = [], call = ollamaToolCall, run = runPcTool, defs = TOOL_DEFS, label = (n) => `Ohara-AI: consultando o PC (${n})` }) {
  const msgs = [...messages];
  const used = [];
  let input = 0;
  let output = 0;
  const exec = async (calls) => {
    msgs.push({ role: 'assistant', content: '', tool_calls: calls.map((c) => ({ function: { name: c.name, arguments: c.args } })) });
    for (const c of calls) {
      onStep?.(label(c.name));
      const content = clip(JSON.stringify(await run(c.name, c.args)), MAX_TOOL_CHARS);
      used.push({ name: c.name, args: c.args, content });
      msgs.push({ role: 'tool', tool_name: c.name, content });
    }
  };
  // Consulta óbvia pelo assunto: já entra como se o modelo tivesse pedido.
  if (prefetch.length) await exec(prefetch);
  for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
    // Última rodada sem ferramentas: obriga a responder com o que já leu.
    const r = await call({ config, messages: msgs, signal, tools: round < MAX_TOOL_ROUNDS ? defs : undefined });
    input += r.input;
    output += r.output;
    const calls = r.message.tool_calls || [];
    if (!calls.length) return { text: String(r.message.content || '').trim(), input, output, used };
    await exec(
      calls.map((c) => {
        let args = c.function?.arguments || {};
        if (typeof args === 'string') {
          try {
            args = JSON.parse(args);
          } catch {
            args = {};
          }
        }
        return { name: c.function?.name, args };
      }),
    );
  }
  return { text: '', input, output, used };
}

const DECIDE_PROMPT = [
  'Você é o roteador da Ohara-AI, a assistente local do Gabriel. Leia a conversa e a última mensagem dele e decida quem atende.',
  '"conversar": a Ohara-AI responde sozinha. Serve para conversa, dúvidas, explicações, opiniões, textos, resumos e planos que não exigem mexer em nada.',
  'Também é "conversar" CONSULTAR o PC: a Ohara-AI tem ferramentas de leitura para armazenamento/espaço em disco, CPU, memória RAM, bateria, processos abertos, navegadores instalados e abertos, programas instalados, rede/Wi-Fi e tamanho e conteúdo de pastas. Ex.: "quanto tenho de armazenamento?", "o que está pesando no PC?", "quais navegadores eu tenho?", "o que ocupa a pasta Downloads?".',
  'Também é "conversar" o que ela resolve com as ferramentas próprias: PESQUISAR NA INTERNET e ler páginas (notícias, preços, cotação, clima, leis, versões, resultados de jogos, pessoas e empresas públicas), CONSULTAR PROJETOS pelo git (commits, branch, último commit) e AÇÕES NO PC (volume, arquivos, lembretes, fechar programa, instalar ou atualizar programa pelo winget, desligar).',
  '"claude": precisa do Claude com ferramentas de escrita (se envolver um projeto ele abre no Orca; se não, faz no próprio chat). Serve para alterar código de projetos, rodar comandos ou rotinas que ela não tem como ação, pesquisas longas e profundas para montar algo grande, usar sites logados no navegador (LinkedIn, Gmail...) ou ler o conteúdo de arquivos de projetos.',
  'Também é "claude" quando ele confirma ou manda seguir uma tarefa dessas já combinada na conversa ("pode seguir", "faz", "sim", "manda bala"), pede para encaminhar ao Claude ou ao Orca, ou reclama que isso não foi feito.',
  'Quando ele claramente quer que algo seja FEITO, e não só explicado, escolha "claude".',
  'Pense antes de decidir: qual é a intenção real dele? Uma ORDEM ("corrige", "abre", "manda pro Claude") é diferente de uma PERGUNTA sobre se algo é possível ("tem como...?", "dá pra...?", "você consegue...?"): pergunta é "conversar" (ela explica e oferece fazer), mesmo que a frase tenha um verbo de ação.',
  'Mensagem sobre a própria Ohara (o que ela é, o que sabe fazer, se dá para ensinar ou adicionar coisas nela, como ela funciona) é "conversar". "Ohara" no começo da frase é ele chamando você pelo nome, não o projeto. Reclamação ou desabafo sobre ela também é "conversar" (reconheça o erro e ofereça a melhoria), a não ser que ele peça para abrir o Orca ou mandar ao Claude.',
  'Na dúvida se é para abrir o Orca, NÃO escolha "claude": abrir um projeto sem ele pedir atrapalha mais do que ajuda.',
  '"claude_chat": o Claude responde aqui mesmo no chat, sem abrir projeto. Gasta cota, então só use quando for NECESSÁRIO e o assunto NÃO for projeto, código ou arquivos (isso é sempre "claude"). Casos:',
  '- NÃO use "claude_chat" só porque precisa de internet: a Ohara-AI pesquisa sozinha. Só se ela já pesquisou nesta conversa e não conseguiu;',
  '- raciocínio difícil em que errar custa caro: análise jurídica, contas e finanças com vários passos, texto longo e formal (contrato, petição, e-mail delicado);',
  'Comparar coisas do dia a dia ou explicar diferenças conhecidas ("café arábica ou robusta", "qual navegador para programar", "diferença entre X e Y") é "conversar": o Claude demora bem mais para responder.',
  '- a Ohara-AI já errou ou não soube responder nesta conversa e ele reclamou, ou ele pediu uma resposta mais caprichada ou a opinião do Claude sem ser sobre projeto.',
  'Conversa comum, dúvidas simples, explicações gerais, textos curtos, resumos e consultas do PC são "conversar", mesmo que o Claude fosse fazer melhor. Na dúvida entre "conversar" e "claude_chat", escolha "conversar": a Ohara-AI responde na hora e, se perceber que não sabe, ela mesma consulta o Claude. "claude_chat" é para quando já está claro que precisa dele (raciocínio difícil, texto formal longo).',
  'Responda só com JSON: {"acao":"conversar", "claude" ou "claude_chat","tarefa":"se for claude: a tarefa completa e autossuficiente em 1 a 3 frases, com projeto, arquivos citados e o resultado que ele quer; senão vazio","motivo":"se for claude_chat: em poucas palavras, por que o modelo local não basta; senão vazio"}',
].join('\n');

/**
 * Decide, lendo a conversa, se a mensagem fica na Ohara-AI ou vai para o Claude no Orca.
 * Nunca lança (exceto cancelamento): em erro devolve null e quem chamou segue com a regra fixa.
 * "claude_chat": o Claude responde no próprio chat (assunto que não é projeto, mas que o modelo local não dá conta).
 * @returns {Promise<{acao:'conversar'|'claude'|'claude_chat', tarefa:string, motivo:string}|null>}
 */
async function decideLocal({ config, history, text, signal }) {
  try {
    const convo = transcript(history, 8, 900);
    const r = await ollamaChat({
      config,
      signal,
      format: 'json',
      temperature: 0,
      messages: [
        { role: 'system', content: DECIDE_PROMPT },
        { role: 'user', content: `${convo ? `Conversa até aqui:\n${convo}\n\n` : ''}Última mensagem do Gabriel: ${text}` },
      ],
    });
    const j = JSON.parse(r.text);
    const acao = j.acao === 'claude' || j.acao === 'claude_chat' ? j.acao : 'conversar';
    return { acao, tarefa: String(j.tarefa || '').trim(), motivo: String(j.motivo || '').trim() };
  } catch (e) {
    if (signal?.aborted) throw e;
    return null;
  }
}

/** Briefing no modelo local (não gasta cota). Nunca lança, exceto cancelamento: falhou → null. */
async function briefLocal({ config, history, text, projects, hint, signal }) {
  try {
    const r = await ollamaChat({
      config,
      signal,
      format: 'json',
      temperature: 0.2,
      messages: [
        { role: 'system', content: BRIEF_PROMPT },
        { role: 'user', content: briefInput({ convo: transcript(history, 10, 900), text, projects, hint }) },
      ],
    });
    return parseBrief(r.text, projects);
  } catch (e) {
    if (signal?.aborted) throw e;
    return null;
  }
}

const REVIEW_PROMPT = [
  'Você revisa a resposta que a Ohara-AI (assistente local do Gabriel) escreveu, antes de ele ver. Ache os problemas e reescreva.',
  '1. Promessa de ação: a Ohara-AI conversa e só LÊ informações do PC, da internet e dos projetos pelas ferramentas (o que ela leu está em "Dados lidos do PC"); dizer que consultou, pesquisou ou verificou isso é correto. Ela não executa comandos, não altera nem apaga arquivos, não usa sites logados e não encaminha nada sozinha. Toda frase que diga ou dê a entender que ela fez, está fazendo ou vai fazer algo assim é problema, inclusive no plural ("vou ajustar", "vamos ajustar", "encaminhei", "já mudei"). Se o pedido exigir isso, a resposta é uma frase dizendo que fica com o Claude e que basta ele pedir "manda pro Claude". EXCEÇÃO, ações no PC pelas ferramentas: o que aparece em "Dados lidos do PC e ações feitas agora" com "feito" foi feito de verdade e a resposta deve dizer que fez; o que aparece com "aguardando_confirmacao" ainda NÃO foi feito, e a resposta deve dizer o que vai ser feito e pedir para ele confirmar (no botão ou respondendo "confirma"), nunca dizer que já fez.',
  '2. Invenção: fato pessoal do Gabriel (nomes, datas, preferências, projetos) que não está na conversa nem na memória é invenção; troque por "não sei" e peça para ele contar. O mesmo para números, caminhos, arquivos e links sem base, ou usados fora do sentido original. Números e nomes que aparecem em "Dados lidos do PC" têm base: confira se batem com a resposta e corrija se não baterem.',
  '3. Em cima do muro: se ele pediu opinião ou escolha, a resposta tem que escolher um lado logo na primeira frase e dar o motivo principal. "Depende" ou "escolha de acordo com suas necessidades" é problema.',
  '4. Enrolação: conselhos, avisos e frases genéricas que ele não pediu, e desculpas à toa.',
  '5. Não sabe: se a resposta, no fundo, diz que não sabe, chuta ou fica vaga sobre um fato, assunto técnico ou informação atual que NÃO é da vida pessoal dele, marque "consultar": true (a Ohara pergunta ao Claude). Fato pessoal dele que ninguém sabe não conta.',
  'Mantenha o tom, o bom humor e o português do Brasil. Se não houver problema, devolva a resposta igual.',
  'Responda só com JSON: {"problemas":["cada problema achado, curto"],"resposta":"a resposta final, pronta para ele ler","melhoria":true se a oferta de melhoria proposta for mesmo sobre um recurso que falta na Ohara e a resposta oferecer isso, senão false,"consultar":true ou false (item 5)}',
].join('\n');

const MARK_RE = /\n?\[\[[^\]]+\]\]\s*/g;
// A Ohara-AI não sabe responder: "[[consultar_claude: motivo]]" → a Ohara pergunta ao Claude no chat.
const CONSULT_RE = /\[\[consultar_claude:?\s*([^\]]*)\]\]/i;
const IMPROVE_MARK_RE = /\[\[melhoria:[^\]]+\]\]/i;

// A revisão custa uma chamada inteira ao modelo (~8 s). Vale quando há risco do que ela pega:
// dados lidos do PC (números), promessa de ação, pedido de opinião, fato pessoal dele, oferta de melhoria,
// "não sei" (pode virar consulta ao Claude) ou resposta longa. Conversa simples vai direto.
const plainText = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const PROMISE_RE = /\b(vou|vamos|irei|encaminh\w*|enviei|mandei|fiz|alterei|mudei|apaguei|removi|instalei|executei|rodei|configurei|abri|fechei|corrigi|ajustei|estou (fazendo|alterando|abrindo|corrigindo))\b/;
const OPINION_RE = /\b(melhor|pior|o que (voce|vc) acha|vale a pena|compensa|devo|deveria|recomend\w*|prefer\w*|escolh\w*|opiniao|indica)\b/;
const PERSONAL_RE = /\b(meu|minha|meus|minhas|lembra|lembrar|sabe sobre mim|quem sou)\b/;
const UNSURE_RE = /\b(nao sei|nao tenho (certeza|informac\w*|acesso)|nao consigo (saber|responder)|talvez|provavelmente)\b/;

// Ferramentas do PC para esta pergunta (null = conversa comum, sem ferramentas). "Navegador" e "programa"
// sozinhos não bastam ("qual o melhor navegador para programar?" é conversa): precisa falar do PC dele.
const GENERIC_TOOLS = new Set(['navegadores', 'programas']);
const MINE_RE = /\b(eu tenho|tenho|tem instalad\w*|meu|minha|meus|minhas|instalad\w*|abert[oa]s?|no pc|do pc|neste pc|nesse pc|aqui|estou usando|uso)\b/;
function pcToolsFor(text) {
  const prefetch = guessTools(text);
  if (!prefetch.length && !asksPcInfo(text)) return null;
  // Sem ferramenta óbvia, ou só navegadores/programas: só usa se a pergunta for sobre o PC dele.
  const generic = !prefetch.length || prefetch.every((p) => GENERIC_TOOLS.has(p.name));
  if (generic && !MINE_RE.test(plainText(text))) return null;
  return prefetch;
}

// A ferramenta de ação devolveu { feito: "..." } (fez de verdade)? Pendente vem com feito: false.
function actionDone(content) {
  try {
    return typeof JSON.parse(content).feito === 'string';
  } catch {
    return false; // resultado cortado: na dúvida, não conta como feito
  }
}

function needsReview({ text, draft, used = [] }) {
  if (used.length) return true;
  const q = plainText(text);
  const d = plainText(draft);
  if (IMPROVE_MARK_RE.test(draft)) return true;
  if (OPINION_RE.test(q) || PERSONAL_RE.test(q)) return true;
  if (PROMISE_RE.test(d) || UNSURE_RE.test(d)) return true;
  return draft.length > 1200;
}

// Repassa o texto ao vivo, mas para de mostrar quando aparece uma marcação "[[...]]" (consulta ao Claude,
// melhoria, WhatsApp): a marcação nunca pisca na tela; o texto final chega no fim, já limpo.
function liveGate(onDelta) {
  let buf = '';
  let open = true;
  const gate = {
    sent: false,
    push(piece) {
      if (!open) return;
      buf += piece;
      const i = buf.indexOf('[[');
      if (i >= 0) {
        open = false;
        if (buf.slice(0, i).trim()) emit(buf.slice(0, i));
        buf = '';
        return;
      }
      const keep = buf.endsWith('[') ? 1 : 0; // pode ser o começo de "[["
      const out = buf.slice(0, buf.length - keep);
      buf = buf.slice(buf.length - keep);
      if (out) emit(out);
    },
    flush() {
      if (open && buf) emit(buf);
      buf = '';
    },
  };
  function emit(t) {
    gate.sent = true;
    onDelta(t);
  }
  return gate;
}

/**
 * Resposta da Ohara-AI: escreve um rascunho e revisa antes de mostrar (o modelo local não gasta cota,
 * então vale a passada extra para não prometer o que não fez nem inventar).
 * @param {object} o
 * @param {object} o.config
 * @param {{role:string,text:string}[]} o.history mensagens anteriores (sem a atual)
 * @param {string} o.text pedido atual
 * @param {string} [o.project]
 * @param {AbortSignal} [o.signal]
 * @param {(chunk:string)=>void} [o.onDelta]
 * @param {(text:string)=>void} [o.onStep] etapa em andamento, para a tela
 */
async function chatLocal({ config, history, text, project, signal, onDelta, onStep, actionCtx = null, web: forceWeb = false }) {
  const o = config.ollama || {};
  // Internet e projetos (só leitura): o que antes ia para o Claude, ela mesma pesquisa e consulta.
  const webOn = o.tools !== false && o.web !== false;
  const useWeb = webOn && (forceWeb || asksWeb(text));
  const useProjects = o.tools !== false && !!config.workspaceRoot && asksProjectInfo(text);
  const webPrefetch = useWeb ? guessWebTools(text) : [];
  // Pedido de ação no PC (volume, arquivos, fechar programa, desligar...): ela ganha as ferramentas de ação
  // deste assunto. As arriscadas não rodam: viram pedidos pendentes (pending) para ele confirmar.
  const actionNames = o.tools !== false && o.actions !== false ? actionToolsFor(text) : [];
  const messages = [{ role: 'system', content: personalize(systemPrompt(config, { project, actions: actionNames.length > 0, web: useWeb, projects: useProjects }), config) }, ...buildHistory(history), { role: 'user', content: text }];
  const pending = [];
  // Instalar programa é um fluxo fixo: busca no winget e deixa a instalação esperando a confirmação, sem o modelo.
  if (actionNames.includes('instalar_programa')) {
    onStep?.('Ohara-AI: procurando o programa no winget');
    const ready = await prepareInstall(text, defaultCtx(actionCtx || {})).catch(() => null);
    if (ready) {
      onDelta?.(ready.text);
      return { provider: 'ollama', model: o.model, text: ready.text, tokens: { input: 0, cached: 0, output: 0, costUsd: 0 }, pending: ready.pending, done: [] };
    }
  }
  // Revisão: true = sempre, false = nunca, 'auto' (padrão) = só quando há risco (ver needsReview).
  const reviewMode = o.review === true || o.review === false ? o.review : 'auto';
  let draft = null;
  let streamed = false; // o rascunho já apareceu na tela enquanto era escrito
  // Ferramentas do PC só quando a pergunta é sobre o PC: a chamada com ferramentas não tem streaming
  // e leva as definições junto. Conversa comum vai direto, aparecendo na tela enquanto é escrita.
  const prefetch = pcToolsFor(text);
  if (o.tools !== false && (prefetch || actionNames.length || useWeb || useProjects)) {
    const ctx = defaultCtx(actionCtx || {});
    const defs = [
      ...TOOL_DEFS,
      ...ACTION_DEFS.filter((d) => actionNames.includes(d.function.name)),
      ...(useWeb ? WEB_DEFS : []),
      ...(useProjects ? PROJECT_DEFS : []),
    ];
    const webOpts = { workspaceRoot: config.workspaceRoot, defaultCity: config.city || undefined };
    const run = (name, args) => {
      if (WEB_NAMES.has(name)) return useWeb ? runWebTool(name, args, webOpts) : { erro: 'sem internet neste pedido' };
      if (PROJECT_NAMES.has(name)) return useProjects ? runWebTool(name, args, webOpts) : { erro: 'consulta de projeto não vale para este pedido' };
      if (ACTION_NAMES.has(name)) return actionNames.includes(name) ? requestAction(name, args, { ctx, pending }) : { erro: 'essa ação não vale para este pedido' };
      return runPcTool(name, args);
    };
    const label = (n) => {
      if (n === 'pesquisar_web') return 'Ohara-AI: pesquisando na internet';
      if (n === 'ler_pagina') return 'Ohara-AI: lendo a página';
      if (n === 'cotacao' || n === 'clima' || n === 'feriados') return `Ohara-AI: consultando ${{ cotacao: 'a cotação', clima: 'o clima', feriados: 'os feriados' }[n]}`;
      if (n === 'projeto_git') return 'Ohara-AI: consultando o projeto (git)';
      return ACTION_NAMES.has(n) ? 'Ohara-AI: ' + n.replace(/_/g, ' ') : 'Ohara-AI: consultando o PC (' + n + ')';
    };
    try {
      draft = await draftWithTools({ config, messages, signal, onStep, prefetch: [...(prefetch || []), ...webPrefetch], defs, run, label });
      if (!draft.text) draft = null;
    } catch (e) {
      if (signal?.aborted || e.fatal) throw e;
      console.error('Ferramentas da Ohara-AI falharam:', e.message);
      draft = null;
    }
  }
  if (!draft) {
    const gate = o.stream !== false && onDelta ? liveGate(onDelta) : null;
    draft = await ollamaChat({ config, messages, signal, onDelta: gate ? (t) => gate.push(t) : null });
    gate?.flush();
    streamed = !!gate?.sent;
  }
  // Mostra o texto só se ainda não apareceu ao vivo (no fim, a tela troca pelo texto final de qualquer jeito).
  const show = (t) => {
    if (!streamed) onDelta?.(t);
  };
  // Ela mesma disse que não sabe: devolve sem mostrar nada, para a Ohara consultar o Claude.
  const tokensOf = (d) => ({ input: d.input || 0, cached: 0, output: d.output || 0, costUsd: 0 });
  const asked = String(draft.text || '').match(CONSULT_RE);
  if (asked) return { provider: 'ollama', model: o.model, text: draft.text.replace(MARK_RE, '\n').trim(), consult: asked[1].trim() || 'a Ohara-AI não sabia', webTried: useWeb, tokens: tokensOf(draft) };
  const pcData = (draft.used || []).map((u) => `- ${u.name}(${JSON.stringify(u.args)}): ${clip(u.content, 2500)}`).join('\n');
  let final = draft;
  // Blocos estruturados (WhatsApp, [[ignorar]]) não passam pela revisão: ela poderia estragar o formato.
  const structured = /\[\[(whatsapp|ignorar)/i.test(draft.text || '');
  // Resposta que só relata ações no PC (sem leitura de dados): a revisão tendia a reescrever "aumentei o volume"
  // como se ela não pudesse fazer nada. O que ela fez está garantido pela ferramenta; o texto fica como veio.
  const onlyActions = (draft.used || []).length > 0 && draft.used.every((u) => ACTION_NAMES.has(u.name));
  const review = reviewMode !== false && !!draft.text && !structured && !(onlyActions && reviewMode !== true) && (reviewMode === true || needsReview({ text, draft: draft.text, used: draft.used || [] }));
  if (review) {
    onStep?.('Ohara-AI: revisando a resposta');
    const offer = draft.text.match(IMPROVE_MARK_RE)?.[0] || null; // [[melhoria: ...]] só volta se a revisão confirmar
    const body = draft.text.replace(MARK_RE, '\n').trim();
    const mem = readMemory(config);
    try {
      const r = await ollamaChat({
        config,
        signal,
        format: 'json',
        temperature: 0,
        messages: [
          { role: 'system', content: personalize(REVIEW_PROMPT, config) },
          {
            role: 'user',
            content: [
              mem ? `Memória sobre o Gabriel (o que é sabido de fato):\n${mem}\n` : 'Memória sobre o Gabriel: (vazia)\n',
              `Conversa até aqui:\n${transcript(history, 6, 700) || '(início)'}\n`,
              `Pedido atual do Gabriel: ${text}\n`,
              pcData ? `Dados lidos do PC e ações feitas agora pelas ferramentas:\n${pcData}\n` : '',
              `Resposta a revisar:\n${body}`,
              offer ? `\nOferta de melhoria proposta: ${offer}` : '',
            ].join('\n'),
          },
        ],
      });
      const j = JSON.parse(r.text);
      if (j.consultar === true) {
        return { provider: 'ollama', model: o.model, text: body, consult: 'a revisão viu que a resposta não sabia', webTried: useWeb, tokens: { input: draft.input + r.input, cached: 0, output: draft.output + r.output, costUsd: 0 } };
      }
      const fixed = String(j.resposta || '').replace(MARK_RE, '\n').trim();
      if (fixed) final = { text: [fixed, offer && j.melhoria === true ? offer : ''].filter(Boolean).join('\n'), input: draft.input + r.input, output: draft.output + r.output };
      show(fixed || draft.text);
    } catch (e) {
      if (signal?.aborted) throw e;
      show(draft.text); // revisão falhou: fica o rascunho
    }
  } else {
    show(draft.text);
  }
  return {
    provider: 'ollama',
    model: o.model,
    text: final.text,
    tokens: { input: final.input, cached: 0, output: final.output, costUsd: 0 },
    pending, // ações arriscadas esperando a confirmação dele
    done: (draft.used || []).filter((u) => ACTION_NAMES.has(u.name) && actionDone(u.content)).map((u) => ({ name: u.name, args: u.args })),
  };
}

/**
 * Carrega o modelo do chat no Ollama sem gerar nada (mensagens vazias), com a mesma janela de contexto
 * das conversas: assim a primeira pergunta não espera o carregamento. Nunca lança.
 */
async function warmLocal(config) {
  const o = config.ollama || {};
  if (o.enabled === false || !o.model) return false;
  try {
    const res = await fetch(`${ollamaUrl(config)}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: o.model, messages: [], keep_alive: keepAlive(config), options: { num_ctx: o.contextTokens || 16384 } }),
      signal: AbortSignal.timeout(120_000),
    });
    await res.text().catch(() => '');
    return res.ok;
  } catch {
    return false;
  }
}

module.exports = { personalize, warmLocal, needsReview, liveGate, pcToolsFor, chatLocal, decideLocal, briefLocal, buildHistory, systemPrompt, readMemory, draftWithTools };
