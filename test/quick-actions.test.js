const test = require('node:test');
const assert = require('node:assert');
const { parseQuickAction, runQuickAction, matchStartApp, googleUrl } = require('../src/core/quick-actions');

test('reconhece pedidos de abrir app ou site', () => {
  assert.deepEqual(parseQuickAction('abre o Spotify'), { type: 'open', target: 'spotify' });
  assert.deepEqual(parseQuickAction('Abra a calculadora.'), { type: 'open', target: 'calculadora' });
  assert.deepEqual(parseQuickAction('abrir o vs code pra mim'), { type: 'open', target: 'vs code' });
  assert.deepEqual(parseQuickAction('inicia o Discord'), { type: 'open', target: 'discord' });
});

test('reconhece pesquisas no Google mantendo o texto original', () => {
  assert.deepEqual(parseQuickAction('pesquisa no Google receita de pão de queijo'), { type: 'google', query: 'receita de pão de queijo' });
  assert.deepEqual(parseQuickAction('busca na internet sobre preço do dólar hoje'), { type: 'google', query: 'preço do dólar hoje' });
  assert.deepEqual(parseQuickAction('procura horário do jogo do Flamengo no google'), { type: 'google', query: 'horário do jogo do Flamengo' });
  assert.deepEqual(parseQuickAction('googla clima em São Paulo'), { type: 'google', query: 'clima em São Paulo' });
});

test('deixa para a IA o que não é uma ação simples', () => {
  for (const t of [
    'abre o Spotify e toca rock',
    'abre a pasta do projeto ohara',
    'pesquisa as melhores bibliotecas de gráfico para React e compara',
    'qual a capital da Austrália?',
    'abre o arquivo README e corrige os erros',
  ]) assert.equal(parseQuickAction(t), null, t);
});

test('escolhe o app certo do menu Iniciar', () => {
  const apps = [
    { Name: 'Spotify', AppID: 'SpotifyAB.Spotify' },
    { Name: 'Discord', AppID: 'com.squirrel.Discord.Discord' },
    { Name: 'Uninstall Discord', AppID: 'x' },
    { Name: 'Visual Studio Code', AppID: 'vscode' },
    { Name: 'Visual Studio Code - Insiders', AppID: 'insiders' },
    { Name: 'OBS Studio', AppID: 'obs' },
  ];
  assert.equal(matchStartApp('spotify', apps).AppID, 'SpotifyAB.Spotify');
  assert.equal(matchStartApp('discord', apps).AppID, 'com.squirrel.Discord.Discord');
  assert.equal(matchStartApp('Visual Studio Code', apps).AppID, 'vscode');
  assert.equal(matchStartApp('obs', apps).AppID, 'obs');
  assert.equal(matchStartApp('photoshop', apps), null);
});

test('monta a URL de busca do Google', () => {
  assert.equal(googleUrl('pão de queijo & café'), 'https://www.google.com/search?q=p%C3%A3o%20de%20queijo%20%26%20caf%C3%A9');
});

test('aceita "abriu", como o Whisper às vezes transcreve "abre"', () => {
  assert.deepEqual(parseQuickAction('abriu o Spotify.'), { type: 'open', target: 'spotify' });
});

test('navegador: pesquisa no Google quando o navegador é dito', () => {
  assert.deepEqual(parseQuickAction('abre o navegador e pesquisa receita de bolo'), { type: 'google', query: 'receita de bolo' });
  assert.deepEqual(parseQuickAction('no chrome, pesquisa preço da PS5'), { type: 'google', query: 'preço da PS5' });
  assert.deepEqual(parseQuickAction('pesquisa Copa do Mundo no navegador'), { type: 'google', query: 'Copa do Mundo' });
  assert.equal(parseQuickAction('pesquisa a taxa selic'), null, 'sem navegador dito: a Ohara-AI pesquisa e responde no chat');
});

test('navegador: busca dentro de sites', () => {
  assert.deepEqual(parseQuickAction('pesquisa lofi no youtube'), { type: 'search', site: 'youtube', query: 'lofi' });
  assert.deepEqual(parseQuickAction('toca Legião Urbana no YouTube'), { type: 'search', site: 'youtube', query: 'Legião Urbana' });
  assert.deepEqual(parseQuickAction('procura no mercado livre fone bluetooth'), { type: 'search', site: 'mercado livre', query: 'fone bluetooth' });
  assert.deepEqual(parseQuickAction('abre o youtube e pesquisa tutorial de excel'), { type: 'search', site: 'youtube', query: 'tutorial de excel' });
  assert.deepEqual(parseQuickAction('abre o google maps e procura padaria perto de mim'), { type: 'search', site: 'google maps', query: 'padaria perto de mim' });
});

test('navegador: endereços, sites conhecidos e site pelo nome', () => {
  assert.deepEqual(parseQuickAction('entra no g1.globo.com'), { type: 'url', url: 'https://g1.globo.com' });
  assert.deepEqual(parseQuickAction('abre https://GitHub.com/Foo/Bar'), { type: 'url', url: 'https://GitHub.com/Foo/Bar' });
  assert.deepEqual(parseQuickAction('vai no gmail'), { type: 'open', target: 'gmail' });
  assert.deepEqual(parseQuickAction('abre o gmail no chrome'), { type: 'open', target: 'gmail' });
  assert.deepEqual(parseQuickAction('abre o site do youtube'), { type: 'open', target: 'youtube' });
  assert.deepEqual(parseQuickAction('acessa o site da Caixa'), { type: 'site', name: 'Caixa' });
  assert.deepEqual(parseQuickAction('abre uma aba nova no chrome'), { type: 'url', url: 'https://www.google.com' });
  assert.notEqual(parseQuickAction('abre o relatorio.pdf')?.type, 'url', 'arquivo não é endereço');
});

test('navegador: tarefa de vários passos, vagas e site logado seguem para a IA', () => {
  for (const t of [
    'abre o linkedin no chrome e procura vagas',
    'pesquisa vagas de react no linkedin',
    'pesquisa notebook na amazon e me diz o mais barato',
    'preenche o projeto no meu perfil do LinkedIn',
    'vai chover amanhã?',
    'abre o site da caixa e baixa meu extrato',
  ]) assert.equal(parseQuickAction(t), null, t);
});

test('site pelo nome: abre o primeiro resultado oficial; sem resultado, a busca no Google', async () => {
  const opened = [];
  const openExternal = async (u) => opened.push(u);
  const search = async () => ({ resultados: [{ url: 'https://pt.wikipedia.org/wiki/Caixa' }, { url: 'https://www.caixa.gov.br/' }] });
  const r = await runQuickAction({ type: 'site', name: 'Caixa' }, { openExternal, search });
  assert.equal(opened[0], 'https://www.caixa.gov.br/');
  assert.equal(r.text, 'Abrindo o site de Caixa (caixa.gov.br).');
  const r2 = await runQuickAction({ type: 'site', name: 'Caixa' }, { openExternal, search: async () => ({ resultados: [] }) });
  assert.match(opened[1], /^https:\/\/www\.google\.com\/search/);
  assert.match(r2.text, /abri a busca no Google/);
});
