const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const os = require('os');
// Pasta que existe de verdade: a Ohara troca pastas apagadas pela padrão.
const WORK = os.tmpdir();

// Modelo local e Orca falsos: cada chamada espera ser liberada pelo teste.
const localCalls = [];
const orcaCalls = [];
let orcaFail = null;
const stub = (rel, exports) => {
  const file = require.resolve(path.join('../src', rel));
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
};
stub('core/local-chat', {
  chatLocal: async (opts) => {
    const call = { opts };
    localCalls.push(call);
    if (opts.signal) opts.signal.addEventListener('abort', () => call.finish?.());
    await new Promise((resolve) => { call.finish = resolve; });
    if (opts.signal?.aborted) throw new Error('abortado');
    return { provider: 'ollama', model: 'qwen-teste', text: call.answer ?? `resposta: ${opts.text}`, consult: call.consult, webTried: call.webTried, pending: call.pending, tokens: {} };
  },
  // Briefing da tarefa do Orca: por padrão null (pedido como veio); o teste troca.
  briefLocal: async (opts) => {
    briefCalls.push(opts);
    return briefResult;
  },
  // Decisão da Ohara-AI: por padrão "conversar"; o teste troca o veredito.
  decideLocal: async (opts) => {
    decideCalls.push(opts);
    return verdict;
  },
});
const decideCalls = [];
const briefCalls = [];
let briefResult = null;
let verdict = { acao: 'conversar', tarefa: '' };
stub('integrations/orca', {
  sendToOrca: async (opts) => {
    orcaCalls.push(opts);
    if (orcaFail) throw new Error(orcaFail);
    const root = opts.cwd;
    return {
      state: { repoId: 'repo-1', worktree: 'repo-1::wt', branch: 'corrige-login', terminal: 'term_1' },
      branch: opts.state ? opts.state.branch : 'corrige-login',
      worktree: 'repo-1::wt',
      reused: !!opts.state,
      root,
      kind: 'git',
      startedOrca: false,
    };
  },
});

// Claude no chat falso: devolve claudeAnswer (ou lança claudeFail).
const claudeCalls = [];
let claudeFail = null;
let claudeAnswer = 'resposta do Claude';
const realClaude = require('../src/core/providers/claude');
realClaude.runClaude = async (opts) => {
  claudeCalls.push(opts);
  if (claudeFail) return { provider: 'claude', model: 'sonnet', text: '', error: claudeFail, tokens: {} };
  opts.onEvent({ kind: 'delta', text: claudeAnswer });
  return { provider: 'claude', model: 'claude-sonnet', text: claudeAnswer, error: null, tokens: { input: 10, output: 5 } };
};

const { Orchestrator } = require('../src/core/orchestrator');
const { DEFAULT_CONFIG } = require('../src/core/config');

function setup(extra = {}) {
  localCalls.length = 0;
  orcaCalls.length = 0;
  orcaFail = null;
  decideCalls.length = 0;
  briefCalls.length = 0;
  briefResult = null;
  verdict = { acao: 'conversar', tarefa: '' };
  claudeCalls.length = 0;
  claudeFail = null;
  claudeAnswer = 'resposta do Claude';
  const events = [];
  const store = (data) => ({ data, save() {} });
  const { limits = {}, ...rest } = extra;
  extra = rest;
  const usage = { recorded: [], updateClaudeLimits() {}, summary: () => ({}), record(...a) { this.recorded.push(a); }, refreshCodexLimits() {}, limits: () => limits, current: () => ({}) };
  const o = new Orchestrator({
    chatsStore: store({ chats: [] }),
    prefsStore: store({ overrides: [] }),
    usage,
    getConfig: () => structuredClone(DEFAULT_CONFIG),
    emit: (ch, p) => events.push([ch, p]),
    ...extra,
  });
  return { o, events, usage };
}
// Pedido que vai para o Claude: a Ohara pergunta a conta primeiro; aqui já respondemos "pessoal".
async function sendOrca(o, chatId, text, runId, account = 'pessoal') {
  const q = await o.send(chatId, { text, runId: `${runId}-q` });
  assert.match(q.text, /ImLaw/, 'perguntou qual Claude antes de abrir o Orca');
  return o.send(chatId, { text: account, runId });
}
const tick = () => new Promise((r) => setTimeout(r, 10));

test('conversa comum vai para o modelo local, sem Claude e sem Orca', async () => {
  const { o } = setup();
  const chat = o.create(WORK);
  const p = o.send(chat.id, { text: 'qual a capital da França?', runId: 'r1' });
  await tick();
  assert.equal(localCalls.length, 1);
  localCalls[0].answer = 'Paris.';
  localCalls[0].finish();
  const msg = await p;
  assert.equal(msg.provider, 'ollama');
  assert.equal(msg.text, 'Paris.');
  assert.equal(orcaCalls.length, 0);
});

test('o modelo local recebe o histórico da conversa (a memória é o app que manda)', async () => {
  const { o } = setup();
  const chat = o.create(WORK);
  const p1 = o.send(chat.id, { text: 'meu gato se chama Pipoca', runId: 'h1' });
  await tick();
  localCalls[0].finish();
  await p1;
  const p2 = o.send(chat.id, { text: 'como ele se chama?', runId: 'h2' });
  await tick();
  assert.deepEqual(localCalls[1].opts.history.map((m) => m.role), ['user', 'assistant']);
  assert.match(localCalls[1].opts.history[0].text, /Pipoca/);
  localCalls[1].finish();
  await p2;
});

test('pedido de alterar código abre o Orca no projeto, com o contexto, e não chama o modelo local', async () => {
  const { o } = setup();
  const chat = o.create(WORK);
  const msg = await sendOrca(o, chat.id, 'corrige o bug do login na ohara', 'c1');
  assert.equal(localCalls.length, 0);
  assert.equal(orcaCalls.length, 1);
  assert.equal(msg.provider, 'orca');
  assert.match(orcaCalls[0].prompt, /Pedido do Gabriel:\ncorrige o bug do login na ohara/);
  assert.match(orcaCalls[0].prompt, /sem linha de coautoria/);
  assert.equal(orcaCalls[0].request, 'corrige o bug do login na ohara');
  assert.match(msg.text, /Orca/);
  assert.match(msg.text, /`corrige-login`/);
  assert.equal(msg.orca.branch, 'corrige-login');
});

test('o projeto citado vira a pasta do Orca', async () => {
  const { o } = setup({});
  o.projCache = { root: DEFAULT_CONFIG.workspaceRoot, at: Date.now(), list: [{ name: 'ohara', path: WORK }] };
  const chat = o.create(DEFAULT_CONFIG.defaultCwd);
  await sendOrca(o, chat.id, 'implementa um botão novo na ohara', 'p1');
  assert.equal(orcaCalls[0].cwd, WORK);
});

test('pergunta sobre código, sem pedir ação, é conversa e fica no modelo local', async () => {
  const { o } = setup();
  const chat = o.create(WORK);
  const p = o.send(chat.id, { text: 'o que é uma api rest?', runId: 'q1' });
  await tick();
  assert.equal(orcaCalls.length, 0);
  assert.equal(localCalls.length, 1);
  localCalls[0].finish();
  await p;
});

test('segundo pedido na mesma conversa e projeto continua no mesmo console do Claude', async () => {
  const { o } = setup();
  const chat = o.create(WORK);
  await sendOrca(o, chat.id, 'corrige o bug do login na ohara', 'k1');
  assert.equal(orcaCalls[0].state, null, 'primeiro pedido: sem estado anterior');
  const second = await o.send(chat.id, { text: 'agora ajusta também a tela de ajustes da ohara', runId: 'k2' });
  assert.equal(orcaCalls.length, 2);
  assert.equal(orcaCalls[1].state.terminal, 'term_1');
  assert.equal(orcaCalls[1].prompt, 'agora ajusta também a tela de ajustes da ohara', 'continuação manda só o pedido novo');
  assert.match(second.text, /já está trabalhando/);
});

test('falha ao abrir o Orca aparece como erro da resposta, sem travar a conversa', async () => {
  const { o } = setup();
  const chat = o.create(WORK);
  orcaFail = 'o Orca não ficou pronto a tempo';
  const msg = await sendOrca(o, chat.id, 'corrige o bug do login na ohara', 'e1');
  assert.match(msg.error, /Orca não ficou pronto/);
  assert.equal(o.isRunning(chat.id), false);
});

test('ação local responde sem chamar modelo nem Orca', async () => {
  const opened = [];
  const { o } = setup({ openExternal: async (u) => opened.push(u) });
  const chat = o.create(WORK);
  const msg = await o.send(chat.id, { text: 'pesquisa no Google receita de bolo', runId: 'g1' });
  assert.equal(localCalls.length + orcaCalls.length, 0);
  assert.equal(msg.provider, 'local');
  assert.deepEqual(opened, ['https://www.google.com/search?q=receita%20de%20bolo']);
});

test('navegador: abrir e pesquisar em sites fica na ação local, sem Claude nem Ohara-AI', async () => {
  const opened = [];
  const { o } = setup({ openExternal: async (u) => opened.push(u) });
  const chat = o.create(WORK);
  const a = await o.send(chat.id, { text: 'abre o navegador e pesquisa receita de bolo', runId: 'nv1' });
  const b = await o.send(chat.id, { text: 'pesquisa lofi no youtube', runId: 'nv2' });
  const c = await o.send(chat.id, { text: 'entra no g1.globo.com', runId: 'nv3' });
  assert.equal(localCalls.length + orcaCalls.length + claudeCalls.length, 0);
  assert.equal(a.provider, 'local');
  assert.equal(b.route.label, 'Pesquisa no YouTube');
  assert.deepEqual(opened, ['https://www.google.com/search?q=receita%20de%20bolo', 'https://www.youtube.com/results?search_query=lofi', 'https://g1.globo.com']);
  assert.equal(c.text, 'Abrindo g1.globo.com.');
});

test('oferece se alterar e, com o "sim", o Claude implementa no repositório da Ohara pelo Orca', async () => {
  const { o } = setup();
  const chat = o.create(WORK);
  const p1 = o.send(chat.id, { text: 'lê esse PDF pra mim', runId: 'm1' });
  await tick();
  assert.match(localCalls[0].opts.config.selfRepo, /ohara/);
  localCalls[0].answer = 'Ainda não consigo ler PDF. Quer que eu me altere para aprender?\n[[melhoria: ler arquivos PDF anexados]]';
  localCalls[0].finish();
  const offer = await p1;
  assert.equal(offer.text, 'Ainda não consigo ler PDF. Quer que eu me altere para aprender?', 'a marcação some do texto');
  assert.equal(offer.improvementOffer, 'ler arquivos PDF anexados');

  const asked = await o.send(chat.id, { text: 'sim, pode fazer', runId: 'm2' });
  assert.match(asked.text, /ImLaw/);
  const accepted = await o.send(chat.id, { text: 'pessoal', runId: 'm3' });
  assert.equal(accepted.provider, 'orca');
  assert.equal(orcaCalls[0].cwd, DEFAULT_CONFIG.selfRepo);
  assert.match(orcaCalls[0].prompt, /aceitou que você se altere para conseguir: ler arquivos PDF anexados/);
  assert.match(orcaCalls[0].prompt, /Pedido original dele: ”lê esse PDF pra mim”/, 'aspas duplas viram tipográficas para passar pelo Orca');
});

test('a oferta vale só para a resposta seguinte', async () => {
  const { o } = setup();
  const chat = o.create(WORK);
  const p1 = o.send(chat.id, { text: 'manda um fax', runId: 'f1' });
  await tick();
  localCalls[0].answer = 'Não tenho fax.\n[[melhoria: enviar fax]]';
  localCalls[0].finish();
  await p1;
  const p2 = o.send(chat.id, { text: 'deixa, me fala uma curiosidade', runId: 'f2' });
  await tick();
  localCalls[1].finish();
  await p2;
  const p3 = o.send(chat.id, { text: 'sim', runId: 'f3' });
  await tick();
  assert.equal(orcaCalls.length, 0, '"sim" atrasado não dispara a automelhoria');
  localCalls[2].finish();
  await p3;
});

test('pedido de navegador abre o Chrome antes e o prompt do Claude ensina a reconectar a extensão', async () => {
  const opened = [];
  const { o } = setup({ ensureChrome: async () => { opened.push(1); return { running: true, started: true }; } });
  const chat = o.create(WORK);
  const msg = await o.send(chat.id, { text: 'preenche o projeto no meu perfil do LinkedIn', runId: 'chrome' });
  assert.equal(opened.length, 1, 'abriu o Chrome antes do Claude');
  assert.equal(msg.provider, 'claude', 'site não é projeto: o Claude faz no chat, sem o Orca');
  assert.equal(orcaCalls.length, 0);
  assert.ok(claudeCalls[0].args.includes('--chrome'));
  assert.match(claudeCalls[0].args[claudeCalls[0].args.indexOf('--append-system-prompt') + 1], /Claude in Chrome/);
  assert.ok(msg.tools.some((t) => /Chrome: aberto/.test(t)));
});

test('pedido sem navegador não abre o Chrome', async () => {
  const opened = [];
  const { o } = setup({ ensureChrome: async () => { opened.push(1); return { running: true }; } });
  const chat = o.create(WORK);
  await sendOrca(o, chat.id, 'implementa o botão de salvar na ohara', 'nochrome');
  assert.equal(opened.length, 0);
});

test('cancelar sem runId interrompe as respostas em andamento', async () => {
  const { o } = setup();
  const chat = o.create(WORK);
  const p = o.send(chat.id, { text: 'conta uma história bem longa', runId: 'a' });
  await tick();
  o.cancel(chat.id);
  const msg = await p;
  assert.equal(msg.error, 'Cancelado.');
  assert.equal(o.isRunning(chat.id), false);
});

test('a pré-visualização da rota mostra o destino (local ou Orca)', () => {
  const { o } = setup();
  assert.equal(o.preview('bom dia', {}).provider, 'ollama');
  assert.equal(o.preview('corrige o bug do login no repositório', {}).provider, 'orca');
});

test('antes de abrir o Claude no Orca, pergunta se é o do escritório (ImLaw) ou o pessoal', async () => {
  const { o } = setup();
  const chat = o.create(WORK);
  const q = await o.send(chat.id, { text: 'corrige o bug do login na ohara', runId: 'a1' });
  assert.equal(orcaCalls.length, 0, 'ainda não abriu nada');
  assert.match(q.text, /escritório \(ImLaw\)/);
  assert.match(q.text, /pessoal/);
  const msg = await o.send(chat.id, { text: 'é o do escritório', runId: 'a2' });
  assert.equal(orcaCalls.length, 1);
  assert.equal(orcaCalls[0].account, 'imlaw');
  assert.equal(orcaCalls[0].request, 'corrige o bug do login na ohara', 'usa o pedido guardado, não a resposta');
  assert.match(orcaCalls[0].prompt, /Pedido do Gabriel:\ncorrige o bug do login na ohara/);
  assert.equal(msg.provider, 'orca');
});

test('se o pedido já cita a conta, não pergunta; resposta que não é conta cancela a pergunta', async () => {
  const { o } = setup();
  const chat = o.create(WORK);
  const msg = await o.send(chat.id, { text: 'corrige o bug do login na ohara com o claude pessoal', runId: 'b1' });
  assert.equal(orcaCalls[0].account, 'pessoal');
  assert.equal(msg.provider, 'orca');

  const { o: o2 } = setup();
  const c2 = o2.create(WORK);
  await o2.send(c2.id, { text: 'corrige o bug do login na ohara', runId: 'b2' });
  const p = o2.send(c2.id, { text: 'esquece, qual a capital da França?', runId: 'b3' });
  await tick();
  assert.equal(orcaCalls.length, 0);
  localCalls[0].finish();
  await p;
  const late = await o2.send(c2.id, { text: 'pessoal', runId: 'b4' }).catch((e) => e);
  assert.equal(orcaCalls.length, 0, 'a pergunta vale só para a resposta seguinte');
  void late;
});

test('continuar no console aberto não pergunta a conta de novo', async () => {
  const { o } = setup();
  const chat = o.create(WORK);
  await sendOrca(o, chat.id, 'corrige o bug do login na ohara', 'd1', 'imlaw');
  const again = await o.send(chat.id, { text: 'agora ajusta também a tela de ajustes da ohara', runId: 'd2' });
  assert.equal(orcaCalls.length, 2);
  assert.match(again.text, /já está trabalhando/);
});

test('"encaminhe ao Claude" sem projeto: o Claude faz aqui no chat, com a tarefa lida da conversa, sem abrir o Orca', async () => {
  const { o } = setup();
  const chat = o.create(WORK);
  const p1 = o.send(chat.id, { text: 'ando pensando em mudar uns critérios', runId: 'e1' });
  await tick();
  localCalls[0].finish();
  await p1;
  verdict = { acao: 'conversar', tarefa: 'Ajustar a rotina de vagas para aceitar vagas com até 2 lacunas obrigatórias' };
  const msg = await o.send(chat.id, { text: 'encaminhe ao Claude', runId: 'e2' });
  assert.equal(msg.provider, 'claude');
  assert.equal(orcaCalls.length, 0);
  assert.match(claudeCalls[0].prompt, /até 2 lacunas obrigatórias/);
  assert.equal(localCalls.length, 1, 'não chamou o modelo local para responder');
  assert.ok(msg.route.reasons.some((r) => /não é projeto/.test(r)));
});

test('"encaminhe ao Claude" com projeto citado continua abrindo o Orca', async () => {
  const { o } = setup();
  const chat = o.create(WORK);
  verdict = { acao: 'conversar', tarefa: 'Ajustar a tela de ajustes da ohara' };
  const msg = await sendOrca(o, chat.id, 'encaminhe ao Claude', 'e3');
  assert.equal(msg.provider, 'orca');
  assert.match(orcaCalls[0].request, /tela de ajustes/, 'o nome do console sai da tarefa, não de "encaminhe"');
});

test('"pode seguir" numa tarefa que não é projeto: o Claude faz no chat, com ferramentas', async () => {
  const { o } = setup();
  const chat = o.create(WORK);
  verdict = { acao: 'claude', tarefa: 'Expandir a busca de vagas e coletar mais vagas por rodada' };
  const msg = await o.send(chat.id, { text: 'pode seguir', runId: 'g1' });
  assert.equal(msg.provider, 'claude');
  assert.equal(orcaCalls.length, 0);
  assert.match(claudeCalls[0].prompt, /Expandir a busca de vagas/);
  const args = claudeCalls[0].args;
  assert.match(args[args.indexOf('--tools') + 1], /Bash/, 'com comandos, para fazer de verdade');
  assert.equal(args[args.indexOf('--permission-mode') + 1], DEFAULT_CONFIG.claude.permissionMode);
  assert.equal(claudeCalls[0].cwd, DEFAULT_CONFIG.defaultCwd);
  assert.equal(localCalls.length, 0);
});

test('"pode seguir" depois de combinar uma tarefa de projeto: abre o Orca', async () => {
  const { o } = setup();
  const chat = o.create(WORK);
  verdict = { acao: 'claude', tarefa: 'Corrigir o botão de salvar na ohara' };
  const msg = await sendOrca(o, chat.id, 'pode seguir', 'g2');
  assert.equal(msg.provider, 'orca');
  assert.match(orcaCalls[0].prompt, /Última mensagem dele: pode seguir/);
});

test('"pode seguir" sem citar o projeto abre o Orca no projeto citado na tarefa resumida', async () => {
  const { o } = setup();
  const chat = o.create(WORK);
  verdict = { acao: 'claude', tarefa: 'Corrigir o envio de contexto da ohara para o Orca' };
  await sendOrca(o, chat.id, 'pode seguir', 'pj1');
  assert.equal(path.basename(orcaCalls[0].cwd).toLowerCase(), 'ohara');
});

test('projeto citado antes na conversa vale quando a tarefa vai para o Orca depois', async () => {
  const { o } = setup();
  const chat = o.create(WORK);
  o.get(chat.id).messages.push(
    { role: 'user', text: 'tô pensando em mudar a tela de ajustes da ohara', at: Date.now() },
    { role: 'assistant', text: 'Boa ideia, o que você quer mudar?', at: Date.now() },
  );
  verdict = { acao: 'conversar', tarefa: 'Mudar a tela de ajustes' };
  await sendOrca(o, chat.id, 'encaminhe ao Claude', 'pj3');
  assert.equal(path.basename(orcaCalls[0].cwd).toLowerCase(), 'ohara');
});

test('"era pra vc ter aberto um terminal no Orca" também conta como pedido explícito', async () => {
  const { o } = setup();
  const chat = o.create(WORK);
  const q = await o.send(chat.id, { text: 'era pra vc ter aberto um terminal no Orca com o claude', runId: 'x1' });
  assert.match(q.text, /ImLaw/);
  assert.equal(localCalls.length, 0);
});

test('pergunta sobre o Claude sem pedir ação fica na conversa', async () => {
  const { o } = setup();
  const chat = o.create(WORK);
  const p = o.send(chat.id, { text: 'qual a diferença entre o claude opus e o sonnet?', runId: 'c1' });
  await tick();
  assert.equal(localCalls.length, 1);
  localCalls[0].finish();
  assert.equal((await p).provider, 'ollama');
  assert.equal(orcaCalls.length, 0);
});

test('decisão do modelo local falhou (null): segue a regra fixa e responde no chat', async () => {
  const { o } = setup();
  const chat = o.create(WORK);
  verdict = null;
  const p = o.send(chat.id, { text: 'me explica o que é uma worktree', runId: 'n1' });
  await tick();
  localCalls[0].finish();
  assert.equal((await p).provider, 'ollama');
});

test('consulta do PC (armazenamento, navegadores) fica com a Ohara-AI, sem perguntar ao roteador nem abrir o Orca', async () => {
  for (const text of ['verifica quanto tenho de armazenamento', 'quais navegadores eu tenho instalados?', 'analisa o que está pesando na memória do pc']) {
    const { o } = setup();
    const chat = o.create(WORK);
    verdict = { acao: 'claude', tarefa: 'verificar o PC' }; // mesmo que o roteador local errasse
    const p = o.send(chat.id, { text, runId: 'pc1' });
    await tick();
    assert.equal(localCalls.length, 1, text);
    localCalls[0].finish();
    const msg = await p;
    assert.equal(msg.provider, 'ollama', text);
    assert.equal(decideCalls.length, 0, text);
    assert.equal(orcaCalls.length, 0, text);
    assert.ok(msg.route.reasons.some((r) => /consulta do PC/.test(r)), text);
  }
});

test('usar um site no navegador vai para o Claude no próprio chat (não é projeto: sem Orca)', async () => {
  const { o } = setup();
  const chat = o.create(WORK);
  const msg = await o.send(chat.id, { text: 'abre o linkedin no chrome e procura vagas', runId: 'pc2' });
  assert.equal(msg.provider, 'claude');
  assert.equal(orcaCalls.length, 0);
  assert.equal(localCalls.length, 0);
  assert.ok(claudeCalls[0].args.includes('--chrome'));
});

test('Ohara-AI chama o Claude no chat quando o modelo local não basta (sem projeto, sem Orca)', async () => {
  const { o, usage } = setup();
  const chat = o.create(WORK);
  verdict = { acao: 'claude_chat', tarefa: '', motivo: 'precisa da cotação de hoje' };
  const msg = await o.send(chat.id, { text: 'analisa os riscos dessa cláusula de multa rescisória', runId: 'cc1' });
  assert.equal(msg.provider, 'claude');
  assert.equal(msg.text, 'resposta do Claude');
  assert.equal(localCalls.length, 0);
  assert.equal(orcaCalls.length, 0);
  assert.equal(claudeCalls.length, 1);
  const args = claudeCalls[0].args;
  assert.equal(args[args.indexOf('--tools') + 1], 'WebSearch,WebFetch', 'só internet, sem arquivos nem comandos');
  assert.ok(args.includes('--no-session-persistence'));
  assert.ok(!args.includes('--add-dir') && !args.includes('--chrome'));
  assert.equal(claudeCalls[0].cwd, os.tmpdir());
  assert.match(claudeCalls[0].prompt, /analisa os riscos dessa cláusula de multa rescisória$/);
  assert.ok(msg.route.reasons.some((r) => /chamou o Claude no chat: precisa da cotação/.test(r)));
  assert.equal(usage.recorded.length, 1, 'gasto do Claude entra no uso');
});

test('Claude no chat: com a cota alta, fica no modelo local', async () => {
  const { o } = setup({ limits: { claude: { fiveHour: 0.95, weekly: 0.2 } } });
  const chat = o.create(WORK);
  verdict = { acao: 'claude_chat', tarefa: '', motivo: 'conta difícil' };
  const p = o.send(chat.id, { text: 'calcula os juros compostos disso', runId: 'cc2' });
  await tick();
  assert.equal(claudeCalls.length, 0);
  localCalls[0].finish();
  const msg = await p;
  assert.equal(msg.provider, 'ollama');
  assert.ok(msg.route.reasons.some((r) => /cota do Claude está em 95%/.test(r)));
});

test('Claude no chat: se o Claude falhar, a Ohara-AI responde', async () => {
  const { o } = setup();
  const chat = o.create(WORK);
  verdict = { acao: 'claude_chat', tarefa: '', motivo: 'texto formal' };
  claudeFail = 'Claude AI usage limit reached';
  const p = o.send(chat.id, { text: 'escreve uma notificação extrajudicial', runId: 'cc3' });
  await tick();
  assert.equal(claudeCalls.length, 1);
  assert.equal(localCalls.length, 1);
  localCalls[0].finish();
  const msg = await p;
  assert.equal(msg.provider, 'ollama');
  assert.ok(!msg.error);
});

// ---- Ohara mais inteligente: pergunta não abre o Orca, consulta o Claude sozinha, briefing e conta lembrada ----

test('"ohara, tem como eu te ensinar...?" é conversa: não vira o projeto da Ohara nem abre o Orca', async () => {
  const { o } = setup();
  o.projCache = { root: DEFAULT_CONFIG.workspaceRoot, at: Date.now(), list: [{ name: 'ohara', path: WORK, self: true }] };
  const chat = o.create(WORK);
  const p = o.send(chat.id, { text: 'ohara vc como uma IA Ollama tem como eu te ensinar a fazer coisas ou adicionar ?', runId: 'q1' });
  await tick();
  assert.equal(decideCalls.length, 1, 'a Ohara-AI decidiu, não a regra fixa');
  assert.equal(localCalls.length, 1);
  localCalls[0].finish();
  const msg = await p;
  assert.equal(msg.provider, 'ollama');
  assert.equal(orcaCalls.length, 0);
});

test('a Ohara-AI não sabia: primeiro pesquisa na internet sozinha e, se resolver, o Claude nem é chamado', async () => {
  const { o } = setup();
  const chat = o.create(WORK);
  const p = o.send(chat.id, { text: 'qual a diferença entre o HTTP/3 e o QUIC?', runId: 'k0' });
  await tick();
  localCalls[0].consult = 'detalhe técnico que não sei';
  localCalls[0].answer = '';
  localCalls[0].finish();
  await tick();
  assert.equal(localCalls.length, 2, 'tentou de novo, com internet');
  assert.equal(localCalls[1].opts.web, true);
  localCalls[1].answer = 'O QUIC é o transporte; o HTTP/3 roda em cima dele. (fonte: Wikipédia)';
  localCalls[1].finish();
  const msg = await p;
  assert.equal(claudeCalls.length, 0);
  assert.equal(msg.provider, 'ollama');
  assert.match(msg.text, /QUIC é o transporte/);
  assert.ok(msg.route.reasons.some((r) => /pesquisou na internet e respondeu sozinha/.test(r)));
});

test('a Ohara-AI já tinha pesquisado e não sabia: não repete, pergunta ao Claude', async () => {
  const { o } = setup();
  const chat = o.create(WORK);
  const p = o.send(chat.id, { text: 'qual a diferença entre o HTTP/3 e o QUIC?', runId: 'k1b' });
  await tick();
  Object.assign(localCalls[0], { consult: 'não achei', answer: '', webTried: true });
  localCalls[0].finish();
  const msg = await p;
  assert.equal(localCalls.length, 1);
  assert.equal(claudeCalls.length, 1);
  assert.equal(msg.provider, 'claude');
});

test('a Ohara-AI não sabia nem pesquisando: pergunta ao Claude sozinha e mostra a resposta dele', async () => {
  const { o } = setup();
  const chat = o.create(WORK);
  const p = o.send(chat.id, { text: 'qual a diferença entre o HTTP/3 e o QUIC?', runId: 'k1' });
  await tick();
  localCalls[0].consult = 'detalhe técnico que não sei';
  localCalls[0].answer = '';
  localCalls[0].finish();
  await tick();
  localCalls[1].consult = 'ainda não sei';
  localCalls[1].answer = '';
  localCalls[1].finish();
  const msg = await p;
  assert.equal(claudeCalls.length, 1);
  assert.equal(msg.text, 'resposta do Claude');
  assert.equal(msg.provider, 'claude');
  assert.ok(msg.route.reasons.some((r) => /não sabia e consultou o Claude/.test(r)));
  assert.ok(msg.tools.some((t) => /consultando o Claude/.test(t)));
});

test('não sabia e o Claude falhou: fica a resposta honesta do modelo local, sem a marcação', async () => {
  const { o } = setup();
  claudeFail = 'sem login';
  const chat = o.create(WORK);
  const p = o.send(chat.id, { text: 'qual a diferença entre o HTTP/3 e o QUIC?', runId: 'k2' });
  await tick();
  Object.assign(localCalls[0], { consult: 'não sei', answer: '', webTried: true });
  localCalls[0].finish();
  const msg = await p;
  assert.equal(msg.provider, 'ollama');
  assert.match(msg.text, /Não sei responder isso com segurança/);
  assert.doesNotMatch(msg.text, /\[\[/);
});

test('briefing: o Orca abre com branch e título do assunto, objetivo e contexto analisados, e no projeto deduzido', async () => {
  const { o } = setup();
  const chat = o.create(WORK);
  briefResult = {
    titulo: 'Roteamento da Ohara',
    branch: 'fix/ohara-roteamento-orca',
    projeto: 'ohara',
    projectPath: WORK,
    objetivo: 'Parar de abrir o Orca para perguntas sobre a própria Ohara.',
    contexto: 'Ele perguntou se dava para ensinar a Ohara e ela abriu o Orca no projeto errado.',
    criterios: ['pergunta sobre ela fica na conversa'],
    duvidas: [],
  };
  const msg = await sendOrca(o, chat.id, 'abre o orca ai pra eu fala da sua burrice', 'b1');
  assert.equal(briefCalls.length, 1, 'o briefing roda uma vez, mesmo com a pergunta da conta no meio');
  assert.equal(orcaCalls.length, 1);
  assert.equal(orcaCalls[0].branch, 'fix/ohara-roteamento-orca');
  assert.equal(orcaCalls[0].title, 'Roteamento da Ohara');
  assert.match(orcaCalls[0].prompt, /Objetivo: Parar de abrir o Orca/);
  assert.match(orcaCalls[0].prompt, /Pronto quando:\n- pergunta sobre ela fica na conversa/);
  assert.match(orcaCalls[0].prompt, /Mensagem original do Gabriel:\nabre o orca ai pra eu fala da sua burrice/);
  assert.match(orcaCalls[0].prompt, /Vá a fundo antes de mexer/);
  assert.equal(msg.provider, 'orca');
});

test('sem briefing (modelo local e Claude falharam), o pedido segue como veio', async () => {
  const { o } = setup();
  claudeFail = 'fora';
  const chat = o.create(WORK);
  await sendOrca(o, chat.id, 'corrige o bug do login na ohara', 'b2');
  assert.equal(orcaCalls[0].branch, null);
  assert.match(orcaCalls[0].prompt, /Pedido do Gabriel:\ncorrige o bug do login na ohara/);
});

test('a conta escolhida fica lembrada: o próximo console no mesmo projeto não pergunta de novo', async () => {
  const { o } = setup();
  const chat = o.create(WORK);
  await sendOrca(o, chat.id, 'corrige o bug do login na ohara', 'a1', 'imlaw');
  const other = o.create(WORK);
  const msg = await o.send(other.id, { text: 'corrige o bug do cadastro na ohara', runId: 'a2' });
  assert.doesNotMatch(msg.text, /Responda "imlaw" ou "pessoal"/);
  assert.equal(orcaCalls.length, 2);
  assert.equal(orcaCalls[1].account, 'imlaw');
});

test('cumprimento ("oi ohara, tudo bem?") vai direto para a Ohara-AI, sem gastar a chamada de decisão', async () => {
  const { o } = setup();
  const chat = o.create(WORK);
  const p = o.send(chat.id, { text: 'oi ohara, tudo bem?', runId: 's1' });
  await tick();
  assert.equal(decideCalls.length, 0);
  localCalls[0].finish();
  assert.equal((await p).provider, 'ollama');
  // Com pedido junto não é só cumprimento: segue o fluxo normal.
  const p2 = o.send(chat.id, { text: 'bom dia, me explica como funciona o roteamento', runId: 's2' });
  await tick();
  assert.equal(decideCalls.length, 1);
  localCalls[1].finish();
  await p2;
});

// ---- Ações da Ohara-AI no PC: o arriscado espera o "Confirmar" ----

// PowerShell e programas falsos para as ações (nada toca o PC de verdade).
function actionSetup() {
  const ran = [];
  const actionCtx = {
    ps: async (script) => {
      ran.push(script);
      return { encontrados: 1, ainda_abertos: 0 };
    },
    exec: async (file, args) => ran.push([file, ...args].join(' ')),
    open: async () => {},
    schedule: (t, ms) => Date.now() + ms,
  };
  return { ...setup({ actionCtx }), ran };
}
const FECHAR = { name: 'fechar_programa', args: { nome: 'chrome' }, resumo: 'Fechar chrome' };

async function askAction(o, chatId, text = 'fecha o chrome', runId = 'pa1') {
  const p = o.send(chatId, { text, runId });
  await tick();
  const call = localCalls.at(-1);
  call.answer = 'Vou fechar o Chrome. Confirma?';
  call.pending = [FECHAR];
  call.finish();
  return p;
}

test('pedido de ação no PC fica com a Ohara-AI (sem Orca nem decisão) e o arriscado vira pendente', async () => {
  const { o, ran } = actionSetup();
  const chat = o.create(WORK);
  const msg = await askAction(o, chat.id);
  assert.equal(orcaCalls.length, 0);
  assert.equal(decideCalls.length, 0);
  assert.ok(localCalls[0].opts.actionCtx, 'o chat local recebeu o contexto das ações');
  assert.equal(msg.provider, 'ollama');
  assert.ok(msg.route.reasons.some((r) => /ação no PC/.test(r)));
  assert.equal(msg.pcActions.length, 1);
  assert.equal(msg.pcActions[0].status, 'pending');
  assert.equal(ran.length, 0, 'nada rodou antes de confirmar');
});

test('sem pedir confirmação no texto, a Ohara acrescenta o pedido de confirmação', async () => {
  const { o } = actionSetup();
  const chat = o.create(WORK);
  const p = o.send(chat.id, { text: 'fecha o chrome', runId: 'pa2' });
  await tick();
  localCalls[0].answer = 'Ok!';
  localCalls[0].pending = [FECHAR];
  localCalls[0].finish();
  const msg = await p;
  assert.match(msg.text, /Para fazer: \*\*Fechar chrome\*\*\. Confirme no botão ou responda "confirma"\./);
});

test('"confirma" executa a ação guardada, sem passar pela IA', async () => {
  const { o, ran } = actionSetup();
  const chat = o.create(WORK);
  const asked = await askAction(o, chat.id);
  const r = await o.send(chat.id, { text: 'confirma', runId: 'pa3' });
  assert.equal(localCalls.length, 1, 'a confirmação não chamou o modelo');
  assert.equal(r.provider, 'local');
  assert.match(r.text, /Pronto: fechei chrome/);
  assert.equal(asked.pcActions[0].status, 'done');
  assert.ok(ran.some((s) => /Get-Process/.test(s)));
});

test('"não, cancela" descarta e não roda nada', async () => {
  const { o, ran } = actionSetup();
  const chat = o.create(WORK);
  const asked = await askAction(o, chat.id);
  const r = await o.send(chat.id, { text: 'não, cancela', runId: 'pa4' });
  assert.match(r.text, /não vou fechar chrome/);
  assert.equal(asked.pcActions[0].status, 'cancelled');
  assert.equal(ran.length, 0);
});

test('botão Confirmar: roda o que está guardado; pedido vencido (10 min) não roda', async () => {
  const { o, ran } = actionSetup();
  const chat = o.create(WORK);
  const asked = await askAction(o, chat.id);
  const done = await o.confirmPcAction(chat.id, asked.id, 0);
  assert.equal(done.status, 'done');
  await assert.rejects(() => o.confirmPcAction(chat.id, asked.id, 5), /não encontrada/);
  const again = await askAction(o, chat.id, 'fecha o chrome de novo', 'pa6');
  again.pcActions[0].at = Date.now() - 11 * 60_000;
  const before = ran.length;
  await assert.rejects(() => o.confirmPcAction(chat.id, again.id, 0), /expirou/);
  assert.equal(again.pcActions[0].status, 'expired');
  assert.equal(ran.length, before);
});

test('mensagem comum com uma ação pendente segue para a IA normalmente', async () => {
  const { o } = actionSetup();
  const chat = o.create(WORK);
  await askAction(o, chat.id);
  const p = o.send(chat.id, { text: 'antes disso, qual a capital da França?', runId: 'pa7' });
  await tick();
  assert.equal(localCalls.length, 2);
  localCalls[1].finish();
  await p;
});

// ---- Autoaprendizado: o que precisou do Claude vira capacidade da Ohara-AI ----

test('"instala o VLC" fica com a Ohara-AI (winget, com confirmação): sem Claude e sem Orca', async () => {
  const { o } = setup();
  const chat = o.create(WORK);
  const p = o.send(chat.id, { text: 'instala o VLC pra mim', runId: 'ag1' });
  await tick();
  assert.equal(localCalls.length, 1);
  localCalls[0].finish();
  const msg = await p;
  assert.equal(msg.provider, 'ollama');
  assert.equal(claudeCalls.length + orcaCalls.length, 0);
});

test('comando sem projeto que ela não tem como ação ("roda um script") vai para o Claude no chat, sem Orca', async () => {
  const { o } = setup();
  const chat = o.create(WORK);
  const msg = await o.send(chat.id, { text: 'executa o powershell e ativa o modo de desempenho máximo', runId: 'ag2' });
  assert.equal(msg.provider, 'claude');
  assert.equal(orcaCalls.length, 0);
  assert.match(claudeCalls[0].args[claudeCalls[0].args.indexOf('--tools') + 1], /Bash/);
});

test('pergunta sobre commits de um projeto: a Ohara-AI consulta o git sozinha, sem abrir o Orca', async () => {
  const { o } = setup();
  const chat = o.create(WORK);
  const p = o.send(chat.id, { text: 'quantos commits foram feitos no projeto Imlaw nas ultimas 24 horas', runId: 'git1' });
  await tick();
  assert.equal(localCalls.length, 1);
  assert.equal(decideCalls.length, 0, 'nem pergunta ao roteador');
  localCalls[0].finish();
  const msg = await p;
  assert.equal(msg.provider, 'ollama');
  assert.equal(orcaCalls.length, 0);
  assert.ok(msg.route.reasons.some((r) => /consulta de projeto/.test(r)));
});

test('pesquisa na internet sem site logado fica com a Ohara-AI', async () => {
  const { o } = setup();
  const chat = o.create(WORK);
  const p = o.send(chat.id, { text: 'pesquisa as notícias de hoje sobre a selic', runId: 'web1' });
  await tick();
  assert.equal(localCalls.length, 1);
  localCalls[0].finish();
  const msg = await p;
  assert.equal(msg.provider, 'ollama');
  assert.equal(claudeCalls.length + orcaCalls.length, 0);
});

test('sempre que usa o Claude, ele avalia se a Ohara-AI daria conta; com [[aprendizado]] a Ohara se altera sozinha', async () => {
  const notes = [];
  const { o } = setup({ repoClean: async () => true, notify: (t, b) => notes.push([t, b]) });
  const chat = o.create(WORK);
  verdict = { acao: 'claude_chat', tarefa: '', motivo: 'não sei' };
  claudeAnswer = 'Seu IP local é 192.168.0.10.\n[[aprendizado: criar ferramenta de leitura do IP local em pc-tools]]';
  const msg = await o.send(chat.id, { text: 'resume a lei do inquilinato pra mim', runId: 'l1' });
  const sys = claudeCalls[0].args[claudeCalls[0].args.indexOf('--append-system-prompt') + 1];
  assert.match(sys, /poderia ter resolvido este pedido sozinha/);
  assert.equal(msg.text, 'Seu IP local é 192.168.0.10.', 'a marcação não aparece');
  await o.learnQueue;
  assert.equal(claudeCalls.length, 2, 'segunda chamada: o Claude ajustando o código da Ohara');
  assert.equal(claudeCalls[1].cwd, DEFAULT_CONFIG.selfRepo);
  assert.match(claudeCalls[1].prompt, /criar ferramenta de leitura do IP local/);
  assert.match(claudeCalls[1].prompt, /resume a lei do inquilinato pra mim/);
  assert.match(claudeCalls[1].prompt, /npm test/);
  assert.match(claudeCalls[1].prompt, /Não dê push/);
  assert.equal(msg.selfLearn.status, 'aprendido');
  assert.equal(notes.length, 1);

  // O mesmo aprendizado não roda de novo.
  await o.send(chat.id, { text: 'e o CDB?', runId: 'l2' });
  await o.learnQueue;
  assert.equal(claudeCalls.length, 3);
});

test('aprendizado com o repositório da Ohara sujo fica adiado, sem mexer em nada', async () => {
  const { o } = setup({ repoClean: async () => false });
  const chat = o.create(WORK);
  verdict = { acao: 'claude_chat', tarefa: '', motivo: 'x' };
  claudeAnswer = 'Feito.\n[[aprendizado: ação de esvaziar a lixeira em pc-actions]]';
  const msg = await o.send(chat.id, { text: 'resume a lei do inquilinato', runId: 'l3' });
  await o.learnQueue;
  assert.equal(claudeCalls.length, 1);
  assert.equal(msg.selfLearn.status, 'adiado');
});

test('sem [[aprendizado]] (precisava mesmo do Claude) ou com o autoaprendizado desligado, nada muda no código', async () => {
  const { o } = setup({ repoClean: async () => true });
  const chat = o.create(WORK);
  verdict = { acao: 'claude_chat', tarefa: '', motivo: 'cotação' };
  await o.send(chat.id, { text: 'analisa os riscos dessa cláusula de multa rescisória', runId: 'l4' });
  assert.equal(o.learnQueue, undefined);

  const cfg = structuredClone(DEFAULT_CONFIG);
  cfg.ollama.autoLearn = false;
  const { o: o2 } = setup({ repoClean: async () => true, getConfig: () => cfg });
  const c2 = o2.create(WORK);
  verdict = { acao: 'claude_chat', tarefa: '', motivo: 'x' };
  claudeAnswer = 'Ok.\n[[aprendizado: algo]]';
  const msg = await o2.send(c2.id, { text: 'faz algo', runId: 'l5' });
  const sys = claudeCalls[0].args[claudeCalls[0].args.indexOf('--append-system-prompt') + 1];
  assert.doesNotMatch(sys, /aprendizado/);
  assert.equal(msg.text, 'Ok.');
  assert.equal(o2.learnQueue, undefined);
});
