// I.Merca — Backend centralizado (SaaS)
// Versão 3.4 — 2026-12-25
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
    if (acao === 'ping')           return { ok: true, versao: '3.4', ts: new Date().toISOString() };
    if (acao === 'verificarCfgPin') return verificarCfgPin(p);

    // ── RIFA — bloco temporário, remover quando a rifa terminar (ver CLAUDE.md) ──
    if (acao === 'rifaGetConfig')        return rifaGetConfigPublica();
    if (acao === 'rifaGetGrade')         return rifaGetGrade();
    if (acao === 'rifaReservar')         return rifaReservar(p);
    if (acao === 'rifaCancelarReservaPropria') return rifaCancelarReservaPropria(p);
    if (acao === 'rifaEnviarComprovante') return rifaEnviarComprovante(p);
    if (acao === 'rifaVerificarPin')      return rifaVerificarPin(p);
    if (acao === 'rifaTrocarPin')         return rifaTrocarPin(p);

    // ── Rotas admin (token especial, sem cliente específico) ──
    if (p.adminToken) {
      if (p.adminToken !== ADMIN_TOKEN) return { ok: false, erro: 'Token admin inválido.' };
      switch (acao) {
        case 'rifaAdminListarReservas':     return rifaAdminListarReservas();
        case 'rifaAdminPreencherComprovante': return rifaAdminPreencherComprovante(p);
        case 'rifaAdminConfirmarPagamento': return rifaAdminConfirmarPagamento(p);
        case 'rifaAdminCancelarReserva':    return rifaAdminCancelarReserva(p);
        case 'rifaAdminListarVendidos':     return rifaAdminListarVendidos();
        case 'rifaAdminAdicionarBloco':     return rifaAdminAdicionarBloco(p);
        case 'rifaAdminRemoverBloco':       return rifaAdminRemoverBloco(p);
        case 'rifaAdminReverterConfirmacao': return rifaAdminReverterConfirmacao(p);
        case 'rifaAdminDefinirVencedor':    return rifaAdminDefinirVencedor(p);
        case 'rifaAdminDefinirMensagemVencedor': return rifaAdminDefinirMensagemVencedor(p);
        case 'rifaAdminDefinirMensagemAviso': return rifaAdminDefinirMensagemAviso(p);
        case 'rifaAdminDefinirVideoSorteio': return rifaAdminDefinirVideoSorteio(p);
        case 'rifaAdminSubirVideoSorteio':  return rifaAdminSubirVideoSorteio(p);
        case 'rifaAdminRegistrarSorteio':   return rifaAdminRegistrarSorteio(p);
        case 'rifaAdminAtualizarConfig':    return rifaAdminAtualizarConfig(p);
        case 'rifaAdminPublicarConteudo':   return rifaAdminPublicarConteudo(p);
        case 'rifaAdminDespublicar':        return rifaAdminDespublicar(p);
        case 'rifaAdminReiniciarCampanha':  return rifaAdminReiniciarCampanha(p);
        case 'rifaAdminApagarTudoDeVez':   return rifaAdminApagarTudoDeVez(p);
        case 'rifaAdminListarCampanhasArquivadas': return rifaAdminListarCampanhasArquivadas();
        case 'rifaAdminApagarCampanhaArquivada': return rifaAdminApagarCampanhaArquivada(p);
        case 'rifaAdminGetConfig':          return rifaGetConfig();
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
      return { ok: false, somenteLeitura: true, diasAtraso: diasAtraso, erro: 'Conta em modo leitura por atraso. Regularize para continuar registrando.' };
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
  // LockService: duas vendas simultâneas no mesmo produto fariam leitura+escrita
  // de estoque pisarem uma na outra (lê 10, outra também lê 10 antes da primeira
  // gravar 8, a segunda grava 8 de novo em vez de 6 — uma baixa de estoque some).
  var lock = LockService.getScriptLock();
  try { lock.waitLock(10000); } catch (e) { return { ok: false, erro: 'Sistema ocupado, tente novamente.' }; }
  try {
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
  } finally {
    lock.releaseLock();
  }
}

function cancelarVenda(p, ss) {
  _verificarPerfil(p, ['admin','gerente']);
  _exigir(p, ['vendaId']);
  var lock = LockService.getScriptLock();
  try { lock.waitLock(10000); } catch (e) { return { ok: false, erro: 'Sistema ocupado, tente novamente.' }; }
  try {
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
  } finally {
    lock.releaseLock();
  }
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
  var lock = LockService.getScriptLock();
  try { lock.waitLock(10000); } catch (e) { return { ok: false, erro: 'Sistema ocupado, tente novamente.' }; }
  try {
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
  } finally {
    lock.releaseLock();
  }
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
  var lock = LockService.getScriptLock();
  try { lock.waitLock(10000); } catch (e) { return { ok: false, erro: 'Sistema ocupado, tente novamente.' }; }
  try {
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
  } finally {
    lock.releaseLock();
  }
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
  var lock = LockService.getScriptLock();
  try { lock.waitLock(10000); } catch (e) { return { ok: false, erro: 'Sistema ocupado, tente novamente.' }; }
  try {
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
  } finally {
    lock.releaseLock();
  }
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
  // pagamentos é gravado como OBJETO {dinheiro,cartao,pix} em registrarVenda
  // (nunca como array) — mesmo formato que _calcularTotaisCaixa já lê.
  var totais = { vendas: 0, dinheiro: 0, cartao: 0, pix: 0 };
  vendas.forEach(function(v) {
    if (v.status === 'cancelada') return;
    var valorVenda = parseFloat(v.total) || 0;
    totais.vendas += valorVenda;
    var forma = v.formaPagamento;
    if (forma === 'dinheiro') { totais.dinheiro += valorVenda; return; }
    if (forma === 'cartao' || forma === 'cartao_credito' || forma === 'cartao_debito') { totais.cartao += valorVenda; return; }
    if (forma === 'pix') { totais.pix += valorVenda; return; }
    try {
      var pg = typeof v.pagamentos === 'string' ? JSON.parse(v.pagamentos) : (v.pagamentos || {});
      totais.dinheiro += parseFloat(pg.dinheiro) || 0;
      totais.cartao   += parseFloat(pg.cartao)   || 0;
      totais.pix      += parseFloat(pg.pix)      || 0;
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

// ═══════════════════════════════════════════════════════════════
// RIFA SOLIDÁRIA — BLOCO TEMPORÁRIO
// Adicionado em 2026-12-24 pra reaproveitar esta mesma implantação GAS e
// a mesma conta Drive do I.Merca, só pelo tempo da rifa. Usa uma planilha
// PRÓPRIA (RIFA_SHEET_ID), separada da master do I.Merca — não toca nos
// dados de nenhum cliente. Quando a rifa acabar, apagar:
//   1. Este bloco inteiro (da linha "RIFA SOLIDÁRIA" até o fim do arquivo)
//   2. Todas as chamadas "rifaX"/"rifaAdminX" e os respectivos "case" lá no
//      _rotear (a lista cresceu bastante desde que este bloco foi criado —
//      confira todas, não só as primeiras)
//   3. A propriedade de script RIFA_SHEET_ID
//   4. A planilha da rifa e a pasta "Rifa Solidária — Comprovantes" no Drive
// ═══════════════════════════════════════════════════════════════

var RIFA_SHEET_ID = _props['RIFA_SHEET_ID'] || '';
// PIN de acesso ao painel admin, separado do ADMIN_TOKEN.
// RIFA_ADMIN_PIN        → PIN inicial em texto puro, só pra configurar uma vez (bootstrap).
// RIFA_ADMIN_PIN_HASH   → depois que o usuário troca o PIN pela 1ª vez, só isso existe
//                         (hash SHA-256 — o PIN de verdade não fica salvo em lugar nenhum).
// Enquanto só o hash existir, o bootstrap em texto puro é ignorado mesmo que ainda esteja
// configurado por engano — o hash sempre tem prioridade.
var RIFA_ADMIN_PIN      = _props['RIFA_ADMIN_PIN'] || '';
var RIFA_ADMIN_PIN_HASH = _props['RIFA_ADMIN_PIN_HASH'] || '';
var RIFA_PASTA_COMPROVANTES = 'Rifa Solidária — Comprovantes';

function _rifaHashPin(pin) {
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(pin));
  return bytes.map(function (b) { return ('0' + (b & 0xFF).toString(16)).slice(-2); }).join('');
}

var RIFA_COL_NUMERO = 1, RIFA_COL_STATUS = 2, RIFA_COL_NOME = 3, RIFA_COL_TELEFONE = 4,
    RIFA_COL_COMPROVANTE_URL = 5, RIFA_COL_TS_RESERVA = 6, RIFA_COL_TS_COMPROVANTE = 7,
    RIFA_COL_TS_CONFIRMACAO = 8, RIFA_COL_EH_WHATSAPP = 9,
    // coluna 10, adicionada depois (migração aditiva) — código aleatório gerado
    // na reserva, guardado só no navegador de quem reservou; rifaCancelarReservaPropria
    // exige esse código bater, pra quem só SABE o número (público, visível pra
    // qualquer um na grade) não conseguir cancelar a reserva de outra pessoa.
    RIFA_COL_CODIGO_RESERVA = 10,
    // coluna 11, adicionada depois (migração aditiva) — flag TRUE/FALSE: a
    // pessoa autorizou (no envio do comprovante) que o próprio nome apareça
    // pra qualquer visitante que clicar no número dela. Sem essa coluna
    // (planilha antiga) ou com ela vazia/FALSE, rifaGetGrade não expõe nome
    // nenhum — mostra só "reservado"/"vendido" sem identificar ninguém.
    RIFA_COL_NOME_PUBLICO = 11;

function _rifaSs()        { return SpreadsheetApp.openById(RIFA_SHEET_ID); }

// Registro de campanhas já arquivadas (uma linha por "Reiniciar campanha" —
// nunca pela campanha atual, que ainda está em uso). É o que liga a aba
// "Numeros_arquivo_<data>" (dados de venda daquela campanha) à subpasta do
// Drive "Campanha N — <data>" (comprovantes e backups daquela campanha) —
// sem esse vínculo não dá pra apagar uma campanha arquivada específica sem
// arriscar apagar a pasta errada. Criada sob demanda, não existe em
// planilhas antigas até a primeira vez que alguém reiniciar uma campanha
// depois desta versão.
function _rifaAbaHistorico() {
  var ss = _rifaSs();
  var aba = ss.getSheetByName('Campanhas_Historico');
  if (!aba) {
    aba = ss.insertSheet('Campanhas_Historico');
    aba.appendRow(['numeroCampanha', 'nomePasta', 'nomeAbaArquivo', 'dataArquivamento']);
  }
  return aba;
}
function _rifaAbaNumeros(){ return _rifaSs().getSheetByName('Numeros'); }
function _rifaAbaConfig() { return _rifaSs().getSheetByName('Config'); }
function _rifaLinhaDoNumero(numero) { return numero + 1; } // linha 1 = cabeçalho

function rifaGetConfig() {
  var aba = _rifaAbaConfig();
  var dados = aba.getDataRange().getValues();
  var cfg = {};
  for (var i = 1; i < dados.length; i++) {
    var chave = dados[i][0];
    if (chave) cfg[chave] = dados[i][1];
  }
  cfg.ok = true;
  return cfg;
}

// Config que o VISITANTE recebe — usada pela ação pública "rifaGetConfig"
// (não pelo admin, que continua lendo rifaGetConfig() puro pra editar o
// rascunho). Pra cada campo de RIFA_CHAVES_CONTEUDO (título, produto, foto,
// Pix, história, sorteio, contato, valor por número, tempo de reserva),
// retorna a cópia "congelada" no último clique em Publicar — nunca o que
// está sendo editado agora no formulário. Campos fora dessa lista (vencedor,
// campanha atual, vídeo do sorteio, etc.) não têm rascunho — são mudados por
// ações próprias do admin (marcar vencedor, adicionar bloco) e sempre
// valeram na hora, antes desta função existir; continuam assim.
//
// `publicado` (bool) e `publicado_em` (ISO) dizem se a rifa está "no ar" e
// desde quando — o site público mostra uma tela de "fora do ar" em vez da
// grade inteira quando `publicado` é falso, e isso cobre inclusive antes do
// primeiro "Publicar" de uma campanha nova (os campos de conteúdo voltam
// vazios porque nunca foram publicados, então nem adiantaria mostrá-los).
function rifaGetConfigPublica() {
  var draft = rifaGetConfig();
  var cfg = {};
  for (var k in draft) {
    if (RIFA_CHAVES_CONTEUDO.indexOf(k) === -1 && k.indexOf('__publicado') === -1) {
      cfg[k] = draft[k];
    }
  }
  RIFA_CHAVES_CONTEUDO.forEach(function (chave) {
    cfg[chave] = draft[chave + '__publicado'] || '';
  });
  cfg.publicado = draft.publicado === true || draft.publicado === 'true';
  cfg.publicado_em = draft.publicado_em || '';
  cfg.ok = true;
  return cfg;
}

// Copia o rascunho atual (tudo que está salvo em cada chave de
// RIFA_CHAVES_CONTEUDO agora, nesse exato momento) pra dentro das chaves
// "__publicado" correspondentes — é o que faz uma edição virar visível pra
// quem acessa o link. Função compartilhada entre o clique manual em
// "Publicar" e o auto-republicar de rifaAdminAtualizarConfig (ver lá).
function _rifaRepublicarConteudo() {
  var draft = rifaGetConfig();
  RIFA_CHAVES_CONTEUDO.forEach(function (chave) {
    _rifaSetConfigValor(chave + '__publicado', draft[chave] !== undefined ? draft[chave] : '');
  });
  var agora = new Date().toISOString();
  _rifaSetConfigValor('publicado_em', agora);
  return agora;
}

// "Publicar": além de republicar o rascunho atual, liga `publicado = true` —
// é o botão que decide se o link fica no ar ou não. Só precisa ser clicado
// manualmente na primeira vez (ou depois de "Tirar do ar"); edições de
// conteúdo seguintes, com a rifa já publicada, se auto-republicam sozinhas
// (ver rifaAdminAtualizarConfig) sem precisar passar de novo por aqui.
function rifaAdminPublicarConteudo(p) {
  // publicar muda o que todo mundo vê no link — mesmo PIN que qualquer
  // outra ação que afeta todo mundo de uma vez (reiniciar campanha, apagar tudo)
  if (!_rifaPinConfere(p.pin)) {
    return { ok: false, erro: 'PIN incorreto. Digite seu PIN atual pra publicar.' };
  }
  var agora = _rifaRepublicarConteudo();
  _rifaSetConfigValor('publicado', true);
  _rifaAtualizarBackupJson();
  return { ok: true, publicadoEm: agora };
}

// Tira a rifa do ar sem apagar absolutamente nada — nem o rascunho, nem a
// última versão publicada. Quem acessa o link só vê a tela de "fora do ar"
// até alguém clicar em Publicar de novo (que também já volta a colocar no
// ar, com o que estiver no rascunho naquele momento).
function rifaAdminDespublicar(p) {
  // mesmo PIN exigido pra publicar — tirar do ar também afeta todo mundo
  // que tenta acessar o link, não é uma ação de risco baixo
  if (!_rifaPinConfere(p.pin)) {
    return { ok: false, erro: 'PIN incorreto. Digite seu PIN atual pra tirar do ar.' };
  }
  _rifaSetConfigValor('publicado', false);
  _rifaAtualizarBackupJson();
  return { ok: true };
}

// Grade pública — mostra o nome de quem reservou (pra identificar de quem é
// cada número), mas NUNCA telefone nem link do comprovante. Esses dois só
// saem pelas rotas admin (rifaAdminListarReservas/rifaAdminListarVendidos),
// que exigem adminToken.
function rifaGetGrade() {
  var aba = _rifaAbaNumeros();
  var dados = aba.getDataRange().getValues();
  // prazo de reserva (minutos) só pra calcular expiraEm abaixo — não expõe o
  // horário exato em que a pessoa reservou (isso continua privado, só no
  // localStorage de quem fez a reserva), só quando a trava deste número
  // específico vai acabar, pra qualquer visitante decidir se vale esperar
  var cfg = rifaGetConfig();
  var prazoMs = (Number(cfg.tempo_reserva_minutos) || 30) * 60 * 1000;
  var grade = [];
  for (var i = 1; i < dados.length; i++) {
    // nome só sai daqui se a própria pessoa autorizou (RIFA_COL_NOME_PUBLICO)
    // no envio do comprovante — sem autorização, qualquer um vê só o status
    var nomePublico = dados[i][RIFA_COL_NOME_PUBLICO - 1] === true;
    var item = {
      numero: dados[i][RIFA_COL_NUMERO - 1],
      status: dados[i][RIFA_COL_STATUS - 1],
      nome: nomePublico ? (dados[i][RIFA_COL_NOME - 1] || '') : ''
    };
    if (item.status === 'reservado') {
      var tsReserva = dados[i][RIFA_COL_TS_RESERVA - 1];
      if (tsReserva) item.expiraEm = new Date(tsReserva).getTime() + prazoMs;
    }
    grade.push(item);
  }
  return { ok: true, grade: grade };
}

// PIN de acesso ao painel admin — camada extra antes do token, pro caso do
// link do admin cair em outra mão. Com rate limit: 5 erros em 10 min bloqueia.
// Se já existe hash (RIFA_ADMIN_PIN_HASH), só ele vale. Senão, usa o PIN de
// bootstrap em texto puro (RIFA_ADMIN_PIN) e avisa o front que precisa trocar.
function rifaVerificarPin(p) {
  var cache = CacheService.getScriptCache();
  var chave = 'rifa_pin_falhas';
  var dados = cache.get(chave);
  var obj = dados ? JSON.parse(dados) : { falhas: 0 };

  if (obj.falhas >= 5) return { ok: false, erro: 'Muitas tentativas erradas. Aguarde 10 minutos e tente de novo.' };

  if (RIFA_ADMIN_PIN_HASH) {
    if (_rifaHashPin(p.pin) !== RIFA_ADMIN_PIN_HASH) {
      obj.falhas = (obj.falhas || 0) + 1;
      cache.put(chave, JSON.stringify(obj), 600);
      return { ok: false, erro: 'PIN incorreto.' };
    }
    cache.remove(chave);
    return { ok: true, precisaTrocarPin: false };
  }

  if (!RIFA_ADMIN_PIN) return { ok: false, erro: 'PIN não configurado no servidor.' };
  if (String(p.pin || '') !== String(RIFA_ADMIN_PIN)) {
    obj.falhas = (obj.falhas || 0) + 1;
    cache.put(chave, JSON.stringify(obj), 600);
    return { ok: false, erro: 'PIN incorreto.' };
  }
  cache.remove(chave);
  return { ok: true, precisaTrocarPin: true };
}

// Troca o PIN — exige o PIN atual certo (hash ou bootstrap, o que estiver
// valendo no momento) e grava só o HASH do novo nas Script Properties. A
// partir daqui o PIN de bootstrap em texto puro nunca mais é usado (mesmo
// que ninguém apague a property manualmente, o hash tem prioridade).
function rifaTrocarPin(p) {
  var pinAtual = String(p.pinAtual || '');
  var pinNovo = String(p.pinNovo || '');

  if (!/^[0-9]{4,8}$/.test(pinNovo)) {
    return { ok: false, erro: 'O novo PIN precisa ter entre 4 e 8 números.' };
  }

  if (!_rifaPinConfere(pinAtual)) return { ok: false, erro: 'PIN atual incorreto.' };

  PropertiesService.getScriptProperties().setProperty('RIFA_ADMIN_PIN_HASH', _rifaHashPin(pinNovo));
  return { ok: true };
}

// Confere um PIN contra o que estiver valendo agora (hash tem prioridade
// sobre o bootstrap em texto puro) — usado em rifaTrocarPin e em qualquer
// ação que exija reconfirmar o PIN (ex.: reiniciar a campanha inteira).
function _rifaPinConfere(pin) {
  if (RIFA_ADMIN_PIN_HASH) return _rifaHashPin(pin) === RIFA_ADMIN_PIN_HASH;
  return !!RIFA_ADMIN_PIN && String(pin) === String(RIFA_ADMIN_PIN);
}

function rifaReservar(p) {
  var numeros = p.numeros;
  var nome = (p.nome || '').toString().trim();
  var telefone = (p.telefone || '').toString().trim();
  var ehWhatsapp = !!p.ehWhatsapp;
  if (!numeros || !numeros.length) return { ok: false, erro: 'Nenhum número selecionado.' };
  // Validação de entrada que faltava (achado na varredura de 2026-12-25):
  // diferente de rifaAdminPreencherComprovante (que já faz map(Number)+filter),
  // esta função usava p.numeros direto, sem checar que cada item é um inteiro
  // positivo válido. Alguém chamando a API direto (sem passar pela tela)
  // podia mandar um número gigante/fracionário/string e a função tentava
  // escrever numa linha da planilha calculada a partir disso — gerando linha
  // fora do intervalo real de números da rifa (ou erro não tratado no Sheets).
  if (numeros.length > 200) return { ok: false, erro: 'Selecione no máximo 200 números por vez.' };
  for (var vi = 0; vi < numeros.length; vi++) {
    if (!Number.isInteger(numeros[vi]) || numeros[vi] < 1) {
      return { ok: false, erro: 'Número inválido na seleção.' };
    }
  }
  var cfgAtual = rifaGetConfig();
  if (cfgAtual.vencedor_numero) return { ok: false, erro: 'Essa rifa já foi encerrada — o sorteio já saiu.' };
  // reforça no backend o que a tela de "fora do ar" já impede na UI — sem
  // isso, alguém que chamasse a API direto (sem passar pela tela) ainda
  // conseguiria reservar um número de uma rifa despublicada
  if (cfgAtual.publicado !== true && cfgAtual.publicado !== 'true') {
    return { ok: false, erro: 'Essa rifa não está disponível no momento.' };
  }

  var lock = LockService.getScriptLock();
  try { lock.waitLock(10000); } catch (e) { return { ok: false, erro: 'Sistema ocupado, tente novamente em instantes.' }; }

  var resultado;
  try {
    var aba = _rifaAbaNumeros();
    var ocupados = [];
    for (var i = 0; i < numeros.length; i++) {
      var linha = _rifaLinhaDoNumero(numeros[i]);
      var status = aba.getRange(linha, RIFA_COL_STATUS).getValue();
      if (status !== 'disponivel') ocupados.push(numeros[i]);
    }
    if (ocupados.length) {
      return { ok: false, erro: 'Número(s) ' + ocupados.join(', ') + ' já reservado(s) por outra pessoa. Atualize a página.', ocupados: ocupados };
    }
    var agora = new Date();
    // um código só pra esse lote inteiro — todo número reservado junto
    // nessa chamada compartilha o mesmo código, igual o navegador trata o
    // lote como uma reserva só (abre o mesmo modal de Pix pra todos)
    var codigo = Utilities.getUuid();
    for (var j = 0; j < numeros.length; j++) {
      var l = _rifaLinhaDoNumero(numeros[j]);
      aba.getRange(l, RIFA_COL_STATUS).setValue('reservado');
      aba.getRange(l, RIFA_COL_NOME).setValue(nome);
      aba.getRange(l, RIFA_COL_TELEFONE).setValue(telefone);
      aba.getRange(l, RIFA_COL_TS_RESERVA).setValue(agora);
      aba.getRange(l, RIFA_COL_EH_WHATSAPP).setValue(ehWhatsapp);
      aba.getRange(l, RIFA_COL_CODIGO_RESERVA).setValue(codigo);
    }
    resultado = { ok: true, numeros: numeros, codigo: codigo };
  } finally {
    lock.releaseLock();
  }
  // backup só roda DEPOIS de soltar o lock — escrever no Drive dentro do
  // lock seguraria todo mundo tentando reservar ao mesmo tempo esperando
  // uma chamada de rede que não tem nada a ver com a reserva em si
  if (resultado.ok) _rifaAtualizarBackupJson();
  return resultado;
}

// Cancelamento PÚBLICO (sem token admin, sem PIN) — pra quem reservou um
// número e mudou de ideia ANTES de mandar o comprovante (ex.: quer outro
// número). Só funciona em status 'reservado': uma vez que o comprovante foi
// enviado ('aguardando_confirmacao') ou a venda confirmada ('vendido'), essa
// rota recusa e a pessoa precisa falar com o admin.
// Exige `p.codigo` batendo com RIFA_COL_CODIGO_RESERVA: esse código foi
// gerado em rifaReservar e devolvido só pra quem fez a reserva (o navegador
// guarda ele localmente) — sem essa trava, qualquer um que soubesse o
// número de outra pessoa (público, visível na grade) conseguiria cancelar a
// reserva dela só chamando essa ação sem autenticação nenhuma.
function rifaCancelarReservaPropria(p) {
  var numero = Number(p.numero);
  var codigo = (p.codigo || '').toString().trim();
  if (!numero) return { ok: false, erro: 'Número inválido.' };
  if (!codigo) return { ok: false, erro: 'Código de verificação ausente.' };

  var lock = LockService.getScriptLock();
  try { lock.waitLock(10000); } catch (e) { return { ok: false, erro: 'Sistema ocupado, tente novamente em instantes.' }; }

  var resultado;
  try {
    var aba = _rifaAbaNumeros();
    var linha = _rifaLinhaDoNumero(numero);
    var status = aba.getRange(linha, RIFA_COL_STATUS).getValue();
    if (status !== 'reservado') {
      resultado = { ok: false, erro: 'Esse número não pode mais ser cancelado por aqui — já tem comprovante enviado ou venda confirmada. Fale com quem organiza a rifa.' };
    } else if (aba.getRange(linha, RIFA_COL_CODIGO_RESERVA).getValue() !== codigo) {
      resultado = { ok: false, erro: 'Esse número não foi reservado por este navegador — só quem reservou pode cancelar. Fale com quem organiza a rifa se precisar de ajuda.' };
    } else {
      aba.getRange(linha, RIFA_COL_STATUS).setValue('disponivel');
      aba.getRange(linha, RIFA_COL_NOME).setValue('');
      aba.getRange(linha, RIFA_COL_TELEFONE).setValue('');
      aba.getRange(linha, RIFA_COL_TS_RESERVA).setValue('');
      aba.getRange(linha, RIFA_COL_EH_WHATSAPP).setValue('');
      aba.getRange(linha, RIFA_COL_CODIGO_RESERVA).setValue('');
      aba.getRange(linha, RIFA_COL_NOME_PUBLICO).setValue(false);
      resultado = { ok: true };
    }
  } finally {
    lock.releaseLock();
  }
  if (resultado.ok) _rifaAtualizarBackupJson();
  return resultado;
}

// Exige `p.codigos` (objeto { "numero": "codigo" }, um por número do lote,
// já que números reservados em lotes/momentos diferentes têm codigos
// diferentes — ver comentário de rifaReservar) batendo com
// RIFA_COL_CODIGO_RESERVA de cada número — mesma trava de
// rifaCancelarReservaPropria. Sem isso (achado na varredura de 2026-12-25),
// o número reservado é público (visível na grade pra qualquer visitante):
// qualquer pessoa poderia chamar esta ação pra um número de OUTRA pessoa só
// sabendo o número, sobrescrevendo nome/telefone/comprovante dela com dados
// falsos — sem precisar do código salvo no localStorage de quem reservou de
// verdade.
function rifaEnviarComprovante(p) {
  var numeros = p.numeros;
  var codigos = p.codigos || {};
  var nome = (p.nome || '').toString().trim();
  var telefone = (p.telefone || '').toString().trim();
  // a reserva agora pode acontecer sem nome/telefone/WhatsApp (preenchidos só
  // na hora de enviar o comprovante) — só sobrescreve ehWhatsapp quando o
  // campo realmente veio nesta chamada, pra não apagar o valor já salvo na
  // reserva com um "false" default toda vez que o comprovante for reenviado
  var temEhWhatsapp = typeof p.ehWhatsapp !== 'undefined';
  var ehWhatsapp = !!p.ehWhatsapp;
  var nomePublico = !!p.nomePublico;
  var base64 = p.arquivoBase64;
  var mimeType = p.mimeType || 'image/jpeg';
  var nomeArquivo = p.nomeArquivo || 'comprovante.jpg';
  if (!numeros || !numeros.length) return { ok: false, erro: 'Nenhum número informado.' };
  // nome e telefone são obrigatórios pra enviar o comprovante — sem eles o
  // admin não consegue identificar quem pagou (nome não aparece pra mais
  // ninguém a menos que a própria pessoa autorize, via nomePublico)
  if (!nome) return { ok: false, erro: 'Informe seu nome.' };
  if (!telefone) return { ok: false, erro: 'Informe seu telefone de contato.' };
  if (!base64) return { ok: false, erro: 'Comprovante não recebido.' };
  // o navegador já filtra, mas não confia só nisso — alguém pode chamar a
  // API direto. Imagem ou PDF (o app do banco às vezes só oferece salvar o
  // comprovante como PDF) — nunca vídeo/áudio por engano.
  if (mimeType.indexOf('image/') !== 0 && mimeType !== 'application/pdf') {
    return { ok: false, erro: 'Só é possível enviar imagem ou PDF como comprovante (recebido: ' + mimeType + ').' };
  }
  if (rifaGetConfig().vencedor_numero) return { ok: false, erro: 'Essa rifa já foi encerrada — o sorteio já saiu.' };

  var lock = LockService.getScriptLock();
  try { lock.waitLock(10000); } catch (e) { return { ok: false, erro: 'Sistema ocupado, tente novamente.' }; }

  var resultado;
  try {
    var aba = _rifaAbaNumeros();
    resultado = null;
    for (var i = 0; i < numeros.length; i++) {
      var linha = _rifaLinhaDoNumero(numeros[i]);
      var status = aba.getRange(linha, RIFA_COL_STATUS).getValue();
      if (status !== 'reservado' && status !== 'aguardando_confirmacao') {
        resultado = { ok: false, erro: 'Número ' + numeros[i] + ' não está mais reservado para você. Reserve novamente.' };
        break;
      }
      // confere o código de posse deste número específico — ver comentário
      // acima da função. Mensagem genérica (não diz "código errado") pra não
      // dar dica a quem está tentando adivinhar/forçar o código de outra pessoa.
      var codigoEsperado = aba.getRange(linha, RIFA_COL_CODIGO_RESERVA).getValue();
      var codigoRecebido = (codigos[numeros[i]] || '').toString().trim();
      if (!codigoRecebido || codigoEsperado !== codigoRecebido) {
        resultado = { ok: false, erro: 'Número ' + numeros[i] + ' não está mais reservado para você. Reserve novamente.' };
        break;
      }
    }

    if (!resultado) {
      var pasta = _rifaPastaComprovantes();
      var bytes = Utilities.base64Decode(base64);
      var blob = Utilities.newBlob(bytes, mimeType, 'num_' + numeros.join('-') + '_' + nomeArquivo);
      var arquivo = pasta.createFile(blob);
      var url = arquivo.getUrl();

      var agora = new Date();
      for (var j = 0; j < numeros.length; j++) {
        var l = _rifaLinhaDoNumero(numeros[j]);
        aba.getRange(l, RIFA_COL_STATUS).setValue('aguardando_confirmacao');
        aba.getRange(l, RIFA_COL_NOME).setValue(nome);
        aba.getRange(l, RIFA_COL_TELEFONE).setValue(telefone);
        aba.getRange(l, RIFA_COL_NOME_PUBLICO).setValue(nomePublico);
        if (temEhWhatsapp) aba.getRange(l, RIFA_COL_EH_WHATSAPP).setValue(ehWhatsapp);
        aba.getRange(l, RIFA_COL_COMPROVANTE_URL).setValue(url);
        aba.getRange(l, RIFA_COL_TS_COMPROVANTE).setValue(agora);
      }

      _rifaAvisarAdminPorEmail(numeros, nome, telefone, url);
      resultado = { ok: true };
    }
  } finally {
    lock.releaseLock();
  }
  if (resultado.ok) _rifaAtualizarBackupJson();
  return resultado;
}

// Admin preenche nome/telefone/comprovante por conta do comprador — pra
// quando a pessoa manda o comprovante direto pro admin (WhatsApp, etc.) em
// vez de completar sozinha no site, por dificuldade com o próprio aparelho.
// Pedido em 2026-12-25. Diferente de rifaEnviarComprovante: não exige o
// código de posse de nenhum número (o adminToken já autentica quem está
// chamando). Aceita vários números de uma vez (`p.numeros`, mesma compra —
// mesmo nome/telefone/comprovante pra todos; pedido em 2026-12-25 depois de
// o admin notar que confirmar número por número era repetitivo quando a
// mesma pessoa comprou mais de um). O arquivo do comprovante é enviado pro
// Drive UMA ÚNICA VEZ (mesma pessoa, mesmo pagamento) e a mesma URL é
// gravada em todos os números — evita duplicar o mesmo arquivo N vezes.
function rifaAdminPreencherComprovante(p) {
  // aceita tanto `numeros` (array, novo) quanto `numero` (singular, mantido
  // por compatibilidade caso algo ainda chame no formato antigo)
  var numerosBrutos = p.numeros || (p.numero ? [p.numero] : []);
  var numeros = numerosBrutos.map(Number).filter(function (n) { return n && !isNaN(n); });
  var nome = (p.nome || '').toString().trim();
  var telefone = (p.telefone || '').toString().trim();
  var ehWhatsapp = !!p.ehWhatsapp;
  var nomePublico = !!p.nomePublico;
  var base64 = p.arquivoBase64;
  var mimeType = p.mimeType || 'image/jpeg';
  var nomeArquivo = p.nomeArquivo || 'comprovante.jpg';
  if (!numeros.length) return { ok: false, erro: 'Nenhum número informado.' };
  if (!nome) return { ok: false, erro: 'Informe o nome do comprador.' };
  if (!telefone) return { ok: false, erro: 'Informe o telefone de contato.' };
  if (!base64) return { ok: false, erro: 'Comprovante não recebido.' };
  if (mimeType.indexOf('image/') !== 0 && mimeType !== 'application/pdf') {
    return { ok: false, erro: 'Só é possível enviar imagem ou PDF como comprovante (recebido: ' + mimeType + ').' };
  }
  if (rifaGetConfig().vencedor_numero) return { ok: false, erro: 'Essa rifa já foi encerrada — o sorteio já saiu.' };

  var lock = LockService.getScriptLock();
  try { lock.waitLock(10000); } catch (e) { return { ok: false, erro: 'Sistema ocupado, tente novamente.' }; }

  try {
    var aba = _rifaAbaNumeros();
    // confere TODOS antes de gravar qualquer um — evita subir o arquivo e
    // gravar metade do lote se um dos números já não estiver mais elegível
    for (var i = 0; i < numeros.length; i++) {
      var statusAtual = aba.getRange(_rifaLinhaDoNumero(numeros[i]), RIFA_COL_STATUS).getValue();
      if (statusAtual !== 'reservado' && statusAtual !== 'aguardando_confirmacao') {
        return { ok: false, erro: 'Número ' + numeros[i] + ' não está mais reservado — pode já ter expirado ou sido cancelado.' };
      }
    }

    var pasta = _rifaPastaComprovantes();
    var bytes = Utilities.base64Decode(base64);
    var blob = Utilities.newBlob(bytes, mimeType, 'num_' + numeros.join('-') + '_' + nomeArquivo);
    var arquivo = pasta.createFile(blob);
    var url = arquivo.getUrl();
    var agora = new Date();

    for (var j = 0; j < numeros.length; j++) {
      var linha = _rifaLinhaDoNumero(numeros[j]);
      aba.getRange(linha, RIFA_COL_STATUS).setValue('aguardando_confirmacao');
      aba.getRange(linha, RIFA_COL_NOME).setValue(nome);
      aba.getRange(linha, RIFA_COL_TELEFONE).setValue(telefone);
      aba.getRange(linha, RIFA_COL_NOME_PUBLICO).setValue(nomePublico);
      aba.getRange(linha, RIFA_COL_EH_WHATSAPP).setValue(ehWhatsapp);
      aba.getRange(linha, RIFA_COL_COMPROVANTE_URL).setValue(url);
      aba.getRange(linha, RIFA_COL_TS_COMPROVANTE).setValue(agora);
    }
    // sem _rifaAvisarAdminPorEmail aqui — é o próprio admin preenchendo,
    // avisar por e-mail "comprovante recebido" seria notificar a si mesmo
  } finally {
    lock.releaseLock();
  }
  _rifaAtualizarBackupJson();
  return { ok: true };
}

// Pasta raiz (sempre a mesma) > uma subpasta por campanha, nomeada em
// Config.campanha_pasta_atual. Assim os comprovantes de campanhas diferentes
// nunca se misturam — cada "Reiniciar para campanha nova" cria uma subpasta
// nova e a anterior fica intacta, servindo de histórico.
function _rifaPastaRaizComprovantes() {
  var pastas = DriveApp.getFoldersByName(RIFA_PASTA_COMPROVANTES);
  if (pastas.hasNext()) return pastas.next();
  return DriveApp.createFolder(RIFA_PASTA_COMPROVANTES);
}

function _rifaPastaComprovantes() {
  var raiz = _rifaPastaRaizComprovantes();
  var nomeCampanha = rifaGetConfig().campanha_pasta_atual || 'Campanha 1';
  var subpastas = raiz.getFoldersByName(nomeCampanha);
  if (subpastas.hasNext()) return subpastas.next();
  return raiz.createFolder(nomeCampanha);
}

// Gera o nome da subpasta da campanha nova e avança o contador — chamado só
// em rifaInicializar (campanha 1) e rifaAdminReiniciarCampanha (campanha N+1).
function _rifaProximaPastaCampanha() {
  var cfg = rifaGetConfig();
  var numero = (Number(cfg.campanha_numero) || 0) + 1;
  var data = Utilities.formatDate(new Date(), Session.getScriptTimeZone() || 'GMT', 'yyyy-MM-dd');
  var nome = 'Campanha ' + numero + ' — ' + data;
  _rifaSetConfigValor('campanha_numero', numero);
  _rifaSetConfigValor('campanha_pasta_atual', nome);
  return nome;
}

function _rifaAvisarAdminPorEmail(numeros, nome, telefone, urlComprovante) {
  var cfg = rifaGetConfig();
  var destino = cfg.admin_email;
  if (!destino) return;
  var assunto = 'Rifa: novo comprovante — número(s) ' + numeros.join(', ');
  var corpo = 'Nome: ' + (nome || '(não informado)') + '\n' +
              'Telefone: ' + (telefone || '(não informado)') + '\n' +
              'Número(s): ' + numeros.join(', ') + '\n' +
              'Comprovante: ' + urlComprovante + '\n\n' +
              'Confirme no painel admin da rifa.';
  try { MailApp.sendEmail(destino, assunto, corpo); } catch (_) {}
}

// Liberação automática de reservas incompletas (sem comprovante).
// Rodar uma vez `rifaCriarGatilhoLiberacao()` pelo editor pra agendar a cada 5 min.
function rifaLiberarExpiradas() {
  var cfg = rifaGetConfig();
  var minutos = Number(cfg.tempo_reserva_minutos) || 30;
  var limiteMs = minutos * 60 * 1000;
  var agora = new Date().getTime();

  var aba = _rifaAbaNumeros();
  var dados = aba.getDataRange().getValues();
  var liberouAlguma = false;
  for (var i = 1; i < dados.length; i++) {
    var status = dados[i][RIFA_COL_STATUS - 1];
    if (status !== 'reservado') continue; // só libera quem NÃO enviou comprovante
    var tsReserva = dados[i][RIFA_COL_TS_RESERVA - 1];
    if (!tsReserva) continue;
    var ts = new Date(tsReserva).getTime();
    if (agora - ts > limiteMs) {
      var linha = i + 1;
      aba.getRange(linha, RIFA_COL_STATUS).setValue('disponivel');
      aba.getRange(linha, RIFA_COL_NOME).setValue('');
      aba.getRange(linha, RIFA_COL_TELEFONE).setValue('');
      aba.getRange(linha, RIFA_COL_TS_RESERVA).setValue('');
      aba.getRange(linha, RIFA_COL_EH_WHATSAPP).setValue('');
      aba.getRange(linha, RIFA_COL_CODIGO_RESERVA).setValue('');
      aba.getRange(linha, RIFA_COL_NOME_PUBLICO).setValue(false);
      liberouAlguma = true;
    }
  }
  // só gera backup se alguma reserva realmente expirou — esse gatilho roda
  // a cada 5 minutos pra sempre, não faz sentido escrever no Drive em toda
  // execução "vazia" (que é a maioria delas)
  if (liberouAlguma) _rifaAtualizarBackupJson();
}

function rifaCriarGatilhoLiberacao() {
  var gatilhos = ScriptApp.getProjectTriggers();
  for (var i = 0; i < gatilhos.length; i++) {
    if (gatilhos[i].getHandlerFunction() === 'rifaLiberarExpiradas') ScriptApp.deleteTrigger(gatilhos[i]);
  }
  ScriptApp.newTrigger('rifaLiberarExpiradas').timeBased().everyMinutes(5).create();
}

// Gatilho "rifaLiberarExpiradas" acumula taxa de erro com o tempo (visto no
// painel de Acionadores do Apps Script, 2026-12-24) — comum em gatilho de
// alta frequência (a cada 5 min) que roda por muitos dias seguidos. Se a
// taxa de erro subir demais, o Apps Script desativa o gatilho sozinho e
// reservas expiradas param de ser liberadas, em silêncio, sem avisar
// ninguém. Em vez de depender de alguém notar e recriar manualmente, este
// gatilho roda de hora em hora e simplesmente chama `rifaCriarGatilhoLiberacao`
// de novo — apaga o gatilho antigo (com toda sua taxa de erro acumulada) e
// cria um novo do zero, zerando a taxa. Autocorretivo: nunca deixa o
// gatilho de liberação viver tempo suficiente pra acumular erro a ponto de
// ser desativado.
function rifaCriarGatilhoRenovacaoLiberacao() {
  var gatilhos = ScriptApp.getProjectTriggers();
  for (var i = 0; i < gatilhos.length; i++) {
    if (gatilhos[i].getHandlerFunction() === 'rifaRenovarGatilhoLiberacao') ScriptApp.deleteTrigger(gatilhos[i]);
  }
  ScriptApp.newTrigger('rifaRenovarGatilhoLiberacao').timeBased().everyHours(1).create();
}

// Handler chamado pelo gatilho de hora em hora criado acima — só recria o
// gatilho de liberação de expiradas, zerando a taxa de erro dele.
function rifaRenovarGatilhoLiberacao() {
  rifaCriarGatilhoLiberacao();
}

function rifaAdminListarReservas() {
  var aba = _rifaAbaNumeros();
  var dados = aba.getDataRange().getValues();
  var lista = [];
  for (var i = 1; i < dados.length; i++) {
    var status = dados[i][RIFA_COL_STATUS - 1];
    if (status === 'reservado' || status === 'aguardando_confirmacao') {
      lista.push({
        numero: dados[i][RIFA_COL_NUMERO - 1],
        status: status,
        nome: dados[i][RIFA_COL_NOME - 1],
        telefone: dados[i][RIFA_COL_TELEFONE - 1],
        ehWhatsapp: !!dados[i][RIFA_COL_EH_WHATSAPP - 1],
        comprovanteUrl: dados[i][RIFA_COL_COMPROVANTE_URL - 1],
        tsReserva: dados[i][RIFA_COL_TS_RESERVA - 1],
        tsComprovante: dados[i][RIFA_COL_TS_COMPROVANTE - 1]
      });
    }
  }
  return { ok: true, reservas: lista };
}

function rifaAdminConfirmarPagamento(p) {
  var numero = Number(p.numero);
  if (!numero) return { ok: false, erro: 'Número inválido.' };
  var aba = _rifaAbaNumeros();
  var linha = _rifaLinhaDoNumero(numero);
  var status = aba.getRange(linha, RIFA_COL_STATUS).getValue();
  if (status !== 'aguardando_confirmacao' && status !== 'reservado') {
    return { ok: false, erro: 'Número não está pendente de confirmação.' };
  }
  aba.getRange(linha, RIFA_COL_STATUS).setValue('vendido');
  aba.getRange(linha, RIFA_COL_TS_CONFIRMACAO).setValue(new Date());
  _rifaAtualizarBackupJson();
  return { ok: true };
}

// "Reverter" — desfaz uma confirmação feita por engano. Só funciona em quem
// está 'vendido'; volta pra 'aguardando_confirmacao' (o comprovante continua
// lá, não se perde nada) pra reavaliar com calma antes de confirmar de novo.
// Não solta o número pra outras pessoas — pra isso existe "Recusar"
// (rifaAdminCancelarReserva), que joga de volta pra 'disponivel'.
function rifaAdminReverterConfirmacao(p) {
  var numero = Number(p.numero);
  if (!numero) return { ok: false, erro: 'Número inválido.' };
  // desfaz uma venda já confirmada — mesmo exigindo PIN que cancelar/recusar,
  // já que o comprovante continua lá (não se perde nada) mas a venda deixa
  // de contar, o que também afeta estatística e elegibilidade pro sorteio
  if (!_rifaPinConfere(p.pin)) {
    return { ok: false, erro: 'PIN incorreto. Essa ação desfaz uma venda já confirmada — digite seu PIN atual pra confirmar.' };
  }
  var aba = _rifaAbaNumeros();
  var linha = _rifaLinhaDoNumero(numero);
  var status = aba.getRange(linha, RIFA_COL_STATUS).getValue();
  if (status !== 'vendido') return { ok: false, erro: 'Número não está confirmado como vendido.' };
  aba.getRange(linha, RIFA_COL_STATUS).setValue('aguardando_confirmacao');
  aba.getRange(linha, RIFA_COL_TS_CONFIRMACAO).setValue('');
  _rifaAtualizarBackupJson();
  return { ok: true };
}

function rifaAdminCancelarReserva(p) {
  var numero = Number(p.numero);
  if (!numero) return { ok: false, erro: 'Número inválido.' };
  // cancelar/recusar qualquer reserva (pendente ou já vendida) exige o PIN
  // do admin, igual "Reiniciar campanha" — mesmo uma reserva pendente ainda
  // sem custo pro comprador pode já ter nome/telefone/comprovante reais de
  // alguém, então o cancelamento não pode acontecer com só um clique errado.
  // Checado antes de tocar na planilha — igual rifaAdminReverterConfirmacao —
  // pra não gastar uma leitura/escrita de Sheets num PIN errado.
  if (!_rifaPinConfere(p.pin)) {
    return { ok: false, erro: 'PIN incorreto. Digite seu PIN atual pra confirmar o cancelamento.' };
  }
  var aba = _rifaAbaNumeros();
  var linha = _rifaLinhaDoNumero(numero);
  aba.getRange(linha, RIFA_COL_STATUS).setValue('disponivel');
  aba.getRange(linha, RIFA_COL_NOME).setValue('');
  aba.getRange(linha, RIFA_COL_TELEFONE).setValue('');
  aba.getRange(linha, RIFA_COL_COMPROVANTE_URL).setValue('');
  aba.getRange(linha, RIFA_COL_TS_RESERVA).setValue('');
  aba.getRange(linha, RIFA_COL_TS_COMPROVANTE).setValue('');
  aba.getRange(linha, RIFA_COL_TS_CONFIRMACAO).setValue('');
  aba.getRange(linha, RIFA_COL_EH_WHATSAPP).setValue('');
  aba.getRange(linha, RIFA_COL_CODIGO_RESERVA).setValue('');
  aba.getRange(linha, RIFA_COL_NOME_PUBLICO).setValue(false);
  _rifaAtualizarBackupJson();
  return { ok: true };
}

// Adiciona um novo bloco de números no fim da sequência (ex.: já tem 100,
// pede 50 → cria 101..150) e atualiza total_numeros na Config. Usa o mesmo
// LockService da reserva pra duas chamadas simultâneas não criarem números
// duplicados.
function rifaAdminAdicionarBloco(p) {
  // pede PIN igual outras ações que mudam a rifa de forma irreversível — uma
  // digitação por acidente aqui pode adicionar centenas de números à toa,
  // e desfazer isso manualmente depois dá mais trabalho que digitar o PIN
  if (!_rifaPinConfere(p.pin)) {
    return { ok: false, erro: 'PIN incorreto. Digite seu PIN atual pra adicionar o bloco.' };
  }
  var quantidade = Math.floor(Number(p.quantidade));
  if (!quantidade || quantidade < 1 || quantidade > 1000) {
    return { ok: false, erro: 'Quantidade inválida (use um número entre 1 e 1000).' };
  }

  var lock = LockService.getScriptLock();
  try { lock.waitLock(10000); } catch (e) { return { ok: false, erro: 'Sistema ocupado, tente novamente.' }; }

  try {
    var aba = _rifaAbaNumeros();
    var ultimaLinha = aba.getLastRow();
    var ultimoNumero = ultimaLinha >= 2 ? Number(aba.getRange(ultimaLinha, RIFA_COL_NUMERO).getValue()) : 0;

    var linhas = [];
    for (var i = 1; i <= quantidade; i++) linhas.push([ultimoNumero + i, 'disponivel', '', '', '', '', '', '', '']);
    aba.getRange(ultimaLinha + 1, 1, linhas.length, 9).setValues(linhas);

    var novoTotal = ultimoNumero + quantidade;
    _rifaSetConfigValor('total_numeros', novoTotal);

    var resultado = { ok: true, numeroInicial: ultimoNumero + 1, numeroFinal: novoTotal, novoTotal: novoTotal };
  } finally {
    lock.releaseLock();
  }
  _rifaAtualizarBackupJson();
  return resultado;
}

// Reverso do "Adicionar bloco" — tira sempre os números do TOPO (maior
// numeração), nunca do meio nem do início, pra não bagunçar a sequência.
// Só remove se TODOS os números do bloco estiverem 'disponivel' — se algum
// já tem reserva, comprovante ou venda, recusa a remoção inteira (não remove
// parte do bloco) pra nunca apagar silenciosamente um dado real de comprador.
function rifaAdminRemoverBloco(p) {
  if (!_rifaPinConfere(p.pin)) {
    return { ok: false, erro: 'PIN incorreto. Digite seu PIN atual pra remover o bloco.' };
  }
  var quantidade = Math.floor(Number(p.quantidade));
  if (!quantidade || quantidade < 1 || quantidade > 1000) {
    return { ok: false, erro: 'Quantidade inválida (use um número entre 1 e 1000).' };
  }

  var lock = LockService.getScriptLock();
  try { lock.waitLock(10000); } catch (e) { return { ok: false, erro: 'Sistema ocupado, tente novamente.' }; }

  try {
    var aba = _rifaAbaNumeros();
    var ultimaLinha = aba.getLastRow();
    var totalAtual = ultimaLinha >= 2 ? ultimaLinha - 1 : 0;

    if (quantidade >= totalAtual) {
      return { ok: false, erro: 'Não dá pra remover ' + quantidade + ' — a rifa tem só ' + totalAtual + ' número(s), e precisa sobrar pelo menos 1.' };
    }

    var primeiraLinhaDoBloco = ultimaLinha - quantidade + 1;
    var dadosBloco = aba.getRange(primeiraLinhaDoBloco, 1, quantidade, RIFA_COL_STATUS).getValues();
    var naoDisponiveis = [];
    for (var i = 0; i < dadosBloco.length; i++) {
      if (dadosBloco[i][RIFA_COL_STATUS - 1] !== 'disponivel') naoDisponiveis.push(dadosBloco[i][RIFA_COL_NUMERO - 1]);
    }
    if (naoDisponiveis.length) {
      return { ok: false, erro: 'Não dá pra remover — o(s) número(s) ' + naoDisponiveis.join(', ') + ' já têm reserva, comprovante ou venda. Cancele essas reservas antes, ou remova uma quantidade menor.' };
    }

    aba.deleteRows(primeiraLinhaDoBloco, quantidade);
    var novoTotal = totalAtual - quantidade;
    _rifaSetConfigValor('total_numeros', novoTotal);

    var resultadoRemover = { ok: true, novoTotal: novoTotal, quantidadeRemovida: quantidade };
  } finally {
    lock.releaseLock();
  }
  _rifaAtualizarBackupJson();
  return resultadoRemover;
}

function _rifaSetConfigValor(chave, valor) {
  var aba = _rifaAbaConfig();
  var dados = aba.getDataRange().getValues();
  for (var i = 1; i < dados.length; i++) {
    if (dados[i][0] === chave) { aba.getRange(i + 1, 2).setValue(valor); return; }
  }
  aba.appendRow([chave, valor]);
}

// Marca o número sorteado — fica destacado na página pública (via Config).
// Só aceita número que já está 'vendido' (pago e confirmado), pra não
// anunciar vencedor de um número que nem foi pago de verdade. Passe
// numero vazio/0 pra desfazer (caso marque errado).
function rifaAdminDefinirVencedor(p) {
  var numero = Number(p.numero) || 0;

  if (!numero) {
    _rifaSetConfigValor('vencedor_numero', '');
    _rifaSetConfigValor('vencedor_nome', '');
    _rifaSetConfigValor('vencedor_video_url', '');
    _rifaSetConfigValor('vencedor_video_descricao', '');
    _rifaSetConfigValor('vencedor_mensagem_extra', '');
    _rifaAtualizarBackupJson();
    return { ok: true };
  }

  var aba = _rifaAbaNumeros();
  var linha = _rifaLinhaDoNumero(numero);
  var status = aba.getRange(linha, RIFA_COL_STATUS).getValue();
  if (status !== 'vendido') {
    return { ok: false, erro: 'Esse número não está confirmado como vendido/pago. Confirme o pagamento antes de marcar como vencedor.' };
  }

  // nome puxado automaticamente de quem reservou esse número — só usa o que
  // vier em p.nomeExibicao se o admin explicitamente quiser sobrescrever
  var nomeDoRegistro = aba.getRange(linha, RIFA_COL_NOME).getValue();
  var nomeExibicao = (p.nomeExibicao || '').toString().trim() || nomeDoRegistro;

  _rifaSetConfigValor('vencedor_numero', numero);
  _rifaSetConfigValor('vencedor_nome', nomeExibicao);
  _rifaAtualizarBackupJson();
  return { ok: true, nome: nomeExibicao };
}

// Mensagem pessoal do admin pra acompanhar o resultado do sorteio (além do
// agradecimento genérico fixo que já existe no popup) — ex.: um recado
// específico daquela campanha, contando como foi, agradecendo de um jeito
// mais pessoal. Aparece tanto no popup automático de vencedor quanto no
// botão "Ver prêmio" (ver rifaGetConfig — é só mais uma chave de Config,
// lida e exibida pelo front). Vazio = não aparece nada extra.
function rifaAdminDefinirMensagemVencedor(p) {
  var mensagem = (p.mensagem || '').toString().trim();
  _rifaSetConfigValor('vencedor_mensagem_extra', mensagem);
  _rifaAtualizarBackupJson();
  return { ok: true };
}

// Mensagem avulsa pro topo da página pública (ex.: "Bom dia, arrecadamos
// R$X até agora!") — fora de RIFA_CHAVES_CONTEUDO de propósito: não passa
// pelo ciclo de rascunho/Publicar da rifa, tem efeito imediato assim que o
// admin clica em "Publicar mensagem", igual vencedor_mensagem_extra. p.mensagem
// vazio equivale a "remover a publicação" (o popup some da página pública).
function rifaAdminDefinirMensagemAviso(p) {
  var mensagem = (p.mensagem || '').toString().trim();
  _rifaSetConfigValor('mensagem_aviso', mensagem);
  _rifaAtualizarBackupJson();
  return { ok: true };
}

// Guarda o link do vídeo do sorteio (gravado fora do sistema, subido
// manualmente pro Drive) + uma descrição em texto do que aconteceu na
// rodada (ex.: "número 58 saiu primeiro mas ninguém comprou, rodamos de
// novo e saiu o 37"). Separado de rifaAdminDefinirVencedor porque o
// vídeo/descrição normalmente chegam depois — primeiro marca o vencedor,
// depois sobe o vídeo e escreve o relato. Só aceita link de Drive com ID
// reconhecível; p.url vazio apaga o link (esconde o botão "Assistir ao
// sorteio" de novo) — a descrição pode ficar mesmo sem vídeo, mas só é
// exibida na página pública junto do vídeo (ver renderizarVencedor no app.js).
function rifaAdminDefinirVideoSorteio(p) {
  var url = (p.url || '').toString().trim();
  var descricao = (p.descricao || '').toString().trim();
  if (!url) {
    _rifaSetConfigValor('vencedor_video_url', '');
    _rifaSetConfigValor('vencedor_video_descricao', descricao);
    _rifaAtualizarBackupJson();
    return { ok: true };
  }
  if (!_rifaExtrairIdDrive(url)) {
    return { ok: false, erro: 'Não consegui reconhecer esse link como um link de compartilhamento do Google Drive. Confira se copiou certo (deve conter "/file/d/" ou "id=").' };
  }
  _rifaSetConfigValor('vencedor_video_url', url);
  _rifaSetConfigValor('vencedor_video_descricao', descricao);
  _rifaAtualizarBackupJson();
  return { ok: true };
}

// Sobe o vídeo do sorteio GRAVADO DENTRO DO PRÓPRIO ADMIN (gravação de tela
// do navegador, via MediaRecorder no front) direto pra subpasta da campanha
// atual no Drive — sem precisar do passo manual de "gravar fora, subir no
// Drive, copiar link". Recebe o vídeo em base64 (o front manda o blob
// convertido), valida que é mesmo um arquivo de vídeo e que não é grande
// demais pro limite de requisição do Apps Script, salva com o link de
// compartilhamento já aberto ("qualquer um com o link pode ver") e devolve
// a URL pronta pra ser passada a rifaAdminDefinirVideoSorteio.
var RIFA_LIMITE_VIDEO_BYTES = 25 * 1024 * 1024; // ~25MB — folga do limite de payload do Apps Script
function rifaAdminSubirVideoSorteio(p) {
  var base64 = (p.base64 || '').toString();
  var mimeType = (p.mimeType || '').toString();
  var nomeArquivo = (p.nomeArquivo || 'sorteio.webm').toString();

  if (!base64) return { ok: false, erro: 'Nenhum vídeo recebido.' };
  if (mimeType.indexOf('video/') !== 0) {
    return { ok: false, erro: 'Só é possível enviar vídeo (recebido: ' + mimeType + ').' };
  }
  // tamanho aproximado do binário a partir do comprimento do base64 (cada 4
  // chars codificam 3 bytes) — checagem antes de decodificar, pra não gastar
  // memória decodificando algo que já sabemos que vai estourar o limite
  var tamanhoAprox = Math.floor(base64.length * 3 / 4);
  if (tamanhoAprox > RIFA_LIMITE_VIDEO_BYTES) {
    return { ok: false, erro: 'Vídeo muito grande (~' + Math.round(tamanhoAprox / 1024 / 1024) + ' MB). Grave um trecho mais curto (até uns 20-30 segundos) e tente de novo.' };
  }

  var lock = LockService.getScriptLock();
  try { lock.waitLock(30000); } catch (e) { return { ok: false, erro: 'Sistema ocupado, tente novamente.' }; }
  try {
    var bytes = Utilities.base64Decode(base64);
    var blob = Utilities.newBlob(bytes, mimeType, nomeArquivo);
    var pasta = _rifaPastaComprovantes();
    var arquivo = pasta.createFile(blob);
    arquivo.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
    return { ok: true, url: arquivo.getUrl() };
  } catch (e) {
    return { ok: false, erro: 'Erro ao salvar o vídeo no Drive: ' + e.message };
  } finally {
    lock.releaseLock();
  }
}

// Registro independente (append-only) de cada sorteio rodado, mesmo os que
// não viraram o resultado final (ex.: saiu um número sem comprador e
// precisou rodar de novo). Serve de trilha de auditoria separada do vídeo —
// tem carimbo de data/hora do próprio servidor, que ninguém no navegador
// consegue editar depois. Nunca é lido pelo front; é só histórico.
function _rifaAbaSorteios() {
  var ss = _rifaSs();
  var aba = ss.getSheetByName('Sorteios');
  if (!aba) {
    aba = ss.insertSheet('Sorteios');
    aba.appendRow(['timestamp', 'numero', 'nome', 'metodo', 'observacao']);
  }
  return aba;
}

function rifaAdminRegistrarSorteio(p) {
  var numero = Number(p.numero) || 0;
  if (!numero) return { ok: false, erro: 'Número inválido.' };
  _rifaAbaSorteios().appendRow([
    new Date(),
    numero,
    (p.nome || '').toString(),
    (p.metodo || '').toString(),
    (p.observacao || '').toString()
  ]);
  _rifaAtualizarBackupJson();
  return { ok: true };
}

// Extrai o ID de arquivo de um link de compartilhamento do Drive, nos dois
// formatos comuns: .../file/d/ID/view... e .../open?id=ID ou .../uc?id=ID.
// Retorna '' se não reconhecer — usado tanto pra validar no backend quanto
// (replicado) pra montar o embed no front.
function _rifaExtrairIdDrive(url) {
  var m = String(url).match(/\/file\/d\/([a-zA-Z0-9_-]+)/) || String(url).match(/[?&]id=([a-zA-Z0-9_-]+)/);
  return m ? m[1] : '';
}

// ───────────────────────────
// BACKUP JSON — cópia redundante de tudo, atualizada a cada ação
// ───────────────────────────
// A planilha já É o banco de dados — isso não substitui ela. É uma segunda
// cópia, em outro formato (JSON) e em outro lugar (pasta própria no Drive,
// separada da de comprovantes/vídeos), pra se algo corromper a planilha, o
// GAS parar de responder, ou a página do GitHub Pages sair do ar, sobrar um
// retrato recente e legível de tudo (Config + todos os números + histórico
// de sorteios) pra reconstruir o sistema na mão se precisar.
var RIFA_PASTA_BACKUPS_JSON = 'Rifa Solidária — Backups JSON (dados)';

// Mesma lógica de "pasta raiz fixa > subpasta por campanha" usada pros
// comprovantes (_rifaPastaComprovantes), só que isolada numa raiz própria —
// assim limpar/esvaziar uma não mexe na outra. Generalizada aqui porque os
// comprovantes já foram revisados e aprovados antes; não duplica a lógica
// lá, só reaproveita o padrão.
function _rifaSubpastaDaCampanha(nomeRaiz) {
  var pastasRaiz = DriveApp.getFoldersByName(nomeRaiz);
  var raiz = pastasRaiz.hasNext() ? pastasRaiz.next() : DriveApp.createFolder(nomeRaiz);
  var nomeCampanha = rifaGetConfig().campanha_pasta_atual || 'Campanha 1';
  var subpastas = raiz.getFoldersByName(nomeCampanha);
  return subpastas.hasNext() ? subpastas.next() : raiz.createFolder(nomeCampanha);
}

// Monta o retrato completo do estado atual: toda a Config (chave/valor vira
// objeto), toda a aba Numeros (cada linha vira objeto usando o cabeçalho
// como chave) e todo o histórico da aba Sorteios, se ela já existir.
function _rifaMontarBackupJson() {
  var ss = _rifaSs();

  var abaConfigSheet = ss.getSheetByName('Config');
  var config = {};
  if (abaConfigSheet) {
    var dadosConfig = abaConfigSheet.getDataRange().getValues();
    for (var i = 1; i < dadosConfig.length; i++) {
      if (dadosConfig[i][0]) config[dadosConfig[i][0]] = dadosConfig[i][1];
    }
  }

  var dadosNumeros = _rifaAbaNumeros().getDataRange().getValues();
  var cabecalhoNumeros = dadosNumeros[0];
  var numeros = [];
  for (var j = 1; j < dadosNumeros.length; j++) {
    var linhaObj = {};
    for (var k = 0; k < cabecalhoNumeros.length; k++) linhaObj[cabecalhoNumeros[k]] = dadosNumeros[j][k];
    numeros.push(linhaObj);
  }

  var abaSorteiosSheet = ss.getSheetByName('Sorteios');
  var sorteios = [];
  if (abaSorteiosSheet) {
    var dadosSorteios = abaSorteiosSheet.getDataRange().getValues();
    var cabecalhoSorteios = dadosSorteios[0];
    for (var m = 1; m < dadosSorteios.length; m++) {
      var objS = {};
      for (var n = 0; n < cabecalhoSorteios.length; n++) objS[cabecalhoSorteios[n]] = dadosSorteios[m][n];
      sorteios.push(objS);
    }
  }

  return JSON.stringify({
    geradoEm: new Date().toISOString(),
    campanhaNumero: config.campanha_numero || 0,
    config: config,
    numeros: numeros,
    sorteios: sorteios
  }, null, 2);
}

// Sobrescreve (não acumula) o arquivo de backup da campanha atual — manda o
// anterior pra lixeira e cria um novo com o mesmo nome. Acumular um arquivo
// novo por ação viraria lixo digital rápido demais (centenas de ações por
// campanha); o que importa é sempre ter O ÚLTIMO estado, não o histórico
// de cada JSON intermediário (esse histórico já existe, timestampado, na
// própria planilha — aba Sorteios e as colunas de tsReserva/tsConfirmacao).
function _rifaAtualizarBackupJson() {
  try {
    var pasta = _rifaSubpastaDaCampanha(RIFA_PASTA_BACKUPS_JSON);
    var conteudo = _rifaMontarBackupJson();
    var nomeArquivo = 'backup.json';
    var existentes = pasta.getFilesByName(nomeArquivo);
    while (existentes.hasNext()) existentes.next().setTrashed(true);
    pasta.createFile(Utilities.newBlob(conteudo, 'application/json', nomeArquivo));
  } catch (e) {
    // o backup é uma rede de segurança, nunca pode ser o motivo de uma ação
    // do usuário/admin falhar — qualquer erro aqui (cota do Drive, timeout)
    // fica só registrado no log de execução do Apps Script, em silêncio
    console.error('Falha ao atualizar backup JSON: ' + e.message);
  }
}

function rifaAdminListarVendidos() {
  var aba = _rifaAbaNumeros();
  var dados = aba.getDataRange().getValues();
  var lista = [];
  for (var i = 1; i < dados.length; i++) {
    if (dados[i][RIFA_COL_STATUS - 1] === 'vendido') {
      lista.push({
        numero: dados[i][RIFA_COL_NUMERO - 1],
        nome: dados[i][RIFA_COL_NOME - 1],
        telefone: dados[i][RIFA_COL_TELEFONE - 1],
        ehWhatsapp: !!dados[i][RIFA_COL_EH_WHATSAPP - 1],
        comprovanteUrl: dados[i][RIFA_COL_COMPROVANTE_URL - 1],
        tsConfirmacao: dados[i][RIFA_COL_TS_CONFIRMACAO - 1]
      });
    }
  }
  return { ok: true, vendidos: lista };
}

// Chaves de conteúdo da campanha — tudo que muda de uma campanha pra outra
// (produto, foto, Pix, história, textos). NÃO inclui: total_numeros
// (gerenciado por rifaAdminAdicionarBloco/rifaAdminReiniciarCampanha),
// vencedor_numero/vencedor_nome (gerenciados por rifaAdminDefinirVencedor).
var RIFA_CHAVES_CONTEUDO = [
  'titulo_rifa', 'subtitulo_rifa', 'pix_chave', 'pix_nome', 'valor_numero',
  'tempo_reserva_minutos', 'produto_titulo', 'produto_descricao', 'produto_foto_url',
  'sorteio_data_hora', 'sorteio_percentual_gatilho', 'sorteio_metodo',
  'admin_email', 'contato_nome', 'contato_whatsapp', 'sogro_nome', 'sogro_foto_url', 'sogro_historia'
];

// Atualiza em lote qualquer subconjunto das chaves de conteúdo da campanha —
// o admin edita tudo pelo painel, sem precisar abrir a planilha. Só grava as
// chaves que vierem presentes em p (permite salvar um campo de cada vez ou
// o formulário inteiro de uma vez).
//
// Se a rifa já está publicada, cada salvamento se auto-republica (copia o
// rascunho pras chaves __publicado na hora) — sem isso, toda edição de
// conteúdo exigia tirar do ar e publicar de novo só pra refletir uma troca
// de preço, por exemplo, o que não fazia sentido pra quem já estava no ar.
// "Publicar"/"Tirar do ar" continuam só controlando se o link está visível
// ou não (ver rifaAdminPublicarConteudo/rifaAdminDespublicar); quando a rifa
// está fora do ar de propósito, salvar continua só no rascunho, sem publicar
// sozinho por trás — reabrir o link ainda exige o clique manual em Publicar.
function rifaAdminAtualizarConfig(p) {
  var gravadas = [];
  RIFA_CHAVES_CONTEUDO.forEach(function (chave) {
    if (p[chave] !== undefined) {
      _rifaSetConfigValor(chave, p[chave]);
      gravadas.push(chave);
    }
  });
  if (!gravadas.length) return { ok: false, erro: 'Nenhum campo enviado pra salvar.' };

  var cfgAtual = rifaGetConfig();
  var jaPublicado = cfgAtual.publicado === true || cfgAtual.publicado === 'true';
  var publicadoEm = jaPublicado ? _rifaRepublicarConteudo() : null;

  _rifaAtualizarBackupJson();
  return { ok: true, gravadas: gravadas, republicado: jaPublicado, publicadoEm: publicadoEm };
}

// Reaproveita o mesmo backend/planilha pra uma campanha nova do zero:
// arquiva os números da campanha atual (não apaga — copia pra uma aba
// "Numeros_arquivo_<data>"), recria a grade de números zerada, limpa todo o
// conteúdo específico da campanha (produto, Pix, história, vencedor) e, por
// segurança, derruba o PIN de volta pro bootstrap (RIFA_ADMIN_PIN) — quem
// for usar o painel na campanha nova precisa passar pela troca de PIN de
// novo, igual no primeiro uso. Exige reconfirmar o PIN atual (pinConfirmacao)
// mesmo já estando logado com o token admin — é a ação mais destrutiva do
// sistema, apaga o histórico de vendas em uso.
function rifaAdminReiniciarCampanha(p) {
  if (!_rifaPinConfere(p.pinConfirmacao)) {
    return { ok: false, erro: 'PIN incorreto. Reinício cancelado — nada foi apagado.' };
  }

  var quantidadeInicial = Math.floor(Number(p.quantidadeInicial)) || 100;
  if (quantidadeInicial < 1 || quantidadeInicial > 1000) {
    return { ok: false, erro: 'Quantidade inicial inválida (use um número entre 1 e 1000).' };
  }

  // trava igual as outras escritas — sem isso, dois cliques rápidos (ou duas
  // abas) rodando esta função ao mesmo tempo podiam duplicar o número da
  // campanha (campanha_numero lido-e-escrito por duas execuções em paralelo)
  // ou criar duas subpastas de comprovante pra mesma campanha
  var lock = LockService.getScriptLock();
  try { lock.waitLock(10000); } catch (e) { return { ok: false, erro: 'Sistema ocupado, tente novamente em instantes.' }; }

  try {
    var ss = _rifaSs();
    var abaAtual = _rifaAbaNumeros();
    var cfgAntes = rifaGetConfig(); // captura a campanha que está prestes a ser arquivada

    // arquiva a campanha anterior em vez de apagar de vez — fica recuperável
    var agora = new Date();
    var sufixo = Utilities.formatDate(agora, Session.getScriptTimeZone() || 'GMT', 'yyyyMMdd_HHmmss');
    var nomeAbaArquivo = 'Numeros_arquivo_' + sufixo;
    abaAtual.copyTo(ss).setName(nomeAbaArquivo);

    // registra o vínculo aba-arquivada ↔ pasta-do-Drive dessa campanha —
    // é o que permite apagar essa campanha específica depois, sem mexer nas
    // outras. Se a campanha anterior nunca chegou a ter pasta (primeiríssimo
    // uso do sistema, campanha_pasta_atual ainda vazia), não há nada de
    // Drive pra vincular — pula o registro, não existe o que apagar depois.
    if (cfgAntes.campanha_pasta_atual) {
      _rifaAbaHistorico().appendRow([
        Number(cfgAntes.campanha_numero) || 0,
        cfgAntes.campanha_pasta_atual,
        nomeAbaArquivo,
        agora
      ]);
    }

    // recria a grade zerada
    abaAtual.clear();
    abaAtual.appendRow(['numero', 'status', 'nome', 'telefone', 'comprovanteUrl', 'tsReserva', 'tsComprovante', 'tsConfirmacao', 'ehWhatsapp', 'codigoReserva', 'nomePublico']);
    var linhas = [];
    for (var n = 1; n <= quantidadeInicial; n++) linhas.push([n, 'disponivel', '', '', '', '', '', '', '']);
    abaAtual.getRange(2, 1, linhas.length, 9).setValues(linhas);

    // limpa o conteúdo da campanha anterior — produto, Pix, história, textos
    _rifaSetConfigValor('total_numeros', quantidadeInicial);
    _rifaSetConfigValor('pix_chave', '');
    _rifaSetConfigValor('pix_nome', '');
    _rifaSetConfigValor('produto_titulo', '');
    _rifaSetConfigValor('produto_descricao', '');
    _rifaSetConfigValor('produto_foto_url', '');
    _rifaSetConfigValor('sogro_nome', '');
    _rifaSetConfigValor('sogro_foto_url', '');
    _rifaSetConfigValor('sogro_historia', '');
    _rifaSetConfigValor('sorteio_data_hora', '');
    _rifaSetConfigValor('titulo_rifa', 'Rifa Solidária');
    _rifaSetConfigValor('subtitulo_rifa', '');
    _rifaSetConfigValor('vencedor_numero', '');
    _rifaSetConfigValor('vencedor_nome', '');
    _rifaSetConfigValor('vencedor_video_url', '');
    _rifaSetConfigValor('vencedor_video_descricao', '');
    _rifaSetConfigValor('vencedor_mensagem_extra', '');
    // valor_numero, tempo_reserva_minutos, sorteio_percentual_gatilho, sorteio_metodo,
    // admin_email, contato_nome e contato_whatsapp ficam como estavam — são
    // operacionais, não mudam de campanha pra campanha; o admin edita de novo se quiser.

    // tira a rifa do ar e apaga a versão publicada da campanha anterior —
    // sem isso, o link continuaria mostrando o Pix/produto/história de quem
    // já não existe mais até alguém lembrar de clicar em Publicar de novo
    RIFA_CHAVES_CONTEUDO.forEach(function (chave) {
      _rifaSetConfigValor(chave + '__publicado', '');
    });
    _rifaSetConfigValor('publicado', false);
    _rifaSetConfigValor('publicado_em', '');

    // abre uma subpasta NOVA no Drive pra essa campanha — os comprovantes da
    // campanha anterior ficam intocados na subpasta antiga, sem se misturar
    var pastaCampanha = _rifaProximaPastaCampanha();

    // derruba o PIN pro bootstrap — próximo acesso pede o PIN inicial e força
    // trocar de novo, igual no primeiro uso do sistema
    PropertiesService.getScriptProperties().deleteProperty('RIFA_ADMIN_PIN_HASH');

    var resultado = {
      ok: true,
      arquivoCriado: 'Numeros_arquivo_' + sufixo,
      pastaCampanha: pastaCampanha,
      quantidadeInicial: quantidadeInicial
    };
  } finally {
    lock.releaseLock();
  }
  // já grava o primeiro backup.json da campanha NOVA — a pasta já existe
  // (criada acima) e o estado zerado também merece um retrato desde já
  _rifaAtualizarBackupJson();
  return resultado;
}

// Lista de chaves/valores padrão da Config — usada tanto por rifaInicializar
// (primeira vez, planilha nova) quanto por rifaAdminApagarTudoDeVez (reset
// total, mesma planilha). Função em vez de array fixo porque total_numeros
// muda conforme a quantidade pedida em cada caso.
function _rifaConfigPadrao(totalNumeros) {
  // Valores de CONTEÚDO (Pix, produto, preço, tempo de reserva, % do
  // sorteio, e-mail, subtítulo) ficam em branco/zero de propósito — são
  // dados que variam de campanha pra campanha, e deixar um exemplo
  // pré-preenchido (como "Kit Natura Ekos Maracujá" ou "15") é fácil de
  // esquecer de trocar e acabar publicando errado sem perceber. Como são
  // todos campos do sistema de rascunho/publicação, ficar em branco aqui
  // não afeta nada ao vivo — só aparece depois que o admin preenche e
  // clica em "Publicar" (pedido em 2026-12-24, depois de reiniciar do zero
  // e notar o conteúdo de teste ainda vindo pré-preenchido). `sorteio_metodo`
  // e `titulo_rifa` continuam com um texto padrão genérico, que serve pra
  // qualquer campanha sem precisar trocar.
  return [
    ['pix_chave', ''],
    ['pix_nome', ''],
    ['valor_numero', 0],
    ['total_numeros', totalNumeros],
    ['tempo_reserva_minutos', 0],
    ['produto_titulo', ''],
    ['produto_descricao', ''],
    ['produto_foto_url', ''],
    ['sorteio_data_hora', ''],
    ['sorteio_percentual_gatilho', 0],
    ['sorteio_metodo', 'Sorteio ao vivo, gravado na própria plataforma, entre os números confirmados/pagos'],
    ['admin_email', ''],
    ['titulo_rifa', 'Rifa Solidária'],
    ['subtitulo_rifa', ''],
    ['sogro_nome', ''],
    ['sogro_foto_url', ''],
    ['sogro_historia', ''],
    ['contato_nome', ''],
    ['contato_whatsapp', ''],
    ['vencedor_numero', ''],
    ['vencedor_nome', ''],
    ['vencedor_video_url', ''],
    ['vencedor_video_descricao', ''],
    ['vencedor_mensagem_extra', ''],
    ['campanha_numero', 0],
    ['campanha_pasta_atual', '']
  ];
}

// Lista as campanhas já arquivadas (passadas por "Reiniciar campanha"),
// pra admin escolher uma específica pra apagar sem precisar zerar tudo.
// A campanha ATUAL nunca aparece aqui — só vira uma linha quando for
// arquivada na próxima vez que alguém reiniciar.
function rifaAdminListarCampanhasArquivadas() {
  var aba = _rifaAbaHistorico();
  var dados = aba.getDataRange().getValues();
  var campanhas = [];
  for (var i = 1; i < dados.length; i++) { // pula o cabeçalho
    campanhas.push({
      numeroCampanha: dados[i][0],
      nomePasta: dados[i][1],
      nomeAbaArquivo: dados[i][2],
      dataArquivamento: dados[i][3]
    });
  }
  campanhas.reverse(); // mais recente primeiro
  return { ok: true, campanhas: campanhas };
}

// Apaga de vez UMA campanha arquivada específica: a aba "Numeros_arquivo_*"
// dela na planilha e as subpastas correspondentes (mesmo nome) dentro das
// duas pastas raiz do Drive (comprovantes e backups JSON). As outras
// campanhas arquivadas e a campanha atual em uso ficam intocadas — essa é a
// diferença pra "Apagar tudo de vez", que zera o sistema inteiro.
function rifaAdminApagarCampanhaArquivada(p) {
  if (!_rifaPinConfere(p.pin)) {
    return { ok: false, erro: 'PIN incorreto. Nada foi apagado.' };
  }
  var nomeAbaArquivo = (p.nomeAbaArquivo || '').toString();
  if (!nomeAbaArquivo) return { ok: false, erro: 'Campanha arquivada não informada.' };

  var lock = LockService.getScriptLock();
  try { lock.waitLock(10000); } catch (e) { return { ok: false, erro: 'Sistema ocupado, tente novamente em instantes.' }; }

  try {
    var abaHistorico = _rifaAbaHistorico();
    var dados = abaHistorico.getDataRange().getValues();
    var linhaEncontrada = -1;
    var nomePasta = '';
    for (var i = 1; i < dados.length; i++) {
      if (dados[i][2] === nomeAbaArquivo) { linhaEncontrada = i + 1; nomePasta = dados[i][1]; break; }
    }
    if (linhaEncontrada === -1) {
      return { ok: false, erro: 'Essa campanha arquivada não foi encontrada (já pode ter sido apagada).' };
    }

    var ss = _rifaSs();
    var abaArquivo = ss.getSheetByName(nomeAbaArquivo);
    if (abaArquivo) ss.deleteSheet(abaArquivo);

    // trasha só a subpasta DESSA campanha dentro de cada raiz — nunca a
    // pasta raiz inteira (que levaria junto as outras campanhas)
    if (nomePasta) {
      var raizComprovantes = DriveApp.getFoldersByName(RIFA_PASTA_COMPROVANTES);
      if (raizComprovantes.hasNext()) {
        var subComprovantes = raizComprovantes.next().getFoldersByName(nomePasta);
        while (subComprovantes.hasNext()) subComprovantes.next().setTrashed(true);
      }
      var raizBackups = DriveApp.getFoldersByName(RIFA_PASTA_BACKUPS_JSON);
      if (raizBackups.hasNext()) {
        var subBackups = raizBackups.next().getFoldersByName(nomePasta);
        while (subBackups.hasNext()) subBackups.next().setTrashed(true);
      }
    }

    abaHistorico.deleteRow(linhaEncontrada);
  } finally {
    lock.releaseLock();
  }
  return { ok: true };
}

// Diferente de rifaAdminReiniciarCampanha (que ARQUIVA a campanha anterior —
// mantém a aba Numeros_arquivo_* e as pastas antigas do Drive intocadas),
// esta apaga de vez: manda as pastas RAIZ de comprovantes e de backups JSON
// inteiras pra lixeira do Drive (todas as campanhas dentro, não só a atual),
// apaga as abas de arquivo e a de Sorteios, e recomeça do zero como se a
// planilha tivesse acabado de ser inicializada pela primeira vez. Pensada
// pra quando o admin quer mesmo zerar tudo (ex.: testes antigos, campanha
// cancelada) e não precisa manter histórico nenhum. Chamável só pelo admin
// autenticado (token) e só com o PIN reconfirmado — é a ação mais destrutiva
// do sistema, ainda mais que "Reiniciar campanha".
function rifaAdminApagarTudoDeVez(p) {
  if (!_rifaPinConfere(p.pinConfirmacao)) {
    return { ok: false, erro: 'PIN incorreto. Nada foi apagado.' };
  }

  var quantidadeInicial = Math.floor(Number(p.quantidadeInicial)) || 100;
  if (quantidadeInicial < 1 || quantidadeInicial > 1000) {
    return { ok: false, erro: 'Quantidade inicial inválida (use um número entre 1 e 1000).' };
  }

  var lock = LockService.getScriptLock();
  try { lock.waitLock(10000); } catch (e) { return { ok: false, erro: 'Sistema ocupado, tente novamente em instantes.' }; }

  try {
    var ss = _rifaSs();

    // apaga todo o histórico dentro da própria planilha: abas de arquivo de
    // campanhas antigas (Numeros_arquivo_*) e o log de sorteios
    var folhas = ss.getSheets();
    for (var i = 0; i < folhas.length; i++) {
      var nomeFolha = folhas[i].getName();
      if (nomeFolha.indexOf('Numeros_arquivo_') === 0 || nomeFolha === 'Sorteios' || nomeFolha === 'Campanhas_Historico') {
        ss.deleteSheet(folhas[i]);
      }
    }

    // manda as pastas RAIZ pra lixeira — isso leva junto TODAS as subpastas de
    // campanha dentro delas (comprovantes e vídeos de sorteio de toda a
    // história, mais todos os backup.json antigos). Fica recuperável na
    // lixeira do Drive por um tempo, não é apagado na hora.
    var pastasComprovantesRaiz = DriveApp.getFoldersByName(RIFA_PASTA_COMPROVANTES);
    while (pastasComprovantesRaiz.hasNext()) pastasComprovantesRaiz.next().setTrashed(true);
    var pastasBackupRaiz = DriveApp.getFoldersByName(RIFA_PASTA_BACKUPS_JSON);
    while (pastasBackupRaiz.hasNext()) pastasBackupRaiz.next().setTrashed(true);

    // recria a grade zerada
    var abaNumeros = ss.getSheetByName('Numeros') || ss.insertSheet('Numeros');
    abaNumeros.clear();
    abaNumeros.appendRow(['numero', 'status', 'nome', 'telefone', 'comprovanteUrl', 'tsReserva', 'tsComprovante', 'tsConfirmacao', 'ehWhatsapp', 'codigoReserva', 'nomePublico']);
    var linhas = [];
    for (var n = 1; n <= quantidadeInicial; n++) linhas.push([n, 'disponivel', '', '', '', '', '', '', '']);
    abaNumeros.getRange(2, 1, linhas.length, 9).setValues(linhas);

    // Config volta aos valores padrão de fábrica (mesmos de rifaInicializar) —
    // inclusive campanha_numero zerado, pra _rifaProximaPastaCampanha() criar
    // "Campanha 1" de novo em vez de continuar contando de onde parou
    var abaConfig = ss.getSheetByName('Config') || ss.insertSheet('Config');
    abaConfig.clear();
    abaConfig.appendRow(['chave', 'valor']);
    var padroes = _rifaConfigPadrao(quantidadeInicial);
    abaConfig.getRange(2, 1, padroes.length, 2).setValues(padroes);
    SpreadsheetApp.flush();

    var pastaCampanha = _rifaProximaPastaCampanha(); // campanha_numero volta a virar 1 aqui

    // derruba o PIN pro bootstrap — igual "Reiniciar campanha": o próximo
    // acesso ao painel pede o PIN inicial e força trocar de novo
    PropertiesService.getScriptProperties().deleteProperty('RIFA_ADMIN_PIN_HASH');

    var resultado = { ok: true, pastaCampanha: pastaCampanha, quantidadeInicial: quantidadeInicial };
  } finally {
    lock.releaseLock();
  }
  _rifaAtualizarBackupJson();
  return resultado;
}

// Rodar UMA VEZ pelo editor do Apps Script, depois de criar a planilha da
// rifa e configurar RIFA_SHEET_ID nas Script Properties.
function rifaInicializar() {
  var ss = _rifaSs();

  var abaNumeros = ss.getSheetByName('Numeros') || ss.insertSheet('Numeros');
  abaNumeros.clear();
  abaNumeros.appendRow(['numero', 'status', 'nome', 'telefone', 'comprovanteUrl', 'tsReserva', 'tsComprovante', 'tsConfirmacao', 'ehWhatsapp', 'codigoReserva', 'nomePublico']);
  var linhas = [];
  for (var n = 1; n <= 100; n++) linhas.push([n, 'disponivel', '', '', '', '', '', '', '']);
  abaNumeros.getRange(2, 1, linhas.length, 9).setValues(linhas);

  var abaConfig = ss.getSheetByName('Config') || ss.insertSheet('Config');
  abaConfig.clear();
  abaConfig.appendRow(['chave', 'valor']);
  var padroes = _rifaConfigPadrao(100);
  abaConfig.getRange(2, 1, padroes.length, 2).setValues(padroes);
  SpreadsheetApp.flush();

  var pastaCampanha = _rifaProximaPastaCampanha(); // campanha_numero vira 1 aqui

  SpreadsheetApp.flush();
  _rifaAtualizarBackupJson();
  return 'Planilha da rifa inicializada: 100 números + Config com valores padrão. Pasta de comprovantes: "' + pastaCampanha + '". Edite a aba Config com os dados reais.';
}

// Rodar UMA VEZ pelo editor, quando a rifa terminar, pra desligar tudo que é
// temporário sem mexer em nada do I.Merca de verdade:
//   - remove o gatilho de liberação automática
//   - manda a planilha da rifa pra lixeira do Drive (recuperável por 30 dias,
//     não é apagado na hora — só depois que você esvaziar a lixeira)
//   - manda a pasta de comprovantes pra lixeira do Drive (mesma coisa)
// Isso NÃO remove o bloco de código nem a Script Property RIFA_SHEET_ID —
// essas duas partes continuam precisando ser apagadas manualmente (ver
// instruções no topo deste bloco), porque mexer em código/propriedades via
// código é mais arriscado que simplesmente ignorá-las depois de vazias.
function rifaDesativarTudo() {
  var relatorio = [];

  var gatilhos = ScriptApp.getProjectTriggers();
  var removidos = 0;
  for (var i = 0; i < gatilhos.length; i++) {
    if (gatilhos[i].getHandlerFunction() === 'rifaLiberarExpiradas') {
      ScriptApp.deleteTrigger(gatilhos[i]);
      removidos++;
    }
  }
  relatorio.push('Gatilhos de liberação automática removidos: ' + removidos);

  if (RIFA_SHEET_ID) {
    try {
      DriveApp.getFileById(RIFA_SHEET_ID).setTrashed(true);
      relatorio.push('Planilha da rifa movida para a lixeira do Drive.');
    } catch (e) {
      relatorio.push('Não encontrei/consegui mover a planilha: ' + e.message);
    }
  } else {
    relatorio.push('RIFA_SHEET_ID não configurado — nada a fazer com a planilha.');
  }

  try {
    // trashar a pasta raiz leva junto todas as subpastas de campanha que
    // existirem dentro dela (Campanha 1, Campanha 2, ...) — comportamento
    // padrão do Drive, não precisa trashar cada subpasta uma por uma
    var pastas = DriveApp.getFoldersByName(RIFA_PASTA_COMPROVANTES);
    var qtdPastas = 0;
    while (pastas.hasNext()) { pastas.next().setTrashed(true); qtdPastas++; }
    relatorio.push('Pasta(s) raiz de comprovantes (com todas as subpastas de campanha) movida(s) para a lixeira: ' + qtdPastas);
  } catch (e) {
    relatorio.push('Erro ao mover a pasta de comprovantes: ' + e.message);
  }

  relatorio.push('');
  relatorio.push('Falta manualmente: 1) apagar a Script Property RIFA_SHEET_ID,');
  relatorio.push('2) apagar este bloco inteiro do backend.gs e reimplantar,');
  relatorio.push('3) esvaziar a lixeira do Drive quando tiver certeza que não precisa mais.');

  var msg = relatorio.join('\n');
  Logger.log(msg);
  return msg;
}
// ═══════════════════════════════════════════════════════════════
// FIM DO BLOCO RIFA SOLIDÁRIA
// ═══════════════════════════════════════════════════════════════
