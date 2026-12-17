// I.Merca — Backend centralizado (SaaS)
// Versão 2.7 — 2026-12-17
//
// ARQUITETURA:
//   - Este script fica implantado UMA VEZ na sua conta Google (Wellington)
//   - Você mantém uma "planilha master" com todos os clientes
//   - Cada cliente tem sua própria planilha Sheets (dados 100% isolados)
//   - Todo request vem com um token → GAS abre a planilha certa
//   - Para atualizar código: muda aqui, todos os clientes recebem na hora
//
// CONFIGURAÇÃO INICIAL (fazer UMA VEZ — via Script Properties, não no código):
//   1. No editor Apps Script: Projeto > Configurações > Propriedades do script
//   2. Adicione duas propriedades:
//        MASTER_SHEET_ID  →  ID da sua planilha master (da URL do Sheets)
//        ADMIN_TOKEN      →  UUID gerado por: Logger.log(Utilities.getUuid())
//   3. Implante: Implantar > Nova implantação > Web app
//        Executar como: Eu (sua conta Google)
//        Quem tem acesso: Qualquer pessoa
//   4. Rode inicializarMaster() uma vez para criar as abas da master
//   5. Para cada cliente novo: chame adminCadastrarCliente() ou use a API admin
//
// ATUALIZAR CÓDIGO: cole o novo backend.gs, salve e reimplante — sem reeditar nada.
// As credenciais ficam nas Script Properties e nunca somem.

// ─────────────────────────────────────────
// CREDENCIAIS — lidas de Script Properties (configurar uma vez no painel do GAS)
// ─────────────────────────────────────────

var _props          = PropertiesService.getScriptProperties().getProperties();
var MASTER_SHEET_ID = _props['MASTER_SHEET_ID'] || '';
var ADMIN_TOKEN     = _props['ADMIN_TOKEN']     || '';

// ─────────────────────────────────────────
// ROTEADOR PRINCIPAL
// ─────────────────────────────────────────

function doGet(e)  { return _responder(_rotear(e.parameter)); }
function doPost(e) {
  var params;
  try { params = JSON.parse(e.postData.contents); }
  catch (_) { params = e.parameter; }
  return _responder(_rotear(params));
}

function _rotear(p) {
  try {
    var acao = p.acao || '';

    // ── Rotas públicas (sem token, sem adminToken) ──
    if (acao === 'ping')           return { ok: true, versao: '2.7', ts: new Date().toISOString() };
    if (acao === 'verificarCfgPin') return verificarCfgPin(p);

    // ── Rotas admin (token especial, sem cliente específico) ──
    if (p.adminToken) {
      if (p.adminToken !== ADMIN_TOKEN) return { ok: false, erro: 'Token admin inválido.' };
      switch (acao) {
        case 'adminCadastrarCliente': return adminCadastrarCliente(p);
        case 'adminListarClientes':  return adminListarClientes();
        case 'adminAtualizarCliente':return adminAtualizarCliente(p);
        case 'adminBloquearCliente': return adminBloquearCliente(p);
        case 'adminDeletarCliente':  return adminDeletarCliente(p);
        case 'adminGetDashboard':         return adminGetDashboard();
        case 'adminInicializarMaster':    return inicializarMaster();
        case 'adminRegistrarPagamento':   return adminRegistrarPagamento(p);
        case 'adminGetPagamentos':        return adminGetPagamentos(p);
        case 'adminExtenderTrial':        return adminExtenderTrial(p);
        case 'adminVerificarInadimplentes': return adminVerificarInadimplentes();
        case 'adminSetCfgPin':       return adminSetCfgPin(p);
        default: return { ok: false, erro: 'Ação admin desconhecida: ' + acao };
      }
    }

    // ── Rotas de cliente (precisam de token) ──
    if (!p.token) return { ok: false, erro: 'Token não informado.' };
    _verificarRateLimit(p.token);   // lança exceção se bloqueado
    var cliente = _resolverCliente(p.token);
    if (!cliente) {
      _registrarFalhaToken(p.token);
      return { ok: false, erro: 'Token inválido.' };
    }
    _limparFalhasToken(p.token);    // token válido — zera contagem
    if (cliente.status === 'bloqueado') return { ok: false, bloqueado: true, erro: 'Acesso suspenso. Entre em contato com o suporte.' };
    if (cliente.status === 'inativo')   return { ok: false, erro: 'Conta inativa.' };

    // ── Verificar inadimplência dinamicamente ──
    var diasAtraso = 0;
    if (cliente.status === 'ativo' && cliente.dataVencimento) {
      var venc = new Date(cliente.dataVencimento);
      var hoje = new Date();
      if (hoje > venc) diasAtraso = Math.floor((hoje - venc) / 86400000);
    }
    if (diasAtraso > 30) return { ok: false, bloqueado: true, diasAtraso: diasAtraso, erro: 'Conta suspensa por inadimplência ('+diasAtraso+'d). Regularize pelo suporte I.Merca.' };
    var acoesEscrita = ['registrarVenda','salvarProduto','apagarProduto','salvarUsuario','atualizarConfig','registrarRecebimento','registrarMovCaixa','cancelarVenda','registrarPerda','salvarCliente','receberFiado','registrarInventario','importarProdutos'];
    if (diasAtraso >= 16 && acoesEscrita.indexOf(acao) >= 0) {
      return { ok: false, somenteLeituira: true, diasAtraso: diasAtraso, erro: 'Conta em modo leitura por atraso. Regularize para continuar registrando.' };
    }

    var ss = SpreadsheetApp.openById(cliente.sheetId);

    switch (acao) {
      case 'getConfig':       return getConfig(ss, cliente);
      case 'login':           return login(p, ss);
      case 'getProdutos':     return getProdutos(p, ss);
      case 'buscarProduto':   return buscarProduto(p, ss);
      case 'salvarProduto':   return salvarProduto(p, ss);
      case 'apagarProduto':   return apagarProduto(p, ss);
      case 'abrirCaixa':      return abrirCaixa(p, ss);
      case 'fecharCaixa':     return fecharCaixa(p, ss);
      case 'getCaixaAberto':  return getCaixaAberto(p, ss);
      case 'registrarVenda':  return registrarVenda(p, ss);
      case 'cancelarVenda':   return cancelarVenda(p, ss);
      case 'getRelatorio':    return getRelatorio(p, ss);
      case 'getVendasDia':    return getVendasDia(p, ss);
      case 'getEstoque':           return getEstoque(p, ss);
      case 'getUsuarios':          return getUsuarios(p, ss);
      case 'salvarUsuario':        return salvarUsuario(p, ss);
      case 'atualizarConfig':      return atualizarConfig(p, ss);
      case 'registrarLogin':       return registrarLogin(p, ss);
      case 'registrarLogout':      return registrarLogout(p, ss);
      case 'fecharDia':            return fecharDia(p, ss, cliente);
      case 'getRelatorioFechamento': return getRelatorioFechamento(p, ss);
      case 'listarFechamentos':    return listarFechamentos(p, ss);
      case 'getProdutosVencendo':  return getProdutosVencendo(p, ss);
      case 'exportarBackup':       return exportarBackup(p, ss, cliente);
      case 'restaurarBackup':      return restaurarBackup(p, ss, cliente);
      case 'registrarRecebimento': return registrarRecebimento(p, ss);
      case 'getLotes':             return getLotes(p, ss);
      case 'getRodizio':           return getRodizio(p, ss);
      case 'getRecebimentos':      return getRecebimentos(p, ss);
      case 'registrarMovCaixa':    return registrarMovCaixa(p, ss);
      case 'getMovCaixa':          return getMovCaixa(p, ss);
      case 'getVendasLista':       return getVendasLista(p, ss);
      case 'registrarPerda':       return registrarPerda(p, ss);
      case 'getCurvaABC':          return getCurvaABC(p, ss);
      // ── Fase 4 ──
      case 'getClientes':          return getClientes(p, ss);
      case 'salvarCliente':        return salvarCliente(p, ss);
      case 'buscarCliente':        return buscarCliente(p, ss);
      case 'getDevedores':         return getDevedores(p, ss);
      case 'receberFiado':         return receberFiado(p, ss);
      case 'registrarInventario':  return registrarInventario(p, ss);
      case 'importarProdutos':     return importarProdutos(p, ss);
      default: return { ok: false, erro: 'Ação desconhecida: ' + acao };
    }
  } catch (err) {
    return { ok: false, erro: err.message };
  }
}

function _responder(resultado) {
  return ContentService
    .createTextOutput(JSON.stringify(resultado))
    .setMimeType(ContentService.MimeType.JSON);
}

// ─────────────────────────────────────────
// RATE LIMITING — anti força-bruta de token
// 5 falhas em 10 min → bloqueia por 10 min
// ─────────────────────────────────────────
var _RL_MAX_FALHAS  = 5;
var _RL_JANELA_S    = 600;  // 10 minutos em segundos

function _chaveRL(token) {
  return 'rl_' + token.replace(/[^a-zA-Z0-9]/g, '').slice(0, 50);
}

function _verificarRateLimit(token) {
  var cache = CacheService.getScriptCache();
  var dados = cache.get(_chaveRL(token));
  if (!dados) return;
  var obj = JSON.parse(dados);
  if (obj.falhas >= _RL_MAX_FALHAS) {
    throw new Error('Token inválido.');  // mensagem genérica — não revela rate limiting ao atacante
  }
}

function _registrarFalhaToken(token) {
  var cache = CacheService.getScriptCache();
  var chave = _chaveRL(token);
  var dados = cache.get(chave);
  var obj = dados ? JSON.parse(dados) : { falhas: 0 };
  obj.falhas += 1;
  cache.put(chave, JSON.stringify(obj), _RL_JANELA_S);
}

function _limparFalhasToken(token) {
  CacheService.getScriptCache().remove(_chaveRL(token));
}

// ─────────────────────────────────────────
// RESOLVER CLIENTE PELO TOKEN
// ─────────────────────────────────────────

var _cacheClientes = null; // cache em memória durante a execução (evita ler a planilha master 2x por request)

function _resolverCliente(token) {
  if (!_cacheClientes) {
    var master = SpreadsheetApp.openById(MASTER_SHEET_ID);
    var aba = master.getSheetByName('Clientes');
    if (!aba) return null;
    var dados = aba.getDataRange().getValues();
    _cacheClientes = {};
    for (var i = 1; i < dados.length; i++) {
      // colunas: id | token | sheetId | nomeLoja | cnpj | plano | status | dataVencimento | criadoEm
      if (dados[i][1]) {
        _cacheClientes[dados[i][1]] = {
          id: dados[i][0], token: dados[i][1], sheetId: dados[i][2],
          nomeLoja: dados[i][3], cnpj: dados[i][4], plano: dados[i][5],
          status: dados[i][6], dataVencimento: dados[i][7]
        };
      }
    }
  }
  return _cacheClientes[token] || null;
}

// ─────────────────────────────────────────
// ADMIN — GERENCIAR CLIENTES
// ─────────────────────────────────────────

function adminCadastrarCliente(p) {
  _exigir(p, ['nomeLoja', 'plano']);
  var master = SpreadsheetApp.openById(MASTER_SHEET_ID);
  var aba = master.getSheetByName('Clientes');

  var id    = Utilities.getUuid();
  var token = Utilities.getUuid().replace(/-/g,''); // token sem hífens, mais limpo
  var agora = new Date().toISOString();

  // criar planilha do cliente, se não foi passada
  var sheetId = p.sheetId || '';
  if (!sheetId) {
    var nova = SpreadsheetApp.create('I.Merca — ' + p.nomeLoja);
    sheetId = nova.getId();
    // dar acesso de editor para o email do admin, se quiser
    // nova.addEditor('seuemail@gmail.com');
  }

  // inicializar abas da planilha do cliente
  var ssCliente = SpreadsheetApp.openById(sheetId);
  _inicializarAbasCliente(ssCliente, p.nomeLoja, p.cnpj || '');

  // calcular vencimento: trial = 14 dias grátis; pagante = informar dataVencimento
  var venc = p.dataVencimento || '';
  var statusInicial = 'ativo';
  if (p.trial || p.plano === 'trial') {
    var trialFim = new Date(); trialFim.setDate(trialFim.getDate() + (parseInt(p.trialDias)||14));
    venc = trialFim.toISOString().split('T')[0];
    statusInicial = 'ativo'; // trial = ativo com vencimento curto
  }

  // registrar na master
  aba.appendRow([id, token, sheetId, p.nomeLoja, p.cnpj || '', p.plano, statusInicial, venc, agora]);

  return {
    ok: true,
    clienteId: id,
    token: token,
    sheetId: sheetId,
    nomeLoja: p.nomeLoja,
    instrucoes: 'Configure o frontend com: urlGas = URL desta implantação, token = ' + token
  };
}

function adminListarClientes() {
  var master = SpreadsheetApp.openById(MASTER_SHEET_ID);
  var aba = master.getSheetByName('Clientes');
  var dados = aba.getDataRange().getValues();
  var clientes = [];
  for (var i = 1; i < dados.length; i++) {
    if (!dados[i][0]) continue;
    clientes.push({
      id: dados[i][0], token: dados[i][1], sheetId: dados[i][2],
      nomeLoja: dados[i][3], cnpj: dados[i][4], plano: dados[i][5],
      status: dados[i][6], dataVencimento: dados[i][7], criadoEm: dados[i][8]
    });
  }
  return { ok: true, clientes: clientes };
}

function adminAtualizarCliente(p) {
  _exigir(p, ['clienteId']);
  var master = SpreadsheetApp.openById(MASTER_SHEET_ID);
  var aba = master.getSheetByName('Clientes');
  var dados = aba.getDataRange().getValues();
  for (var i = 1; i < dados.length; i++) {
    if (dados[i][0] !== p.clienteId) continue;
    var r = i + 1;
    if (p.nomeLoja)        aba.getRange(r, 4).setValue(p.nomeLoja);
    if (p.cnpj !== undefined) aba.getRange(r, 5).setValue(p.cnpj);
    if (p.plano)           aba.getRange(r, 6).setValue(p.plano);
    if (p.status)          aba.getRange(r, 7).setValue(p.status);
    if (p.dataVencimento)  aba.getRange(r, 8).setValue(p.dataVencimento);
    return { ok: true };
  }
  return { ok: false, erro: 'Cliente não encontrado.' };
}

function adminBloquearCliente(p) {
  _exigir(p, ['clienteId', 'bloquear']);
  return adminAtualizarCliente({ clienteId: p.clienteId, status: p.bloquear ? 'bloqueado' : 'ativo' });
}

function adminGetDashboard() {
  var master = SpreadsheetApp.openById(MASTER_SHEET_ID);
  var aba = master.getSheetByName('Clientes');
  var dados = aba.getDataRange().getValues();
  var total = 0, ativos = 0, bloqueados = 0, inativos = 0;
  var porPlano = {};
  for (var i = 1; i < dados.length; i++) {
    if (!dados[i][0]) continue;
    total++;
    var status = dados[i][6]; var plano = dados[i][5];
    if (status === 'ativo')     ativos++;
    else if (status === 'bloqueado') bloqueados++;
    else                        inativos++;
    porPlano[plano] = (porPlano[plano] || 0) + 1;
  }
  // MRR estimado (simplificado)
  var precos = { basico: 89, padrao: 159, completo: 249 };
  var mrr = 0;
  Object.keys(porPlano).forEach(function (p) { mrr += (precos[p] || 0) * porPlano[p]; });
  return { ok: true, total: total, ativos: ativos, bloqueados: bloqueados, inativos: inativos, porPlano: porPlano, mrrEstimado: mrr };
}

// ─────────────────────────────────────────
// CONFIG DO CLIENTE
// ─────────────────────────────────────────

function getConfig(ss, cliente) {
  var aba = _aba(ss, 'Config');
  var dados = aba.getDataRange().getValues();
  var cfg = {};
  for (var i = 1; i < dados.length; i++) {
    if (dados[i][0]) cfg[dados[i][0]] = dados[i][1];
  }
  // mesclar dados do registro de cliente (nome, plano)
  cfg.nomeLoja = cfg.nomeEstabelecimento || cliente.nomeLoja;
  cfg.plano = cliente.plano;
  return { ok: true, config: cfg };
}

function atualizarConfig(p, ss) {
  _verificarPerfil(p, ['admin']);
  var aba = _aba(ss, 'Config');
  var campos = ['nomeEstabelecimento', 'cnpj', 'telefone', 'endereco', 'corMarca', 'horarioFechamento', 'alertaValidadeDias'];
  campos.forEach(function (campo) {
    if (p[campo] === undefined) return;
    var dados = aba.getDataRange().getValues();
    for (var i = 1; i < dados.length; i++) {
      if (dados[i][0] === campo) { aba.getRange(i + 1, 2).setValue(p[campo]); return; }
    }
    aba.appendRow([campo, p[campo]]);
  });
  // atualizar nome na master também
  if (p.nomeEstabelecimento) {
    adminAtualizarCliente({ adminToken: ADMIN_TOKEN, clienteId: p.clienteId || '', nomeLoja: p.nomeEstabelecimento });
  }
  return { ok: true };
}

// ─────────────────────────────────────────
// AUTENTICAÇÃO
// ─────────────────────────────────────────

function login(p, ss) {
  _exigir(p, ['email', 'pin']);
  var aba = _aba(ss, 'Users');
  var dados = aba.getDataRange().getValues();
  for (var i = 1; i < dados.length; i++) {
    var l = dados[i];
    if (l[3].toString().toLowerCase() === p.email.toLowerCase() &&
        l[4].toString() === p.pin.toString() &&
        l[5] === true) {
      var perms = []; try { perms = JSON.parse(l[7] || '[]'); } catch(_) {}
      return { ok: true, usuario: { id: l[0], nome: l[1], perfil: l[2], email: l[3], permissoes: perms } };
    }
  }
  return { ok: false, erro: 'E-mail ou PIN incorretos.' };
}

// ─────────────────────────────────────────
// PRODUTOS
// ─────────────────────────────────────────

function getProdutos(p, ss) {
  _verificarPerfil(p, ['admin','gerente','caixa','repositor','entregador']);
  var aba = _aba(ss, 'Products');
  var linhas = aba.getDataRange().getValues();
  var produtos = [];
  for (var i = 1; i < linhas.length; i++) {
    var l = linhas[i];
    if (!l[0] || l[9] === false) continue;
    produtos.push(_mapProduto(l));
  }
  return { ok: true, produtos: produtos };
}

function buscarProduto(p, ss) {
  _exigir(p, ['q']);
  var aba = _aba(ss, 'Products');
  var linhas = aba.getDataRange().getValues();
  var q = p.q.toString().toLowerCase().trim();
  var resultados = [];
  for (var i = 1; i < linhas.length; i++) {
    var l = linhas[i];
    if (!l[0] || l[9] === false) continue;
    if (l[1].toString() === q || l[2].toString().toLowerCase().indexOf(q) >= 0) {
      resultados.push(_mapProduto(l));
    }
  }
  return { ok: true, produtos: resultados };
}

function salvarProduto(p, ss) {
  _verificarPerfil(p, ['admin','gerente']);
  _exigir(p, ['nome','precoVenda']);
  var aba = _aba(ss, 'Products');
  var agora = new Date().toISOString();
  if (p.id) {
    var linhas = aba.getDataRange().getValues();
    for (var i = 1; i < linhas.length; i++) {
      if (linhas[i][0] === p.id) {
        var r = i + 1;
        aba.getRange(r, 2).setValue(p.codigoBarras || linhas[i][1]);
        aba.getRange(r, 3).setValue(p.nome);
        aba.getRange(r, 4).setValue(p.categoria || linhas[i][3]);
        aba.getRange(r, 5).setValue(p.unidade || linhas[i][4]);
        aba.getRange(r, 6).setValue(parseFloat(p.precoCusto) || 0);
        aba.getRange(r, 7).setValue(parseFloat(p.precoVenda));
        aba.getRange(r, 9).setValue(parseFloat(p.estoqueMinimo) || 0);
        aba.getRange(r, 11).setValue(agora);
        if (p.dataValidade !== undefined) aba.getRange(r, 12).setValue(p.dataValidade || '');
        return { ok: true, id: p.id };
      }
    }
    return { ok: false, erro: 'Produto não encontrado.' };
  }
  var id = Utilities.getUuid();
  aba.appendRow([id, p.codigoBarras||'', p.nome, p.categoria||'', p.unidade||'un',
    parseFloat(p.precoCusto)||0, parseFloat(p.precoVenda), 0,
    parseFloat(p.estoqueMinimo)||0, true, agora, p.dataValidade||'']);
  return { ok: true, id: id };
}

function apagarProduto(p, ss) {
  _verificarPerfil(p, ['admin','gerente']);
  _exigir(p, ['id']);
  var aba = _aba(ss, 'Products');
  var linhas = aba.getDataRange().getValues();
  for (var i = 1; i < linhas.length; i++) {
    if (linhas[i][0] === p.id) {
      aba.getRange(i+1, 10).setValue(false);
      aba.getRange(i+1, 11).setValue(new Date().toISOString());
      return { ok: true };
    }
  }
  return { ok: false, erro: 'Produto não encontrado.' };
}

function _mapProduto(l) {
  var dv = l[11] ? l[11].toString().split('T')[0] : '';
  return { id:l[0], codigoBarras:l[1], nome:l[2], categoria:l[3], unidade:l[4],
           precoCusto:l[5], precoVenda:l[6], estoque:l[7], estoqueMinimo:l[8], ativo:l[9], updatedAt:l[10],
           dataValidade: dv };
}

// ─────────────────────────────────────────
// VALIDADE DE PRODUTOS
// ─────────────────────────────────────────

function getProdutosVencendo(p, ss) {
  _verificarPerfil(p, ['admin','gerente','caixa','repositor','entregador']);
  var cfg = _getConfigMap(ss);
  var diasAlerta = parseInt(cfg.alertaValidadeDias) || 15;
  var hoje = new Date(); hoje.setHours(0,0,0,0);
  var limite = new Date(hoje); limite.setDate(limite.getDate() + diasAlerta);
  var linhas = _aba(ss, 'Products').getDataRange().getValues();
  var vencendo = [], vencidos = [];
  for (var i = 1; i < linhas.length; i++) {
    var l = linhas[i];
    if (!l[0] || l[9] === false || !l[11]) continue; // sem dataValidade = ignorar
    var dv = new Date(l[11].toString().split('T')[0]); dv.setHours(0,0,0,0);
    var prod = Object.assign(_mapProduto(l), { diasRestantes: Math.ceil((dv - hoje) / 86400000) });
    if (dv < hoje) vencidos.push(prod);
    else if (dv <= limite) vencendo.push(prod);
  }
  // ordenar: mais urgentes primeiro
  vencidos.sort(function(a,b){ return a.diasRestantes - b.diasRestantes; });
  vencendo.sort(function(a,b){ return a.diasRestantes - b.diasRestantes; });
  return { ok: true, vencendo: vencendo, vencidos: vencidos, diasAlerta: diasAlerta };
}

// ─────────────────────────────────────────
// CAIXA
// ─────────────────────────────────────────

function abrirCaixa(p, ss) {
  _verificarPerfil(p, ['admin','gerente','caixa']);
  _exigir(p, ['operadorId','valorAbertura']);
  var aba = _aba(ss, 'CaixaSessoes');
  var linhas = aba.getDataRange().getValues();
  for (var i = 1; i < linhas.length; i++) {
    if (linhas[i][1] === p.operadorId && linhas[i][5] === 'aberto') {
      return { ok: false, erro: 'Já existe um caixa aberto para este operador.' };
    }
  }
  var id = Utilities.getUuid();
  aba.appendRow([id, p.operadorId, p.operadorNome||'', new Date().toISOString(),
    null, 'aberto', parseFloat(p.valorAbertura)||0, 0, 0, 0, 0, null]);
  return { ok: true, caixaId: id };
}

function fecharCaixa(p, ss) {
  _verificarPerfil(p, ['admin','gerente','caixa']);
  _exigir(p, ['caixaId','valorContado']);
  var aba = _aba(ss, 'CaixaSessoes');
  var linhas = aba.getDataRange().getValues();
  for (var i = 1; i < linhas.length; i++) {
    if (linhas[i][0] === p.caixaId && linhas[i][5] === 'aberto') {
      var r = i + 1;
      var totais = _calcularTotaisCaixa(p.caixaId, ss);
      aba.getRange(r, 5).setValue(new Date().toISOString());
      aba.getRange(r, 6).setValue('fechado');
      aba.getRange(r, 8).setValue(totais.totalVendas);
      aba.getRange(r, 9).setValue(totais.dinheiro);
      aba.getRange(r, 10).setValue(totais.cartao);
      aba.getRange(r, 11).setValue(totais.pix);
      aba.getRange(r, 12).setValue(p.observacao||'');
      var diferenca = parseFloat(p.valorContado) - totais.dinheiro - parseFloat(linhas[i][6]);
      return { ok: true, totais: totais, valorAbertura: linhas[i][6],
               valorContado: parseFloat(p.valorContado), diferenca: diferenca };
    }
  }
  return { ok: false, erro: 'Caixa não encontrado ou já fechado.' };
}

function getCaixaAberto(p, ss) {
  _exigir(p, ['operadorId']);
  var aba = _aba(ss, 'CaixaSessoes');
  var linhas = aba.getDataRange().getValues();
  for (var i = 1; i < linhas.length; i++) {
    if (linhas[i][1] === p.operadorId && linhas[i][5] === 'aberto') {
      return { ok: true, caixa: { id:linhas[i][0], operadorId:linhas[i][1], operadorNome:linhas[i][2],
               abertura:linhas[i][3], status:linhas[i][5], valorAbertura:linhas[i][6] } };
    }
  }
  return { ok: true, caixa: null };
}

function _calcularTotaisCaixa(caixaId, ss) {
  var aba = _aba(ss, 'Sales');
  var linhas = aba.getDataRange().getValues();
  var totalVendas = 0, dinheiro = 0, cartao = 0, pix = 0;
  for (var i = 1; i < linhas.length; i++) {
    if (linhas[i][1] !== caixaId || linhas[i][9] !== 'concluida') continue;
    totalVendas += linhas[i][5] || 0;
    var forma = linhas[i][7];
    if (forma === 'dinheiro')                                           dinheiro += linhas[i][5]||0;
    else if (forma === 'cartao'||forma === 'cartao_credito'||forma === 'cartao_debito') cartao += linhas[i][5]||0;
    else if (forma === 'pix')                                           pix += linhas[i][5]||0;
    else { try { var pg=JSON.parse(linhas[i][8]); dinheiro+=pg.dinheiro||0; cartao+=pg.cartao||0; pix+=pg.pix||0; } catch(_) {} }
  }
  // incluir sangrias e suprimentos no saldo esperado de dinheiro
  var totalSangria = 0, totalSuprimento = 0;
  var abaMovCaixa = ss.getSheetByName('MovCaixa');
  if (abaMovCaixa) {
    var movLinhas = abaMovCaixa.getDataRange().getValues();
    for (var j = 1; j < movLinhas.length; j++) {
      if (movLinhas[j][1] !== caixaId) continue;
      var val = parseFloat(movLinhas[j][5]) || 0;
      if (movLinhas[j][4] === 'sangria')     totalSangria    += val;
      else if (movLinhas[j][4] === 'suprimento') totalSuprimento += val;
    }
  }
  return { totalVendas: totalVendas, dinheiro: dinheiro, cartao: cartao, pix: pix,
           totalSangria: totalSangria, totalSuprimento: totalSuprimento };
}

// ─────────────────────────────────────────
// VENDAS
// ─────────────────────────────────────────

function registrarVenda(p, ss) {
  _verificarPerfil(p, ['admin','gerente','caixa']);
  _exigir(p, ['caixaId','operadorId','itens','total','formaPagamento']);
  if (!p.itens || !p.itens.length) return { ok: false, erro: 'Venda sem itens.' };
  var id = Utilities.getUuid();
  var agora = new Date().toISOString();
  _aba(ss,'Sales').appendRow([id, p.caixaId, p.operadorId, p.operadorNome||'', agora,
    parseFloat(p.total), parseFloat(p.desconto)||0, p.formaPagamento,
    JSON.stringify(p.pagamentos||{}), 'concluida', p.deviceId||'']);
  var abaItens = _aba(ss,'SaleItems');
  var abaProd  = _aba(ss,'Products');
  var linhasProd = abaProd.getDataRange().getValues();
  for (var j = 0; j < p.itens.length; j++) {
    var item = p.itens[j];
    abaItens.appendRow([id, item.produtoId, item.codigoBarras||'', item.nome,
      parseFloat(item.qtd), parseFloat(item.precoUnitario), parseFloat(item.total)]);
    for (var k = 1; k < linhasProd.length; k++) {
      if (linhasProd[k][0] === item.produtoId) {
        var novoEst = (parseFloat(linhasProd[k][7])||0) - parseFloat(item.qtd);
        abaProd.getRange(k+1, 8).setValue(novoEst);
        linhasProd[k][7] = novoEst;
        break;
      }
    }
  }
  _registrarMovimentacao(p.itens, id, p.operadorId, ss);
  // FIFO: deduzir dos lotes (retrocompatível — só se a aba Lotes existir)
  var abaLotes = ss.getSheetByName('Lotes');
  if (abaLotes) {
    var linhasLotes = abaLotes.getDataRange().getValues();
    for (var fi = 0; fi < p.itens.length; fi++) {
      _fifoDeductLotes(p.itens[fi].produtoId, p.itens[fi].qtd, abaLotes, linhasLotes);
    }
  }
  // fiado: atualiza saldo devedor do cliente
  if (p.formaPagamento === 'fiado' && p.clienteId) {
    _atualizarSaldoCliente(ss, p.clienteId, parseFloat(p.total));
  }
  return { ok: true, vendaId: id, horario: agora };
}

function cancelarVenda(p, ss) {
  _verificarPerfil(p, ['admin','gerente']);
  _exigir(p, ['vendaId']);
  var aba = _aba(ss,'Sales');
  var linhas = aba.getDataRange().getValues();
  for (var i = 1; i < linhas.length; i++) {
    if (linhas[i][0] === p.vendaId) {
      if (linhas[i][9] === 'cancelada') return { ok: false, erro: 'Venda já cancelada.' };
      aba.getRange(i+1, 10).setValue('cancelada');
      _reverterEstoque(_getItensDaVenda(p.vendaId, ss), ss);
      // auditoria: registrar cancelamento com motivo no StockMovements
      var motivo = p.motivo || 'Sem motivo informado';
      var canceladoPor = p.operadorId || '';
      _aba(ss,'StockMovements').appendRow([
        Utilities.getUuid(), '', 'cancelamento_venda', 0,
        'Venda ' + p.vendaId + ' cancelada. Motivo: ' + motivo,
        canceladoPor, new Date().toISOString()
      ]);
      return { ok: true };
    }
  }
  return { ok: false, erro: 'Venda não encontrada.' };
}

function _getItensDaVenda(vendaId, ss) {
  var linhas = _aba(ss,'SaleItems').getDataRange().getValues();
  var itens = [];
  for (var i = 1; i < linhas.length; i++) {
    if (linhas[i][0] === vendaId) itens.push({ produtoId: linhas[i][1], qtd: linhas[i][4] });
  }
  return itens;
}

function _reverterEstoque(itens, ss) {
  var aba = _aba(ss,'Products');
  var linhas = aba.getDataRange().getValues();
  for (var j = 0; j < itens.length; j++) {
    for (var k = 1; k < linhas.length; k++) {
      if (linhas[k][0] === itens[j].produtoId) {
        aba.getRange(k+1, 8).setValue((parseFloat(linhas[k][7])||0) + parseFloat(itens[j].qtd));
        break;
      }
    }
  }
}

function _registrarMovimentacao(itens, vendaId, operadorId, ss) {
  var aba = _aba(ss,'StockMovements');
  var agora = new Date().toISOString();
  for (var i = 0; i < itens.length; i++) {
    aba.appendRow([Utilities.getUuid(), itens[i].produtoId, 'saida_venda',
      -Math.abs(parseFloat(itens[i].qtd)), 'Venda '+vendaId, operadorId, agora]);
  }
}

// ─────────────────────────────────────────
// SANGRIA, SUPRIMENTO E VENDAS LISTA (Fase 3)
// ─────────────────────────────────────────

var MOVCAIXA_COLS = ['id','caixaId','operadorId','operadorNome','tipo','valor','motivo','dataHora'];

function registrarMovCaixa(p, ss) {
  _verificarPerfil(p, ['admin','gerente','caixa']);
  _exigir(p, ['caixaId','tipo','valor']);
  if (p.tipo !== 'sangria' && p.tipo !== 'suprimento')
    return { ok: false, erro: 'Tipo inválido. Use sangria ou suprimento.' };
  var valor = parseFloat(p.valor);
  if (isNaN(valor) || valor <= 0) return { ok: false, erro: 'Valor inválido.' };
  // verificar que o caixa está aberto
  var caixaLinhas = _aba(ss,'CaixaSessoes').getDataRange().getValues();
  var caixaOk = false;
  for (var i = 1; i < caixaLinhas.length; i++) {
    if (caixaLinhas[i][0] === p.caixaId && caixaLinhas[i][5] === 'aberto') { caixaOk = true; break; }
  }
  if (!caixaOk) return { ok: false, erro: 'Caixa não encontrado ou já fechado.' };
  var aba = _abaOuCriar(ss, 'MovCaixa', MOVCAIXA_COLS);
  var id = Utilities.getUuid();
  aba.appendRow([id, p.caixaId, p.operadorId||'', p.operadorNome||'',
    p.tipo, valor, p.motivo||'', new Date().toISOString()]);
  return { ok: true, id: id };
}

function getMovCaixa(p, ss) {
  _verificarPerfil(p, ['admin','gerente','caixa']);
  _exigir(p, ['caixaId']);
  var aba = ss.getSheetByName('MovCaixa');
  if (!aba) return { ok: true, movs: [] };
  var linhas = aba.getDataRange().getValues();
  var movs = [];
  for (var i = 1; i < linhas.length; i++) {
    if (linhas[i][1] !== p.caixaId) continue;
    movs.push({ id: linhas[i][0], tipo: linhas[i][4], valor: linhas[i][5],
                motivo: linhas[i][6], dataHora: linhas[i][7] });
  }
  return { ok: true, movs: movs };
}

function getVendasLista(p, ss) {
  _verificarPerfil(p, ['admin','gerente']);
  var hoje = new Date().toISOString().split('T')[0];
  var di = new Date((p.dataInicio || hoje + 'T00:00:00'));
  var df = new Date((p.dataFim    || hoje + 'T23:59:59'));
  df.setHours(23,59,59);
  var linhas = _aba(ss,'Sales').getDataRange().getValues();
  var vendas = [];
  for (var i = 1; i < linhas.length; i++) {
    var dt = new Date(linhas[i][4]);
    if (dt < di || dt > df) continue;
    vendas.push({ id: linhas[i][0], caixaId: linhas[i][1], operadorNome: linhas[i][3],
                  dataHora: linhas[i][4], total: linhas[i][5], desconto: linhas[i][6],
                  formaPagamento: linhas[i][7], status: linhas[i][9] });
  }
  vendas.sort(function(a,b){ return new Date(b.dataHora) - new Date(a.dataHora); });
  return { ok: true, vendas: vendas };
}

// ─────────────────────────────────────────
// PERDAS E CURVA ABC (Fase 3)
// ─────────────────────────────────────────

function registrarPerda(p, ss) {
  _verificarPerfil(p, ['admin','gerente','repositor']);
  _exigir(p, ['produtoId','quantidade','motivo']);
  var qtd = parseFloat(p.quantidade);
  if (qtd <= 0) throw new Error('Quantidade deve ser maior que zero.');
  // deduz do estoque do produto
  var abaProd = _aba(ss, 'Products');
  var linhasProd = abaProd.getDataRange().getValues();
  var encontrado = false;
  for (var i = 1; i < linhasProd.length; i++) {
    if (linhasProd[i][0] !== p.produtoId) continue;
    var novoEstoque = Math.max(0, (parseFloat(linhasProd[i][7]) || 0) - qtd);
    abaProd.getRange(i + 1, 8).setValue(novoEstoque);
    encontrado = true;
    break;
  }
  if (!encontrado) return { ok: false, erro: 'Produto não encontrado.' };
  // deduz do lote específico se informado
  if (p.loteId) {
    var abaLotes = _abaOuCriar(ss, 'Lotes', LOTES_COLS);
    var linhasLotes = abaLotes.getDataRange().getValues();
    for (var j = 1; j < linhasLotes.length; j++) {
      if (linhasLotes[j][0] !== p.loteId) continue;
      var novaQtdLote = Math.max(0, (parseFloat(linhasLotes[j][5]) || 0) - qtd);
      abaLotes.getRange(j + 1, 6).setValue(novaQtdLote);
      break;
    }
  }
  // auditoria em StockMovements
  _aba(ss, 'StockMovements').appendRow([
    Utilities.getUuid(), p.produtoId, 'perda', -qtd,
    'Perda registrada. Motivo: ' + p.motivo + (p.loteId ? '. Lote: ' + p.loteId : ''),
    p.operadorId || '', new Date().toISOString()
  ]);
  return { ok: true };
}

function getCurvaABC(p, ss) {
  _verificarPerfil(p, ['admin','gerente']);
  var hoje = new Date().toISOString().split('T')[0];
  var di = new Date((p.dataInicio || hoje + 'T00:00:00'));
  var df = new Date((p.dataFim    || hoje + 'T23:59:59'));
  df.setHours(23,59,59);
  // vendas válidas no período
  var vendasValidas = {};
  _aba(ss, 'Sales').getDataRange().getValues().forEach(function(l, i) {
    if (i === 0 || l[9] !== 'concluida') return;
    var dt = new Date(l[4]);
    if (dt >= di && dt <= df) vendasValidas[l[0]] = true;
  });
  // agrupar itens por produto
  var acum = {};
  _aba(ss, 'SaleItems').getDataRange().getValues().forEach(function(l, i) {
    if (i === 0 || !vendasValidas[l[0]]) return;
    var pid = l[1];
    if (!acum[pid]) acum[pid] = { nome: l[3] || pid, qtd: 0, total: 0 };
    acum[pid].qtd   += parseFloat(l[4]) || 0;
    acum[pid].total += parseFloat(l[6]) || 0;  // subtotal do item (preço × qtd)
  });
  var lista = [];
  for (var pid in acum) {
    var e = acum[pid];
    lista.push({ produtoId: pid, nome: e.nome, qtd: Math.round(e.qtd * 100) / 100, total: Math.round(e.total * 100) / 100 });
  }
  lista.sort(function(a, b) { return b.total - a.total; });
  var totalGeral = lista.reduce(function(s, x) { return s + x.total; }, 0);
  var acumulado = 0;
  lista.forEach(function(item) {
    acumulado += item.total;
    var pct = totalGeral > 0 ? (acumulado / totalGeral) * 100 : 0;
    item.classe = pct <= 70 ? 'A' : (pct <= 90 ? 'B' : 'C');
    item.pctAcum = Math.round(pct * 10) / 10;
  });
  return { ok: true, itens: lista, totalGeral: totalGeral };
}

// ─────────────────────────────────────────
// LOTES, RECEBIMENTO E RODÍZIO (Fase 2)
// ─────────────────────────────────────────

var LOTES_COLS            = ['id','produtoId','codigoBarras','numero','dataValidade','quantidade','dataEntrada','fornecedor','notaFiscal','updatedAt'];
var RECEBIMENTOS_COLS     = ['id','data','operadorId','operadorNome','fornecedor','notaFiscal','totalItens','createdAt'];
var RECEBIMENTO_ITENS_COLS = ['id','recebimentoId','produtoId','produtoNome','quantidade','precoCusto','loteNumero','dataValidade','createdAt'];

// Deduz de lotes no padrão FIFO (data de validade mais próxima primeiro).
// Retrocompatível: se o produto não tem lotes, não faz nada (estoque já foi decrementado em registrarVenda).
function _fifoDeductLotes(produtoId, qtdVendida, abaLotes, linhasLotes) {
  var lotesIdx = [];
  for (var i = 1; i < linhasLotes.length; i++) {
    var l = linhasLotes[i];
    if (!l[0] || l[1] !== produtoId) continue;
    var qtd = parseFloat(l[5]) || 0;
    if (qtd <= 0) continue;
    lotesIdx.push({ row: i, dv: l[4] ? l[4].toString().split('T')[0] : '', de: l[6] ? l[6].toString() : '', qtd: qtd });
  }
  if (!lotesIdx.length) return; // produto sem lotes — estoque já ajustado em registrarVenda
  // FIFO: validade mais próxima primeiro; lotes sem validade vão ao final
  lotesIdx.sort(function(a, b) {
    if (!a.dv && !b.dv) return 0;
    if (!a.dv) return 1;
    if (!b.dv) return -1;
    if (a.dv < b.dv) return -1;
    if (a.dv > b.dv) return 1;
    return a.de < b.de ? -1 : 1;
  });
  var restante = parseFloat(qtdVendida);
  for (var j = 0; j < lotesIdx.length && restante > 0; j++) {
    var lote = lotesIdx[j];
    var deducao = Math.min(lote.qtd, restante);
    var novaQtd = lote.qtd - deducao;
    abaLotes.getRange(lote.row + 1, 6).setValue(novaQtd);
    linhasLotes[lote.row][5] = novaQtd;
    restante -= deducao;
  }
}

function registrarRecebimento(p, ss) {
  _verificarPerfil(p, ['admin','gerente','repositor']);
  _exigir(p, ['itens','operadorId','operadorNome']);
  if (!p.itens || !p.itens.length) return { ok: false, erro: 'Recebimento sem itens.' };
  var id    = Utilities.getUuid();
  var agora = new Date().toISOString();
  var abaRec   = _abaOuCriar(ss, 'Recebimentos',     RECEBIMENTOS_COLS);
  var abaItems = _abaOuCriar(ss, 'RecebimentoItens',  RECEBIMENTO_ITENS_COLS);
  var abaLotes = _abaOuCriar(ss, 'Lotes',             LOTES_COLS);
  var abaProd  = _aba(ss, 'Products');
  var abaMov   = _aba(ss, 'StockMovements');
  var linhasProd = abaProd.getDataRange().getValues();
  abaRec.appendRow([id, agora, p.operadorId, p.operadorNome||'', p.fornecedor||'', p.notaFiscal||'', p.itens.length, agora]);
  for (var j = 0; j < p.itens.length; j++) {
    var item = p.itens[j];
    var loteId = Utilities.getUuid();
    var qtd    = parseFloat(item.quantidade) || 0;
    abaLotes.appendRow([loteId, item.produtoId, item.codigoBarras||'',
      item.loteNumero||'', item.dataValidade||'', qtd, agora,
      p.fornecedor||'', p.notaFiscal||'', agora]);
    abaItems.appendRow([Utilities.getUuid(), id, item.produtoId, item.produtoNome||'',
      qtd, parseFloat(item.precoCusto)||0, item.loteNumero||'', item.dataValidade||'', agora]);
    // atualizar estoque no Products
    for (var k = 1; k < linhasProd.length; k++) {
      if (linhasProd[k][0] === item.produtoId) {
        var novoEst = (parseFloat(linhasProd[k][7])||0) + qtd;
        abaProd.getRange(k+1, 8).setValue(novoEst);
        linhasProd[k][7] = novoEst;
        // atualizar precoCusto se informado
        if (item.precoCusto) {
          abaProd.getRange(k+1, 6).setValue(parseFloat(item.precoCusto));
          linhasProd[k][5] = parseFloat(item.precoCusto);
        }
        break;
      }
    }
    abaMov.appendRow([Utilities.getUuid(), item.produtoId, 'entrada_recebimento',
      qtd, 'Recebimento '+id+(p.notaFiscal ? ' NF:'+p.notaFiscal : ''), p.operadorId, agora]);
  }
  return { ok: true, recebimentoId: id };
}

function getLotes(p, ss) {
  _verificarPerfil(p, ['admin','gerente','repositor','caixa']);
  var abaLotes = _abaOuCriar(ss, 'Lotes', LOTES_COLS);
  var linhas   = abaLotes.getDataRange().getValues();
  var hoje     = new Date(); hoje.setHours(0,0,0,0);
  var lotes    = [];
  for (var i = 1; i < linhas.length; i++) {
    var l = linhas[i];
    if (!l[0]) continue;
    if (p.produtoId && l[1] !== p.produtoId) continue;
    var qtd = parseFloat(l[5]) || 0;
    if (!p.incluirZerados && qtd <= 0) continue;
    var dv = l[4] ? new Date(l[4].toString().split('T')[0]) : null;
    lotes.push({
      id: l[0], produtoId: l[1], codigoBarras: l[2], numero: l[3],
      dataValidade: l[4] ? l[4].toString().split('T')[0] : '',
      quantidade: qtd,
      dataEntrada: l[6] ? new Date(l[6]).toISOString().split('T')[0] : '',
      fornecedor: l[7], notaFiscal: l[8],
      diasRestantes: dv ? Math.ceil((dv - hoje) / 86400000) : null,
      vencido: dv ? dv < hoje : false
    });
  }
  lotes.sort(function(a, b) {
    if (!a.dataValidade && !b.dataValidade) return 0;
    if (!a.dataValidade) return 1;
    if (!b.dataValidade) return -1;
    if (a.dataValidade < b.dataValidade) return -1;
    if (a.dataValidade > b.dataValidade) return 1;
    return a.dataEntrada < b.dataEntrada ? -1 : 1;
  });
  return { ok: true, lotes: lotes };
}

function getRodizio(p, ss) {
  _verificarPerfil(p, ['admin','gerente','repositor']);
  var diasAlerta = parseInt((_getConfigMap(ss)).alertaValidadeDias) || 15;
  var abaLotes   = _abaOuCriar(ss, 'Lotes', LOTES_COLS);
  var linhas     = abaLotes.getDataRange().getValues();
  var hoje       = new Date(); hoje.setHours(0,0,0,0);
  var limite     = new Date(hoje); limite.setDate(limite.getDate() + diasAlerta);
  // agrupar por produto
  var porProduto = {};
  for (var i = 1; i < linhas.length; i++) {
    var l = linhas[i];
    if (!l[0] || (parseFloat(l[5])||0) <= 0) continue;
    var pid = l[1];
    if (!porProduto[pid]) porProduto[pid] = [];
    var dv = l[4] ? new Date(l[4].toString().split('T')[0]) : null;
    porProduto[pid].push({
      id: l[0], numero: l[3],
      dataValidade: l[4] ? l[4].toString().split('T')[0] : '',
      quantidade: parseFloat(l[5])||0,
      dataEntrada: l[6] ? new Date(l[6]).toISOString().split('T')[0] : '',
      fornecedor: l[7],
      vencido:     dv ? dv < hoje      : false,
      expiraBreve: dv ? (dv >= hoje && dv <= limite) : false,
      diasRestantes: dv ? Math.ceil((dv - hoje) / 86400000) : null
    });
  }
  // nomes dos produtos
  var linhasProd = _aba(ss, 'Products').getDataRange().getValues();
  var nomes = {};
  for (var j = 1; j < linhasProd.length; j++) {
    if (linhasProd[j][0]) nomes[linhasProd[j][0]] = { nome: linhasProd[j][2], categoria: linhasProd[j][3] };
  }
  var itens = [];
  for (var pid in porProduto) {
    var lotes = porProduto[pid];
    lotes.sort(function(a, b) {
      if (!a.dataValidade && !b.dataValidade) return 0;
      if (!a.dataValidade) return 1;
      if (!b.dataValidade) return -1;
      return a.dataValidade < b.dataValidade ? -1 : (a.dataValidade > b.dataValidade ? 1 : 0);
    });
    var temVencido     = lotes.some(function(l) { return l.vencido; });
    var temExpiraBreve = lotes.some(function(l) { return l.expiraBreve; });
    var precisaRodizio = lotes.length > 1;
    if (temVencido || temExpiraBreve || precisaRodizio) {
      itens.push({
        produtoId:    pid,
        nome:         nomes[pid] ? nomes[pid].nome     : '(produto removido)',
        categoria:    nomes[pid] ? nomes[pid].categoria : '',
        lotes:        lotes,
        temVencido:   temVencido,
        temExpiraBreve: temExpiraBreve,
        urgencia:     temVencido ? 2 : (temExpiraBreve ? 1 : 0)
      });
    }
  }
  itens.sort(function(a, b) { return b.urgencia - a.urgencia; });
  return { ok: true, itens: itens, diasAlerta: diasAlerta };
}

function getRecebimentos(p, ss) {
  _verificarPerfil(p, ['admin','gerente','repositor']);
  var abaRec   = _abaOuCriar(ss, 'Recebimentos',    RECEBIMENTOS_COLS);
  var abaItems = _abaOuCriar(ss, 'RecebimentoItens', RECEBIMENTO_ITENS_COLS);
  var linhas   = abaRec.getDataRange().getValues();
  var linhasIt = abaItems.getDataRange().getValues();
  // índice de itens por recebimento
  var itensMap = {};
  for (var i = 1; i < linhasIt.length; i++) {
    var l = linhasIt[i];
    if (!l[0]) continue;
    var rid = l[1];
    if (!itensMap[rid]) itensMap[rid] = [];
    itensMap[rid].push({ produtoId: l[2], produtoNome: l[3],
      quantidade: l[4], precoCusto: l[5], loteNumero: l[6], dataValidade: l[7] });
  }
  var limite       = parseInt(p.limite) || 20;
  var recebimentos = [];
  for (var i = linhas.length - 1; i >= 1 && recebimentos.length < limite; i--) {
    var l = linhas[i];
    if (!l[0]) continue;
    recebimentos.push({ id: l[0], data: l[1], operadorId: l[2], operadorNome: l[3],
      fornecedor: l[4], notaFiscal: l[5], totalItens: l[6],
      itens: itensMap[l[0]] || [] });
  }
  return { ok: true, recebimentos: recebimentos };
}

// ─────────────────────────────────────────
// RELATÓRIOS
// ─────────────────────────────────────────

function getRelatorio(p, ss) {
  _verificarPerfil(p, ['admin','gerente']);
  _exigir(p, ['dataInicio','dataFim']);
  var aba = _aba(ss,'Sales');
  var linhas = aba.getDataRange().getValues();
  var di = new Date(p.dataInicio), df = new Date(p.dataFim);
  df.setHours(23,59,59);
  var totalVendas=0, dinheiro=0, cartao=0, pix=0, numVendas=0;
  for (var i = 1; i < linhas.length; i++) {
    if (linhas[i][9] !== 'concluida') continue;
    var dt = new Date(linhas[i][4]);
    if (dt < di || dt > df) continue;
    totalVendas += parseFloat(linhas[i][5])||0; numVendas++;
    var forma = linhas[i][7];
    if (forma==='dinheiro') dinheiro+=parseFloat(linhas[i][5])||0;
    else if (forma==='cartao'||forma==='cartao_credito'||forma==='cartao_debito') cartao+=parseFloat(linhas[i][5])||0;
    else if (forma==='pix') pix+=parseFloat(linhas[i][5])||0;
    else { try { var pg=JSON.parse(linhas[i][8]); dinheiro+=pg.dinheiro||0; cartao+=pg.cartao||0; pix+=pg.pix||0; } catch(_) {} }
  }
  return { ok:true, periodo:{inicio:p.dataInicio,fim:p.dataFim}, totalVendas:totalVendas, numVendas:numVendas,
           ticketMedio: numVendas>0 ? totalVendas/numVendas : 0,
           formasPagamento:{dinheiro:dinheiro,cartao:cartao,pix:pix},
           topProdutos: _topProdutosVendidos(p.dataInicio, p.dataFim, ss) };
}

function getVendasDia(p, ss) {
  _verificarPerfil(p, ['admin','gerente','caixa']);
  var hoje = p.data || new Date().toISOString().split('T')[0];
  return getRelatorio({ perfil:p.perfil, dataInicio:hoje+'T00:00:00', dataFim:hoje+'T23:59:59' }, ss);
}

function _topProdutosVendidos(dataInicio, dataFim, ss) {
  var di = new Date(dataInicio), df = new Date(dataFim);
  df.setHours(23,59,59);
  var vendasValidas = {};
  _aba(ss,'Sales').getDataRange().getValues().forEach(function(l,i){
    if (i===0 || l[9]!=='concluida') return;
    var dt = new Date(l[4]);
    if (dt>=di && dt<=df) vendasValidas[l[0]] = true;
  });
  var acum = {};
  _aba(ss,'SaleItems').getDataRange().getValues().forEach(function(l,i){
    if (i===0 || !vendasValidas[l[0]]) return;
    if (!acum[l[1]]) acum[l[1]] = {nome:l[3], qtd:0, total:0};
    acum[l[1]].qtd += parseFloat(l[4])||0;
    acum[l[1]].total += parseFloat(l[6])||0;
  });
  return Object.keys(acum).map(function(k){ return {produtoId:k, nome:acum[k].nome, qtd:acum[k].qtd, total:acum[k].total}; })
    .sort(function(a,b){return b.qtd-a.qtd;}).slice(0,10);
}

// ─────────────────────────────────────────
// ESTOQUE
// ─────────────────────────────────────────

function getEstoque(p, ss) {
  _verificarPerfil(p, ['admin','gerente','repositor']);
  var linhas = _aba(ss,'Products').getDataRange().getValues();
  var produtos = [];
  for (var i = 1; i < linhas.length; i++) {
    var l = linhas[i];
    if (!l[0] || l[9]===false) continue;
    produtos.push(Object.assign(_mapProduto(l), { alertaBaixo: parseFloat(l[7])<=parseFloat(l[8]) && parseFloat(l[8])>0 }));
  }
  produtos.sort(function(a,b){return b.alertaBaixo-a.alertaBaixo;});
  return { ok:true, produtos:produtos };
}

// ─────────────────────────────────────────
// USUÁRIOS
// ─────────────────────────────────────────

function getUsuarios(p, ss) {
  _verificarPerfil(p, ['admin','gerente']);
  var linhas = _aba(ss,'Users').getDataRange().getValues();
  var usuarios = [];
  for (var i = 1; i < linhas.length; i++) {
    if (!linhas[i][0]) continue;
    var perms = [];
    try { perms = JSON.parse(linhas[i][7] || '[]'); } catch(_) {}
    usuarios.push({id:linhas[i][0], nome:linhas[i][1], perfil:linhas[i][2], email:linhas[i][3],
      ativo:linhas[i][5], criadoEm:linhas[i][6], permissoes:perms});
  }
  return { ok:true, usuarios:usuarios };
}

function salvarUsuario(p, ss) {
  _verificarPerfil(p, ['admin']);
  _exigir(p, ['nome','perfil','email']);
  var aba = _aba(ss,'Users');
  var agora = new Date().toISOString();
  var permsStr = JSON.stringify(Array.isArray(p.permissoes) ? p.permissoes : []);
  if (p.id) {
    var linhas = aba.getDataRange().getValues();
    for (var i = 1; i < linhas.length; i++) {
      if (linhas[i][0] !== p.id) continue;
      var r = i+1;
      aba.getRange(r,2).setValue(p.nome);
      aba.getRange(r,3).setValue(p.perfil);
      aba.getRange(r,4).setValue(p.email);
      if (p.pin) aba.getRange(r,5).setValue(p.pin.toString());
      aba.getRange(r,6).setValue(p.ativo!==false);
      aba.getRange(r,8).setValue(permsStr);
      return { ok:true };
    }
    return { ok:false, erro:'Usuário não encontrado.' };
  }
  // verificar email duplicado
  var check = aba.getDataRange().getValues();
  for (var j = 1; j < check.length; j++) {
    if (check[j][3].toString().toLowerCase() === p.email.toLowerCase()) return { ok:false, erro:'E-mail já cadastrado.' };
  }
  if (!p.pin) return { ok:false, erro:'PIN obrigatório para novo usuário.' };
  var id = Utilities.getUuid();
  aba.appendRow([id, p.nome, p.perfil, p.email, p.pin.toString(), true, agora, permsStr]);
  return { ok:true, id:id };
}

// ─────────────────────────────────────────
// ADMIN — PAGAMENTOS E ASSINATURAS
// ─────────────────────────────────────────

function adminRegistrarPagamento(p) {
  _exigir(p, ['clienteId', 'valor', 'meses']);
  var master = SpreadsheetApp.openById(MASTER_SHEET_ID);

  // garantir aba Pagamentos
  var abaPag = master.getSheetByName('Pagamentos');
  if (!abaPag) {
    abaPag = master.insertSheet('Pagamentos');
    var cols = ['id','clienteId','nomeLoja','valor','meses','metodoPagamento','observacao','dataHora'];
    abaPag.getRange(1,1,1,cols.length).setValues([cols]).setFontWeight('bold').setBackground('#1a73e8').setFontColor('#fff');
  }

  // buscar nome da loja para facilitar leitura da aba
  var abaClientes = master.getSheetByName('Clientes');
  var dados = abaClientes.getDataRange().getValues();
  var nomeLoja = p.clienteId;
  var linhaCliente = -1;
  for (var i = 1; i < dados.length; i++) {
    if (dados[i][0] === p.clienteId) { nomeLoja = dados[i][3]; linhaCliente = i + 1; break; }
  }
  if (linhaCliente < 0) return { ok: false, erro: 'Cliente não encontrado.' };

  // gravar pagamento
  var id = Utilities.getUuid();
  var agora = new Date().toISOString();
  abaPag.appendRow([id, p.clienteId, nomeLoja, parseFloat(p.valor), parseInt(p.meses), p.metodoPagamento||'manual', p.observacao||'', agora]);

  // estender dataVencimento a partir do vencimento atual (ou de hoje se atrasado)
  var vencAtual = dados[linhaCliente-1][7] ? new Date(dados[linhaCliente-1][7]) : new Date();
  var base = vencAtual > new Date() ? vencAtual : new Date();
  var novoVenc = new Date(base);
  novoVenc.setMonth(novoVenc.getMonth() + parseInt(p.meses));
  var novoVencStr = novoVenc.toISOString().split('T')[0];
  abaClientes.getRange(linhaCliente, 7).setValue('ativo');
  abaClientes.getRange(linhaCliente, 8).setValue(novoVencStr);

  return { ok: true, pagamentoId: id, novoVencimento: novoVencStr };
}

function adminGetPagamentos(p) {
  var master = SpreadsheetApp.openById(MASTER_SHEET_ID);
  var abaPag = master.getSheetByName('Pagamentos');
  if (!abaPag) return { ok: true, pagamentos: [] };
  var dados = abaPag.getDataRange().getValues();
  var pagamentos = [];
  for (var i = 1; i < dados.length; i++) {
    if (!dados[i][0]) continue;
    if (p.clienteId && dados[i][1] !== p.clienteId) continue;
    pagamentos.push({ id:dados[i][0], clienteId:dados[i][1], nomeLoja:dados[i][2],
      valor:dados[i][3], meses:dados[i][4], metodoPagamento:dados[i][5],
      observacao:dados[i][6], dataHora:dados[i][7] });
  }
  pagamentos.sort(function(a,b) { return new Date(b.dataHora) - new Date(a.dataHora); });
  return { ok: true, pagamentos: pagamentos };
}

function adminExtenderTrial(p) {
  _exigir(p, ['clienteId', 'dias']);
  var novoVenc = new Date();
  novoVenc.setDate(novoVenc.getDate() + parseInt(p.dias));
  return adminAtualizarCliente({ clienteId: p.clienteId, status: 'ativo', dataVencimento: novoVenc.toISOString().split('T')[0] });
}

// Varre todos os clientes ativos e cancela os que passaram de 67 dias em atraso
// Recomendado: agendar este trigger para rodar uma vez por dia no GAS (Triggers > Time-driven)
function adminVerificarInadimplentes() {
  var master = SpreadsheetApp.openById(MASTER_SHEET_ID);
  var aba = master.getSheetByName('Clientes');
  var dados = aba.getDataRange().getValues();
  var hoje = new Date();
  var atualizados = [];
  for (var i = 1; i < dados.length; i++) {
    if (!dados[i][0] || dados[i][6] !== 'ativo' || !dados[i][7]) continue;
    var diasAtraso = Math.floor((hoje - new Date(dados[i][7])) / 86400000);
    if (diasAtraso > 67) {
      aba.getRange(i+1, 7).setValue('cancelado');
      atualizados.push({ id: dados[i][0], nomeLoja: dados[i][3], diasAtraso: diasAtraso });
    }
  }
  return { ok: true, verificados: dados.length - 1, cancelados: atualizados };
}

// ─────────────────────────────────────────
// INICIALIZAÇÃO DA PLANILHA MASTER
// ─────────────────────────────────────────

function inicializarMaster() {
  var master = SpreadsheetApp.openById(MASTER_SHEET_ID);
  var abaClientes = master.getSheetByName('Clientes');
  if (!abaClientes) abaClientes = master.insertSheet('Clientes');
  var cols = ['id','token','sheetId','nomeLoja','cnpj','plano','status','dataVencimento','criadoEm'];
  abaClientes.getRange(1,1,1,cols.length).setValues([cols]).setFontWeight('bold').setBackground('#1a73e8').setFontColor('#fff');
  // aba de pagamentos
  var abaPag = master.getSheetByName('Pagamentos');
  if (!abaPag) abaPag = master.insertSheet('Pagamentos');
  abaPag.getRange(1,1,1,8).setValues([['id','clienteId','nomeLoja','valor','meses','metodoPagamento','observacao','dataHora']]).setFontWeight('bold').setBackground('#1a73e8').setFontColor('#fff');
  // aba de log de acesso
  var abaLog = master.getSheetByName('Log');
  if (!abaLog) abaLog = master.insertSheet('Log');
  abaLog.getRange(1,1,1,4).setValues([['token','acao','horario','ip']]).setFontWeight('bold').setBackground('#333').setFontColor('#fff');
  return { ok:true, mensagem:'Master inicializada. Configure MASTER_SHEET_ID e ADMIN_TOKEN e reimplante.' };
}

// ─────────────────────────────────────────
// INICIALIZAÇÃO DAS ABAS DO CLIENTE
// ─────────────────────────────────────────

// ─────────────────────────────────────────
// FASE 4 — CLIENTES E FIADO
// ─────────────────────────────────────────

var CLIENTES_COLS = ['id','nome','cpf','telefone','email','limiteFiado','saldo','ativo','criadoEm','updatedAt'];

function _mapCliente(l) {
  return { id:l[0], nome:l[1], cpf:l[2], telefone:l[3], email:l[4],
           limiteFiado:parseFloat(l[5])||0, saldo:parseFloat(l[6])||0,
           ativo:l[7]!==false, criadoEm:l[8], updatedAt:l[9] };
}

function getClientes(p, ss) {
  _verificarPerfil(p, ['admin','gerente']);
  var aba = _abaOuCriar(ss, 'Clientes', CLIENTES_COLS);
  var linhas = aba.getDataRange().getValues();
  var clientes = [];
  for (var i = 1; i < linhas.length; i++) {
    if (!linhas[i][0] || linhas[i][7] === false) continue;
    clientes.push(_mapCliente(linhas[i]));
  }
  clientes.sort(function(a,b){ return a.nome.localeCompare(b.nome); });
  return { ok: true, clientes: clientes };
}

function salvarCliente(p, ss) {
  _verificarPerfil(p, ['admin','gerente']);
  _exigir(p, ['nome']);
  var aba = _abaOuCriar(ss, 'Clientes', CLIENTES_COLS);
  var linhas = aba.getDataRange().getValues();
  var agora = new Date().toISOString();
  if (p.id) {
    for (var i = 1; i < linhas.length; i++) {
      if (linhas[i][0] === p.id) {
        aba.getRange(i+1,1,1,10).setValues([[p.id, p.nome, p.cpf||'', p.telefone||'', p.email||'',
          parseFloat(p.limiteFiado)||0, parseFloat(linhas[i][6])||0,
          p.ativo !== false, linhas[i][8], agora]]);
        return { ok: true, id: p.id };
      }
    }
    return { ok: false, erro: 'Cliente não encontrado.' };
  }
  var novoId = Utilities.getUuid();
  aba.appendRow([novoId, p.nome, p.cpf||'', p.telefone||'', p.email||'',
    parseFloat(p.limiteFiado)||0, 0, true, agora, agora]);
  return { ok: true, id: novoId };
}

function getDevedores(p, ss) {
  _verificarPerfil(p, ['admin','gerente','caixa']);
  var aba = _abaOuCriar(ss, 'Clientes', CLIENTES_COLS);
  var linhas = aba.getDataRange().getValues();
  var devedores = [];
  for (var i = 1; i < linhas.length; i++) {
    if (!linhas[i][0] || linhas[i][7] === false) continue;
    if (parseFloat(linhas[i][6]) > 0) devedores.push(_mapCliente(linhas[i]));
  }
  devedores.sort(function(a,b){ return b.saldo - a.saldo; });
  return { ok: true, clientes: devedores };
}

function receberFiado(p, ss) {
  _verificarPerfil(p, ['admin','gerente','caixa']);
  _exigir(p, ['clienteId','valor']);
  var valor = parseFloat(p.valor);
  if (valor <= 0) throw new Error('Valor deve ser maior que zero.');
  _atualizarSaldoCliente(ss, p.clienteId, -valor);
  // registra no StockMovements como crédito de fiado
  _aba(ss,'StockMovements').appendRow([Utilities.getUuid(), p.clienteId, 'recebimento_fiado',
    valor, p.obs||p.observacao||'Recebimento de fiado', p.operadorId||'', new Date().toISOString()]);
  return { ok: true };
}

function _atualizarSaldoCliente(ss, clienteId, delta) {
  var aba = _abaOuCriar(ss, 'Clientes', CLIENTES_COLS);
  var linhas = aba.getDataRange().getValues();
  for (var i = 1; i < linhas.length; i++) {
    if (linhas[i][0] === clienteId) {
      var novoSaldo = Math.max(0, (parseFloat(linhas[i][6])||0) + delta);
      aba.getRange(i+1, 7).setValue(novoSaldo);
      aba.getRange(i+1, 10).setValue(new Date().toISOString());
      return;
    }
  }
}

// busca rápida de cliente para o PDV (fiado)
function buscarCliente(p, ss) {
  _verificarPerfil(p, ['admin','gerente','caixa']);
  var q = (p.q || '').toLowerCase().trim();
  if (q.length < 2) return { ok: true, clientes: [] };
  var aba = _abaOuCriar(ss, 'Clientes', CLIENTES_COLS);
  var linhas = aba.getDataRange().getValues();
  var resultado = [];
  for (var i = 1; i < linhas.length; i++) {
    if (!linhas[i][0] || linhas[i][7] === false) continue;
    if (String(linhas[i][1]).toLowerCase().indexOf(q) >= 0 ||
        String(linhas[i][2]).indexOf(q) >= 0 ||
        String(linhas[i][3]).indexOf(q) >= 0) {
      resultado.push(_mapCliente(linhas[i]));
      if (resultado.length >= 8) break;
    }
  }
  return { ok: true, clientes: resultado };
}

// ─────────────────────────────────────────
// FASE 4 — INVENTÁRIO
// ─────────────────────────────────────────

function registrarInventario(p, ss) {
  _verificarPerfil(p, ['admin','gerente']);
  _exigir(p, ['itens']);
  if (!p.itens || !p.itens.length) return { ok: false, erro: 'Nenhum item informado.' };
  var abaProd = _aba(ss, 'Products');
  var linhasProd = abaProd.getDataRange().getValues();
  var abaMov = _aba(ss, 'StockMovements');
  var agora = new Date().toISOString();
  var ajustados = 0;
  for (var j = 0; j < p.itens.length; j++) {
    var item = p.itens[j];
    var qtdFisica = parseFloat(item.contagem !== undefined ? item.contagem : item.qtdFisica);
    if (isNaN(qtdFisica) || qtdFisica < 0) continue;
    for (var k = 1; k < linhasProd.length; k++) {
      if (linhasProd[k][0] === item.produtoId) {
        var estoqueAtual = parseFloat(linhasProd[k][7]) || 0;
        var diferenca = qtdFisica - estoqueAtual;
        if (diferenca === 0) break;
        abaProd.getRange(k+1, 8).setValue(qtdFisica);
        linhasProd[k][7] = qtdFisica;
        abaMov.appendRow([Utilities.getUuid(), item.produtoId,
          diferenca > 0 ? 'ajuste_positivo' : 'ajuste_negativo',
          Math.abs(diferenca), 'Inventário: ' + estoqueAtual + ' → ' + qtdFisica,
          p.operadorId || '', agora]);
        ajustados++;
        break;
      }
    }
  }
  return { ok: true, ajustados: ajustados };
}

// ─────────────────────────────────────────
// FASE 4 — IMPORTAÇÃO DE CATÁLOGO CSV
// ─────────────────────────────────────────

function importarProdutos(p, ss) {
  _verificarPerfil(p, ['admin','gerente']);
  _exigir(p, ['itens']);
  if (!p.itens || !p.itens.length) return { ok: false, erro: 'Nenhum item.' };
  var abaProd = _aba(ss, 'Products');
  var linhasProd = abaProd.getDataRange().getValues();
  var agora = new Date().toISOString();
  var inseridos = 0, atualizados = 0;
  for (var j = 0; j < p.itens.length; j++) {
    var item = p.itens[j];
    if (!item.nome) continue;
    var encontrado = false;
    for (var k = 1; k < linhasProd.length; k++) {
      var matchCodigo = item.codigoBarras && linhasProd[k][1] === item.codigoBarras;
      var matchNome   = !item.codigoBarras && linhasProd[k][2].toLowerCase() === item.nome.toLowerCase();
      if (matchCodigo || matchNome) {
        // atualiza preço e estoque, mantém id e histórico
        abaProd.getRange(k+1, 3).setValue(item.nome);
        abaProd.getRange(k+1, 4).setValue(item.categoria || linhasProd[k][3]);
        if (item.precoCusto) abaProd.getRange(k+1, 6).setValue(parseFloat(item.precoCusto)||0);
        abaProd.getRange(k+1, 7).setValue(parseFloat(item.precoVenda)||0);
        if (item.estoque !== undefined) abaProd.getRange(k+1, 8).setValue(parseFloat(item.estoque)||0);
        abaProd.getRange(k+1, 11).setValue(agora);
        linhasProd[k][2] = item.nome;
        atualizados++;
        encontrado = true;
        break;
      }
    }
    if (!encontrado) {
      var novoId = Utilities.getUuid();
      var novaLinha = [novoId, item.codigoBarras||'', item.nome, item.categoria||'',
        item.unidade||'un', parseFloat(item.precoCusto)||0, parseFloat(item.precoVenda)||0,
        parseFloat(item.estoque)||0, parseFloat(item.estoqueMinimo)||0, true, agora, ''];
      abaProd.appendRow(novaLinha);
      linhasProd.push(novaLinha);
      inseridos++;
    }
  }
  return { ok: true, inseridos: inseridos, atualizados: atualizados };
}

function _inicializarAbasCliente(ss, nomeLoja, cnpj) {
  var abas = {
    Config:         ['chave','valor'],
    Users:          ['id','nome','perfil','email','pin','ativo','criadoEm','permissoes'],
    UserLogs:       ['id','usuarioId','usuarioNome','perfil','evento','dataHora','deviceId'],
    Fechamentos:    ['id','data','operadorId','operadorNome','geradoEm','urlDrive','automatico','totalVendas','totalDinheiro','totalCartao','totalPix'],
    Products:       ['id','codigoBarras','nome','categoria','unidade','precoCusto','precoVenda','estoque','estoqueMinimo','ativo','updatedAt','dataValidade'],
    Sales:          ['id','caixaId','operadorId','operadorNome','dataHora','total','desconto','formaPagamento','pagamentos','status','deviceId'],
    SaleItems:      ['vendaId','produtoId','codigoBarras','nome','qtd','precoUnitario','total'],
    CaixaSessoes:   ['id','operadorId','operadorNome','abertura','fechamento','status','valorAbertura','totalVendas','totalDinheiro','totalCartao','totalPix','observacao'],
    StockMovements:   ['id','produtoId','tipo','qtd','motivo','operadorId','dataHora'],
    Lotes:            ['id','produtoId','codigoBarras','numero','dataValidade','quantidade','dataEntrada','fornecedor','notaFiscal','updatedAt'],
    Recebimentos:     ['id','data','operadorId','operadorNome','fornecedor','notaFiscal','totalItens','createdAt'],
    RecebimentoItens: ['id','recebimentoId','produtoId','produtoNome','quantidade','precoCusto','loteNumero','dataValidade','createdAt'],
    MovCaixa:         ['id','caixaId','operadorId','operadorNome','tipo','valor','motivo','dataHora'],
    Clientes:         ['id','nome','cpf','telefone','email','limiteFiado','saldo','ativo','criadoEm','updatedAt']
  };
  for (var nome in abas) {
    var aba = ss.getSheetByName(nome) || ss.insertSheet(nome);
    aba.getRange(1,1,1,abas[nome].length).setValues([abas[nome]]).setFontWeight('bold').setBackground('#1a73e8').setFontColor('#fff');
  }
  // admin padrão (coluna permissoes = '[]' — admin não precisa pois tem acesso total)
  var abaUsers = ss.getSheetByName('Users');
  if (abaUsers.getLastRow() < 2) {
    abaUsers.appendRow([Utilities.getUuid(),'Administrador','admin','admin@'+nomeLoja.toLowerCase().replace(/\s+/g,'')+'.com','1234',true,new Date().toISOString(),'[]']);
  }
  // config padrão
  var abaCfg = ss.getSheetByName('Config');
  if (abaCfg.getLastRow() < 2) {
    [['nomeEstabelecimento',nomeLoja],['cnpj',cnpj],['telefone',''],['endereco',''],
     ['corMarca','#16a34a'],['versao','1.0.0'],['horarioFechamento','23:00'],['alertaValidadeDias','15']]
      .forEach(function(par){ abaCfg.appendRow(par); });
  }
}

// ─────────────────────────────────────────
// PIN DE CONFIGURAÇÃO (protege "Configurar servidor" na tela de login)
// ─────────────────────────────────────────

// Rota pública — chamada ANTES do login, sem token nem adminToken
function verificarCfgPin(p) {
  var stored = PropertiesService.getScriptProperties().getProperty('CFG_PIN') || '1234';
  if (!p.pin || p.pin.toString() !== stored) return { ok: false, erro: 'PIN incorreto.' };
  return { ok: true };
}

// Rota admin — altera o PIN (default: '1234')
function adminSetCfgPin(p) {
  _exigir(p, ['pin']);
  var novo = p.pin.toString().replace(/\D/g,'');
  if (novo.length < 4) return { ok: false, erro: 'PIN deve ter no mínimo 4 dígitos.' };
  PropertiesService.getScriptProperties().setProperty('CFG_PIN', novo);
  return { ok: true };
}

// ─────────────────────────────────────────
// ADMIN — DELETAR CLIENTE (remove planilha + Drive + master)
// ─────────────────────────────────────────

function adminDeletarCliente(p) {
  _exigir(p, ['clienteId']);
  var master = SpreadsheetApp.openById(MASTER_SHEET_ID);
  var aba = master.getSheetByName('Clientes');
  var dados = aba.getDataRange().getValues();
  for (var i = 1; i < dados.length; i++) {
    if (dados[i][0] !== p.clienteId) continue;
    var sheetId   = dados[i][2];
    var nomeLoja  = dados[i][3];
    var erros = [];

    // 1. Mover planilha do cliente para a lixeira
    if (sheetId) {
      try { DriveApp.getFileById(sheetId).setTrashed(true); }
      catch(e) { erros.push('planilha: ' + e.message); }
    }

    // 2. Mover pasta de relatórios do Drive para a lixeira
    if (nomeLoja) {
      try {
        var pastas = DriveApp.getFoldersByName('I.Merca — ' + nomeLoja);
        while (pastas.hasNext()) pastas.next().setTrashed(true);
      } catch(e) { erros.push('Drive: ' + e.message); }
    }

    // 3. Remover linha da master
    aba.deleteRow(i + 1);
    return { ok: true, nomeLoja: nomeLoja, erros: erros.length ? erros : undefined };
  }
  return { ok: false, erro: 'Cliente não encontrado.' };
}

// Função de conveniência para usar no console do GAS
// Exemplo: cadastrarClienteConsole('Mercadinho da Maria', 'padrao', '11.222.333/0001-44')
function cadastrarClienteConsole(nomeLoja, plano, cnpj) {
  var r = adminCadastrarCliente({ adminToken: ADMIN_TOKEN, nomeLoja: nomeLoja, plano: plano || 'padrao', cnpj: cnpj || '' });
  Logger.log(JSON.stringify(r, null, 2));
  Logger.log('\n\nConfigure o frontend do cliente com:\n  urlGas: URL desta implantação\n  token: ' + r.token);
  return r;
}

// ─────────────────────────────────────────
// PERMISSÕES GRANULARES
// ─────────────────────────────────────────

// Admin tem acesso irrestrito. Gerente precisa de permissão extra para funcionalidades além do básico.
// Outros perfis: apenas as rotas explicitamente listadas em _verificarPerfil().
function _temPermissao(p, permissao) {
  if (p.perfil === 'admin') return true;
  if (!p.permissoes) return false;
  var perms = Array.isArray(p.permissoes) ? p.permissoes : [];
  try { if (typeof p.permissoes === 'string') perms = JSON.parse(p.permissoes); } catch(_) {}
  return perms.indexOf(permissao) >= 0;
}

// ─────────────────────────────────────────
// LOGS DE USUÁRIO (presença e rastreio)
// ─────────────────────────────────────────

function registrarLogin(p, ss) {
  _exigir(p, ['usuarioId','usuarioNome','perfil']);
  var aba = _aba(ss, 'UserLogs');
  aba.appendRow([Utilities.getUuid(), p.usuarioId, p.usuarioNome, p.perfil, 'login', new Date().toISOString(), p.deviceId||'']);
  return { ok: true };
}

function registrarLogout(p, ss) {
  _exigir(p, ['usuarioId']);
  var aba = _aba(ss, 'UserLogs');
  aba.appendRow([Utilities.getUuid(), p.usuarioId, p.usuarioNome||'', p.perfil||'', 'logout', new Date().toISOString(), p.deviceId||'']);
  return { ok: true };
}

// ─────────────────────────────────────────
// FECHAMENTO DE DIA
// ─────────────────────────────────────────

function fecharDia(p, ss, cliente) {
  if (p.perfil !== 'admin' && !_temPermissao(p, 'fechar_dia')) {
    return { ok: false, erro: 'Sem permissão para fechar o dia.' };
  }
  var data = p.data || new Date().toISOString().split('T')[0]; // YYYY-MM-DD
  var automatico = p.automatico === true || p.automatico === 'true';

  // coletar dados do dia
  var usuarios  = _coletarUsuariosAtivos(ss);
  var userLogs  = _coletarLogsDia(ss, data);
  var caixas    = _coletarCaixasDia(ss, data);
  var vendas    = _coletarVendasDia(ss, data);
  var cfg       = _getConfigMap(ss);

  // calcular totais
  var totais = { vendas: 0, dinheiro: 0, cartao: 0, pix: 0 };
  vendas.forEach(function(v) {
    if (v.status === 'cancelada') return;
    totais.vendas += parseFloat(v.total) || 0;
    try {
      var pags = typeof v.pagamentos === 'string' ? JSON.parse(v.pagamentos) : (v.pagamentos || []);
      pags.forEach(function(pg) {
        var val = parseFloat(pg.valor) || 0;
        if (pg.forma === 'dinheiro') totais.dinheiro += val;
        else if (pg.forma === 'cartao_credito' || pg.forma === 'cartao_debito') totais.cartao += val;
        else if (pg.forma === 'pix') totais.pix += val;
      });
    } catch(_) {}
  });

  // gerar HTML do relatório
  var nomeLoja = cfg.nomeEstabelecimento || cliente.nomeLoja || 'Loja';
  var html = _gerarHtmlRelatorio(data, nomeLoja, cfg, userLogs, usuarios, caixas, vendas, totais, automatico);

  // salvar no Drive
  var urlDrive = '';
  try { urlDrive = _salvarRelatorioDrive(nomeLoja, data, html); } catch(e) { urlDrive = 'Erro Drive: ' + e.message; }

  // registrar na aba Fechamentos
  var abaFech = _aba(ss, 'Fechamentos');
  var id = Utilities.getUuid();
  abaFech.appendRow([id, data, p.usuarioId||'auto', p.usuarioNome||'automático', new Date().toISOString(),
    urlDrive, automatico, totais.vendas, totais.dinheiro, totais.cartao, totais.pix]);

  return { ok: true, id: id, data: data, totais: totais, urlDrive: urlDrive, html: html };
}

function getRelatorioFechamento(p, ss) {
  _exigir(p, ['data']);
  var aba = _aba(ss, 'Fechamentos');
  var linhas = aba.getDataRange().getValues();
  for (var i = 1; i < linhas.length; i++) {
    if (linhas[i][1] === p.data) {
      return { ok: true, fechamento: {
        id: linhas[i][0], data: linhas[i][1], operadorId: linhas[i][2], operadorNome: linhas[i][3],
        geradoEm: linhas[i][4], urlDrive: linhas[i][5], automatico: linhas[i][6],
        totalVendas: linhas[i][7], totalDinheiro: linhas[i][8], totalCartao: linhas[i][9], totalPix: linhas[i][10]
      }};
    }
  }
  return { ok: false, erro: 'Fechamento não encontrado para ' + p.data };
}

function listarFechamentos(p, ss) {
  if (p.perfil !== 'admin' && !_temPermissao(p, 'ver_relatorios')) {
    return { ok: false, erro: 'Sem permissão.' };
  }
  var aba = _aba(ss, 'Fechamentos');
  var linhas = aba.getDataRange().getValues();
  var lista = [];
  for (var i = 1; i < linhas.length; i++) {
    if (!linhas[i][0]) continue;
    if (p.ano  && !linhas[i][1].startsWith(p.ano))  continue;
    if (p.mes  && linhas[i][1].substring(5,7) !== p.mes) continue;
    lista.push({ id:linhas[i][0], data:linhas[i][1], operadorNome:linhas[i][3],
      geradoEm:linhas[i][4], urlDrive:linhas[i][5], automatico:linhas[i][6],
      totalVendas:linhas[i][7] });
  }
  lista.sort(function(a,b) { return b.data.localeCompare(a.data); });
  return { ok: true, fechamentos: lista };
}

// ─── Helpers de coleta para fechamento ───

function _coletarLogsDia(ss, data) {
  var linhas = _aba(ss, 'UserLogs').getDataRange().getValues();
  var logs = [];
  for (var i = 1; i < linhas.length; i++) {
    if (!linhas[i][0]) continue;
    if ((linhas[i][5] || '').toString().startsWith(data)) {
      logs.push({ id:linhas[i][0], usuarioId:linhas[i][1], usuarioNome:linhas[i][2],
        perfil:linhas[i][3], evento:linhas[i][4], dataHora:linhas[i][5] });
    }
  }
  return logs;
}

function _coletarCaixasDia(ss, data) {
  var linhas = _aba(ss, 'CaixaSessoes').getDataRange().getValues();
  var caixas = [];
  for (var i = 1; i < linhas.length; i++) {
    if (!linhas[i][0]) continue;
    var abertura = (linhas[i][3] || '').toString();
    if (abertura.startsWith(data)) {
      caixas.push({ id:linhas[i][0], operadorId:linhas[i][1], operadorNome:linhas[i][2],
        abertura:linhas[i][3], fechamento:linhas[i][4], status:linhas[i][5],
        valorAbertura:linhas[i][6], totalVendas:linhas[i][7],
        totalDinheiro:linhas[i][8], totalCartao:linhas[i][9], totalPix:linhas[i][10] });
    }
  }
  return caixas;
}

function _coletarVendasDia(ss, data) {
  var linhas = _aba(ss, 'Sales').getDataRange().getValues();
  var vendas = [];
  for (var i = 1; i < linhas.length; i++) {
    if (!linhas[i][0]) continue;
    if ((linhas[i][4] || '').toString().startsWith(data)) {
      vendas.push({ id:linhas[i][0], operadorId:linhas[i][2], operadorNome:linhas[i][3],
        dataHora:linhas[i][4], total:linhas[i][5], desconto:linhas[i][6],
        formaPagamento:linhas[i][7], pagamentos:linhas[i][8], status:linhas[i][9] });
    }
  }
  return vendas;
}

function _coletarUsuariosAtivos(ss) {
  var linhas = _aba(ss, 'Users').getDataRange().getValues();
  var usuarios = [];
  for (var i = 1; i < linhas.length; i++) {
    if (!linhas[i][0] || linhas[i][5] === false) continue;
    usuarios.push({ id:linhas[i][0], nome:linhas[i][1], perfil:linhas[i][2] });
  }
  return usuarios;
}

function _getConfigMap(ss) {
  var linhas = _aba(ss, 'Config').getDataRange().getValues();
  var cfg = {};
  for (var i = 1; i < linhas.length; i++) { if (linhas[i][0]) cfg[linhas[i][0]] = linhas[i][1]; }
  return cfg;
}

// ─── Gerador de HTML do relatório ───

function _gerarHtmlRelatorio(data, nomeLoja, cfg, userLogs, usuarios, caixas, vendas, totais, automatico) {
  var dataFmt = data.split('-').reverse().join('/');
  var geradoEm = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'dd/MM/yyyy HH:mm');

  // usuários que logaram no dia
  var idsQuePresentearam = {};
  userLogs.filter(function(l) { return l.evento === 'login'; })
    .forEach(function(l) { idsQuePresentearam[l.usuarioId] = l; });

  // resumo por operador (vendas)
  var porOperador = {};
  vendas.filter(function(v) { return v.status !== 'cancelada'; }).forEach(function(v) {
    var op = v.operadorNome || v.operadorId;
    if (!porOperador[op]) porOperador[op] = { qtd: 0, total: 0 };
    porOperador[op].qtd++;
    porOperador[op].total += parseFloat(v.total) || 0;
  });

  function fmt(v) { return 'R$ ' + parseFloat(v||0).toFixed(2).replace('.',','); }
  function esc(s) { return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }

  var rowsPresenca = usuarios.map(function(u) {
    var presente = !!idsQuePresentearam[u.id];
    var log = idsQuePresentearam[u.id];
    var hora = log ? log.dataHora.substring(11,16) : '—';
    return '<tr><td>'+esc(u.nome)+'</td><td>'+esc(u.perfil)+'</td>'
      +'<td style="color:'+(presente?'#166534':'#991b1b')+'">'+(presente?'✓ Presente':'✗ Ausente')+'</td>'
      +'<td>'+hora+'</td></tr>';
  }).join('');

  var rowsCaixas = caixas.map(function(c) {
    var ab = c.abertura ? c.abertura.toString().substring(11,16) : '—';
    var fc = c.fechamento ? c.fechamento.toString().substring(11,16) : (c.status==='aberto'?'<b>Aberto</b>':'—');
    return '<tr><td>'+esc(c.operadorNome)+'</td><td>'+ab+'</td><td>'+fc+'</td>'
      +'<td>'+fmt(c.valorAbertura)+'</td><td>'+fmt(c.totalVendas)+'</td></tr>';
  }).join('') || '<tr><td colspan="5" style="text-align:center;color:#888">Nenhum caixa aberto</td></tr>';

  var rowsOperador = Object.keys(porOperador).map(function(op) {
    var d = porOperador[op];
    return '<tr><td>'+esc(op)+'</td><td>'+d.qtd+'</td><td>'+fmt(d.total)+'</td></tr>';
  }).join('') || '<tr><td colspan="3" style="text-align:center;color:#888">Nenhuma venda</td></tr>';

  var vendasValidas = vendas.filter(function(v){ return v.status !== 'cancelada'; });
  var vendasCanceladas = vendas.filter(function(v){ return v.status === 'cancelada'; });

  return '<!DOCTYPE html><html lang="pt-BR"><head><meta charset="UTF-8">'
    +'<title>Fechamento '+dataFmt+' — '+esc(nomeLoja)+'</title>'
    +'<style>'
    +'*{margin:0;padding:0;box-sizing:border-box}'
    +'body{font-family:Arial,sans-serif;font-size:13px;color:#111;padding:16px;max-width:800px;margin:0 auto}'
    +'h1{font-size:18px;color:#065f46;margin-bottom:4px}'
    +'h2{font-size:14px;color:#064e3b;margin:16px 0 6px;border-bottom:1px solid #d1fae5;padding-bottom:4px}'
    +'table{width:100%;border-collapse:collapse;margin-bottom:8px}'
    +'th{background:#065f46;color:#fff;padding:5px 8px;text-align:left;font-size:12px}'
    +'td{padding:4px 8px;border-bottom:1px solid #e5e7eb;font-size:12px}'
    +'.tile{display:inline-block;background:#f0fdf4;border:1px solid #bbf7d0;border-radius:8px;padding:10px 18px;margin:4px;text-align:center}'
    +'.tile-val{font-size:20px;font-weight:800;color:#065f46}'
    +'.tile-label{font-size:11px;color:#6b7280}'
    +'.aviso{background:#fef3c7;border:1px solid #fcd34d;padding:8px 12px;border-radius:6px;margin-bottom:12px;font-size:12px}'
    +'@media print{'
    +'  @page{size:80mm auto;margin:4mm}'
    +'  body{font-size:10px;padding:4px;max-width:72mm}'
    +'  h1{font-size:13px} h2{font-size:11px}'
    +'  .tile{display:block;margin:2px 0;padding:4px;border:none;border-bottom:1px dashed #aaa}'
    +'  .tile-val{font-size:14px} .no-print{display:none}'
    +'}'
    +'</style></head><body>'
    +'<div class="no-print" style="text-align:right;margin-bottom:12px">'
    +'<button onclick="window.print()" style="background:#065f46;color:#fff;border:none;padding:8px 16px;border-radius:6px;cursor:pointer;margin-right:8px">🖨️ Imprimir / Térmica</button>'
    +'<button onclick="window.close()" style="background:#6b7280;color:#fff;border:none;padding:8px 16px;border-radius:6px;cursor:pointer">Fechar</button>'
    +'</div>'
    +(automatico ? '<div class="aviso">⚡ Fechamento automático — gerado pelo sistema sem intervenção do operador.</div>' : '')
    +'<h1>📋 Relatório de Fechamento</h1>'
    +'<p style="color:#6b7280;font-size:12px">'+esc(nomeLoja)+' · '+dataFmt+' · Gerado em '+geradoEm+'</p>'
    +'<div style="margin:12px 0">'
    +'<div class="tile"><div class="tile-val">'+fmt(totais.vendas)+'</div><div class="tile-label">Total vendas</div></div>'
    +'<div class="tile"><div class="tile-val">'+vendasValidas.length+'</div><div class="tile-label">Nº vendas</div></div>'
    +'<div class="tile"><div class="tile-val">'+vendasCanceladas.length+'</div><div class="tile-label">Canceladas</div></div>'
    +'<div class="tile"><div class="tile-val">'+fmt(totais.dinheiro)+'</div><div class="tile-label">Dinheiro</div></div>'
    +'<div class="tile"><div class="tile-val">'+fmt(totais.cartao)+'</div><div class="tile-label">Cartão</div></div>'
    +'<div class="tile"><div class="tile-val">'+fmt(totais.pix)+'</div><div class="tile-label">PIX</div></div>'
    +'</div>'
    +'<h2>👥 Presença de Funcionários</h2>'
    +'<table><thead><tr><th>Nome</th><th>Perfil</th><th>Status</th><th>1º Login</th></tr></thead><tbody>'
    +rowsPresenca+'</tbody></table>'
    +'<h2>🧾 Caixas do Dia</h2>'
    +'<table><thead><tr><th>Operador</th><th>Abertura</th><th>Fechamento</th><th>Val. Abertura</th><th>Total Vendas</th></tr></thead><tbody>'
    +rowsCaixas+'</tbody></table>'
    +'<h2>📊 Vendas por Operador</h2>'
    +'<table><thead><tr><th>Operador</th><th>Qtd. Vendas</th><th>Total</th></tr></thead><tbody>'
    +rowsOperador+'</tbody></table>'
    +'<p style="margin-top:16px;font-size:11px;color:#9ca3af;text-align:center">I.Merca — sistema de gestão · '+geradoEm+'</p>'
    +'</body></html>';
}

// ─── Salvar relatório no Google Drive ───

function _salvarRelatorioDrive(nomeLoja, data, html) {
  var pastaNome = 'I.Merca — ' + nomeLoja;
  var ano = data.substring(0, 4);
  var mes = data.substring(5, 7);

  function acharOuCriar(parent, nome) {
    var it = parent.getFoldersByName(nome);
    return it.hasNext() ? it.next() : parent.createFolder(nome);
  }

  var raiz    = acharOuCriar(DriveApp.getRootFolder(), pastaNome);
  var pastaAno = acharOuCriar(raiz, ano);
  var pastaMes = acharOuCriar(pastaAno, mes);

  var nomeArq = 'Fechamento_' + data + '.html';
  var it = pastaMes.getFilesByName(nomeArq);
  var blob = Utilities.newBlob(html, 'text/html', nomeArq);
  if (it.hasNext()) {
    var arq = it.next(); arq.setContent(html); return arq.getUrl();
  }
  return pastaMes.createFile(blob).getUrl();
}

// ─────────────────────────────────────────
// BACKUP E RESTAURAÇÃO (Fase 1.5)
// ─────────────────────────────────────────

// Exporta todos os produtos e usuários como JSON e salva no Drive do cliente.
// O app armazena o resultado no IndexedDB para uso offline e resolução de conflitos.
function exportarBackup(p, ss, cliente) {
  _verificarPerfil(p, ['admin', 'gerente']);
  var agora = new Date().toISOString();

  // produtos (todos — incluindo inativos para preservar tombstones)
  var produtos = [];
  var prodLinhas = _aba(ss, 'Products').getDataRange().getValues();
  for (var i = 1; i < prodLinhas.length; i++) {
    var l = prodLinhas[i];
    if (!l[0]) continue;
    produtos.push({
      id: l[0], codigoBarras: l[1], nome: l[2], categoria: l[3], unidade: l[4],
      precoCusto: l[5], precoVenda: l[6], estoque: l[7], estoqueMinimo: l[8],
      ativo: l[9], updatedAt: l[10] || agora,
      dataValidade: l[11] ? l[11].toString().split('T')[0] : '',
      deleted: l[9] === false // tombstone: inativo = apagado logicamente
    });
  }

  // usuários (sem PIN — só para cache de leitura)
  var usuarios = [];
  var userLinhas = _aba(ss, 'Users').getDataRange().getValues();
  for (var j = 1; j < userLinhas.length; j++) {
    var ul = userLinhas[j];
    if (!ul[0]) continue;
    usuarios.push({ id: ul[0], nome: ul[1], perfil: ul[2], email: ul[3], ativo: ul[5], updatedAt: ul[6] || agora });
  }

  // salvar JSON no Drive (pasta da loja / backups / backup_YYYY-MM-DD.json)
  var urlDrive = '';
  try {
    var pastaNome = 'I.Merca — ' + cliente.nomeLoja;
    function acharOuCriarPasta(parent, nome) {
      var it = parent.getFoldersByName(nome);
      return it.hasNext() ? it.next() : parent.createFolder(nome);
    }
    var pastaRaiz    = acharOuCriarPasta(DriveApp.getRootFolder(), pastaNome);
    var pastaBackups = acharOuCriarPasta(pastaRaiz, 'backups');
    var nomeArq      = 'backup_' + agora.split('T')[0] + '.json';
    var blob         = Utilities.newBlob(JSON.stringify({ versao: 1, ts: agora, produtos: produtos, usuarios: usuarios }), 'application/json', nomeArq);
    // substituir arquivo do mesmo dia se existir
    var existe = pastaBackups.getFilesByName(nomeArq);
    if (existe.hasNext()) { var arq = existe.next(); arq.setContent(blob.getDataAsString()); urlDrive = arq.getUrl(); }
    else                  { urlDrive = pastaBackups.createFile(blob).getUrl(); }
  } catch (e) {
    urlDrive = 'Erro Drive: ' + e.message;
  }

  return { ok: true, ts: agora, produtos: produtos, usuarios: usuarios, urlDrive: urlDrive };
}

// Lê o backup mais recente salvo no Drive e retorna para o app popular o IndexedDB.
function restaurarBackup(p, ss, cliente) {
  _verificarPerfil(p, ['admin']);
  try {
    var pastaNome = 'I.Merca — ' + (cliente ? cliente.nomeLoja : '');
    var pastaRaiz    = DriveApp.getRootFolder().getFoldersByName(pastaNome);
    if (!pastaRaiz.hasNext()) return { ok: false, erro: 'Pasta de backup não encontrada no Drive.' };
    var pastaBackups = pastaRaiz.next().getFoldersByName('backups');
    if (!pastaBackups.hasNext()) return { ok: false, erro: 'Nenhum backup encontrado.' };
    var arquivos = pastaBackups.next().getFiles();
    var ultimo = null, ultimoNome = '';
    while (arquivos.hasNext()) {
      var arq = arquivos.next();
      var nome = arq.getName();
      if (nome.startsWith('backup_') && nome.endsWith('.json') && nome > ultimoNome) {
        ultimo = arq; ultimoNome = nome;
      }
    }
    if (!ultimo) return { ok: false, erro: 'Nenhum backup encontrado.' };
    var dados = JSON.parse(ultimo.getBlob().getDataAsString());
    return { ok: true, ts: dados.ts, produtos: dados.produtos || [], usuarios: dados.usuarios || [], arquivo: ultimoNome };
  } catch (e) {
    return { ok: false, erro: e.message };
  }
}

// ─────────────────────────────────────────
// UTILITÁRIOS
// ─────────────────────────────────────────

function _aba(ss, nome) {
  var aba = ss.getSheetByName(nome);
  if (!aba) throw new Error('Aba "' + nome + '" não encontrada. Execute a inicialização.');
  return aba;
}

// cria a aba se não existir — usada para abas adicionadas em Fase 2 (clientes antigos)
function _abaOuCriar(ss, nome, colunas) {
  var aba = ss.getSheetByName(nome);
  if (!aba) {
    aba = ss.insertSheet(nome);
    if (colunas && colunas.length)
      aba.getRange(1, 1, 1, colunas.length).setValues([colunas]).setFontWeight('bold').setBackground('#1a73e8').setFontColor('#fff');
  }
  return aba;
}

function _exigir(p, campos) {
  for (var i = 0; i < campos.length; i++) {
    if (p[campos[i]]===undefined || p[campos[i]]===null || p[campos[i]]==='') {
      throw new Error('Campo obrigatório ausente: ' + campos[i]);
    }
  }
}

function _verificarPerfil(p, perfisPermitidos) {
  if (!p.perfil) throw new Error('Perfil não informado.');
  if (perfisPermitidos.indexOf(p.perfil) < 0) throw new Error('Sem permissão. Perfil: ' + p.perfil);
}
