const test = require('node:test');
const assert = require('node:assert');
const w = require('../src/core/web-tools');
const a = require('../src/core/pc-actions');

const fakeFetch = (routes) => async (url) => {
  const hit = Object.entries(routes).find(([k]) => url.includes(k));
  if (!hit) return { ok: false, status: 404, text: async () => '', json: async () => ({}) };
  const body = typeof hit[1] === 'function' ? hit[1](url) : hit[1];
  return { ok: true, status: 200, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)), json: async () => body };
};

const BING = `<li class="b_algo"><h2><a href="https://www.bing.com/ck/a?!&amp;p=x&amp;u=a1${Buffer.from('https://www.bcb.gov.br/selic').toString('base64url')}&amp;ntb=1"><strong>Taxa Selic</strong> hoje</a></h2><div><p>A Selic est&#225; em 13,75%. …<a class="b_algoReadMore" href="x">Leia mais</a></p></div></li>`;

test('pesquisa: lê os resultados do Bing com o link real e o trecho', async () => {
  const r = await w.pesquisar_web({ consulta: 'selic hoje' }, { fetchImpl: fakeFetch({ 'bing.com/search': BING }) });
  assert.equal(r.fonte, 'Bing');
  assert.deepEqual(r.resultados[0], { titulo: 'Taxa Selic hoje', url: 'https://www.bcb.gov.br/selic', trecho: 'A Selic está em 13,75%. …' });
});

test('pesquisa: Bing bloqueado ou vazio → tenta o DuckDuckGo; anúncio fica de fora', async () => {
  const ddg = '<a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fduckduckgo.com%2Fy.js%3Fad_provider%3Dx">Anúncio</a></div>'
    + '<a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexemplo.com.br%2Fa&amp;rut=1">Exemplo</a><a class="result__snippet" href="x">Trecho <b>bom</b></a>';
  const r = await w.pesquisar_web({ consulta: 'x' }, { fetchImpl: fakeFetch({ 'bing.com/search': '<html>nada</html>', 'duckduckgo.com/html': ddg }) });
  assert.equal(r.fonte, 'DuckDuckGo');
  assert.deepEqual(r.resultados, [{ titulo: 'Exemplo', url: 'https://exemplo.com.br/a', trecho: 'Trecho bom' }]);
  const none = await w.pesquisar_web({ consulta: 'x' }, { fetchImpl: fakeFetch({}) });
  assert.equal(none.resultados.length, 0);
  assert.match(none.aviso, /Bing: .*DuckDuckGo/);
});

test('ler página: texto sem scripts e menus; rede local é recusada', async () => {
  const html = '<html><head><title>Notícia</title><script>x()</script></head><body><nav>Menu</nav><p>Primeiro &amp; parágrafo.</p><p>Segundo.</p></body></html>';
  const r = await w.ler_pagina({ url: 'https://site.com/n' }, { fetchImpl: fakeFetch({ 'site.com': html }) });
  assert.equal(r.titulo, 'Notícia');
  assert.equal(r.texto, 'Primeiro & parágrafo.\nSegundo.');
  const bad = await w.runWebTool('ler_pagina', { url: 'http://192.168.0.1/admin' });
  assert.match(bad.erro, /internet pública/);
  assert.match((await w.runWebTool('ler_pagina', { url: 'file:///c:/x' })).erro, /endereço inválido/);
});

test('cotação: nomes viram códigos e o real fica de fora', async () => {
  let asked = '';
  const r = await w.cotacao({ moedas: 'dólar, bitcoin, BRL' }, {
    fetchImpl: fakeFetch({ awesomeapi: (url) => { asked = url; return { USDBRL: { name: 'Dólar/Real', bid: '5.6', ask: '5.61', pctChange: '-0.5', create_date: '2026-12-09' } }; } }),
  });
  assert.match(asked, /USD-BRL,BTC-BRL$/);
  assert.deepEqual(r.cotacoes[0], { moeda: 'Dólar/Real', compra: 5.6, venda: 5.61, variacaoDia: '-0.50%', atualizado: '2026-12-09' });
});

test('clima: acha a cidade e devolve agora e a previsão', async () => {
  const r = await w.clima({ cidade: 'Campinas', dias: 1 }, {
    fetchImpl: fakeFetch({
      'geocoding-api': { results: [{ name: 'Campinas', admin1: 'São Paulo', country: 'Brasil', latitude: -22.9, longitude: -47 }] },
      'api.open-meteo.com': { current: { temperature_2m: 28, apparent_temperature: 30, relative_humidity_2m: 60, wind_speed_10m: 10, weather_code: 3 }, daily: { time: ['2026-12-09'], temperature_2m_min: [19], temperature_2m_max: [29], precipitation_probability_max: [90], weather_code: [95] } },
    }),
  });
  assert.equal(r.local, 'Campinas, São Paulo, Brasil');
  assert.equal(r.agora.tempo, 'nublado');
  assert.deepEqual(r.previsao[0], { dia: '2026-12-09', min: '19°C', max: '29°C', chuva: '90%', tempo: 'trovoada' });
});

test('projeto (git): acha o repositório pelo nome e resume commits, branch e alterações', async () => {
  const repos = ['C:\\repositorios\\ImLaw\\imlaw-web', 'C:\\repositorios\\Projetos-Pessoais\\ohara'];
  const calls = [];
  const gitImpl = async (dir, args) => {
    calls.push([dir, args[0]]);
    if (args[0] === 'rev-parse') return 'main';
    if (args[0] === 'status') return ' M a.js\n?? b.js';
    if (args.includes('-1')) return 'abc|Gabriel|2 hours ago|Último';
    return 'abc|Gabriel|2 hours ago|HEAD -> main|Último\ndef|Ana|5 hours ago||Primeiro';
  };
  const r = await w.projeto_git({ projeto: 'imlaw', horas: 24 }, { workspaceRoot: 'C:\\repositorios', repos, gitImpl });
  assert.equal(r.projeto, 'imlaw-web');
  assert.equal(r.branchAtual, 'main');
  assert.equal(r.totalCommits, 2);
  assert.equal(r.commits[1].autor, 'Ana');
  assert.equal(r.alteracoesNaoCommitadas, 2);
  assert.ok(calls.every(([d]) => d === repos[0]));
  const missing = await w.projeto_git({ projeto: 'xyz' }, { workspaceRoot: 'C:\\repositorios', repos, gitImpl });
  assert.match(missing.erro, /não achei/);
  assert.deepEqual(missing.projetos, ['imlaw-web', 'ohara']);
});

test('quando usar: internet para informação atual; git só para pergunta sobre o projeto (não para mudar)', () => {
  assert.equal(w.asksWeb('quanto está o dólar hoje?'), true);
  assert.equal(w.asksWeb('vai chover amanhã em Campinas?'), true);
  assert.equal(w.asksWeb('quem é você?'), false);
  assert.equal(w.asksWeb('qual o último commit do projeto?'), false);
  assert.deepEqual(w.guessWebTools('cotação do euro e do bitcoin'), [{ name: 'cotacao', args: { moedas: 'euro,bitcoin' } }]);
  assert.equal(w.asksProjectInfo('quantos commits foram feitos no projeto Imlaw nas ultimas 24 horas'), true);
  assert.equal(w.asksProjectInfo('qual a branch atual da ohara?'), true);
  assert.equal(w.asksProjectInfo('faz commit das alterações na ohara'), false);
  assert.equal(w.asksProjectInfo('corrige o bug e faz o commit'), false);
});

test('programas (winget): instalar e atualizar pedem confirmação; buscar é livre; "instalado" é só consulta', async () => {
  assert.deepEqual(a.actionToolsFor('instala o VLC pra mim'), ['buscar_programa', 'instalar_programa']);
  assert.deepEqual(a.actionToolsFor('atualiza todos os programas'), ['buscar_programa', 'atualizar_programas']);
  assert.deepEqual(a.actionToolsFor('tenho o chrome instalado?'), []);
  assert.deepEqual(a.actionToolsFor('instala as dependências do projeto'), []);
  assert.equal(a.riskOf('instalar_programa', { id: 'VideoLAN.VLC' }), 'confirmar');
  assert.equal(a.riskOf('atualizar_programas', {}), 'confirmar');
  assert.equal(a.riskOf('buscar_programa', { nome: 'vlc' }), 'livre');

  const ran = [];
  const ctx = { exec: async (file, args, opts) => { ran.push([file, args, opts]); return ''; } };
  const pending = [];
  const r = await a.requestAction('instalar_programa', { id: 'VideoLAN.VLC' }, { ctx, pending });
  assert.equal(r.status, 'aguardando_confirmacao');
  assert.equal(ran.length, 0, 'nada roda antes de ele confirmar');
  assert.equal(pending[0].resumo, 'Instalar VideoLAN.VLC pelo winget');
  const done = await a.executeAction('instalar_programa', { id: 'VideoLAN.VLC' }, ctx);
  assert.equal(done.feito, 'instalei VideoLAN.VLC');
  assert.deepEqual(ran[0][1].slice(0, 4), ['install', '--id', 'VideoLAN.VLC', '--exact']);
  assert.ok(ran[0][2].timeout >= 10 * 60_000, 'instalação tem tempo de sobra');
  const bad = await a.requestAction('instalar_programa', { id: 'vlc & del C:\\' }, { ctx, pending: [] });
  assert.match(bad.erro, /inválido/);
});

test('winget search: a tabela vira lista com nome, id e versão', () => {
  const out = [
    '   - \r  \\ \r',
    'Nome                       ID                         Versão     Correspondência Origem',
    '----------------------------------------------------------------------------------------',
    'VLC media player           VideoLAN.VLC               3.0.24     Moniker: vlc    winget',
    'pympress                   Cimbali.pympress           1.8.6      Tag: vlc        winget',
  ].join('\n');
  assert.deepEqual(a.parseWinget(out), [
    { nome: 'VLC media player', id: 'VideoLAN.VLC', versao: '3.0.24' },
    { nome: 'pympress', id: 'Cimbali.pympress', versao: '1.8.6' },
  ]);
});

test('instalar sem o modelo: acha o nome no pedido, escolhe o pacote oficial do winget e deixa esperando a confirmação', async () => {
  assert.equal(a.installTarget('instala o 7zip pra mim'), '7zip');
  assert.equal(a.installTarget('baixa e instala o VLC'), 'vlc');
  assert.equal(a.installTarget('instalar o programa obs studio'), 'obs studio');
  assert.equal(a.installTarget('instala isso'), null);
  assert.equal(a.installTarget('instala as dependências do projeto'), null);

  const found = [
    { nome: 'VLC', id: 'XPDM1ZW6815MQM', versao: 'Unknown' },
    { nome: 'VLC media player', id: 'VideoLAN.VLC', versao: '3.0.24' },
    { nome: 'pympress', id: 'Cimbali.pympress', versao: '1.8.6' },
  ];
  assert.equal(a.pickPackage(found, 'vlc').id, 'VideoLAN.VLC', 'o da loja (sem ponto) fica de fora');

  const ran = [];
  const ctx = { exec: async (file, args) => { ran.push(args[0]); return 'Nome              ID            Versão  Origem\n------------------------------------------------\nVLC media player  VideoLAN.VLC  3.0.24  winget'; } };
  const r = await a.prepareInstall('instala o vlc pra mim', ctx);
  assert.deepEqual(ran, ['search'], 'só buscou; instalar espera a confirmação');
  assert.equal(r.pending[0].name, 'instalar_programa');
  assert.equal(r.pending[0].args.id, 'VideoLAN.VLC');
  assert.match(r.text, /VLC media player.*VideoLAN\.VLC.*confirma/s);

  const none = await a.prepareInstall('instala o xyzabc', { exec: async () => 'Nenhum pacote encontrado' });
  assert.equal(none.pending.length, 0);
  assert.match(none.text, /Não achei "xyzabc"/);
});
