// I.Merca — Backend centralizado (SaaS)
// Versão 2.0 — 2026-12-16
//
// ARQUITETURA:
//   - Este script fica implantado UMA VEZ na sua conta Google (Wellington)
//   - Você mantém uma "planilha master" com todos os clientes
//   - Cada cliente tem sua própria planilha Sheets (dados 100% isolados)
//   - Todo request vem com um token → GAS abre a planilha certa
//   - Para atualizar código: muda aqui, todos os clientes recebem na hora
//
// CONFIGURAÇÃO INICIAL (fazer uma vez):
//   1. Crie uma planilha Google vazia (sua planilha master)
//   2. Cole o ID dela em MASTER_SHEET_ID abaixo
//   3. Gere um token admin: no editor Apps Script, abra o console e rode:
//        Logger.log(Utilities.getUuid())
//      Cole o valor gerado em ADMIN_TOKEN
//   4. Implante: Implantar > Nova implantação > Web app
//        Executar como: Eu (sua conta Google)
//        Quem tem acesso: Qualquer pessoa
//   5. Rode inicializarMaster() uma vez para criar as abas da master
//   6. Para cada cliente novo: chame adminCadastrarCliente() ou use a API admin

// ─────────────────────────────────────────
// CONSTANTES — EDITE ANTES DE IMPLANTAR
// ─────────────────────────────────────────

var MASTER_SHEET_ID = 'COLE_O_ID_DA_PLANILHA_MASTER_AQUI';  // preencher só no GAS editor, nunca commitar
var ADMIN_TOKEN     = 'COLE_SEU_TOKEN_ADMIN_SECRETO_AQUI';   // preencher só no GAS editor, nunca commitar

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

    // ── Rotas admin (token especial, sem cliente específico) ──
    if (p.adminToken) {
      if (p.adminToken !== ADMIN_TOKEN) return { ok: false, erro: 'Token admin inválido.' };
      switch (acao) {
        case 'adminCadastrarCliente': return adminCadastrarCliente(p);
        case 'adminListarClientes':  return adminListarClientes();
        case 'adminAtualizarCliente':return adminAtualizarCliente(p);
        case 'adminBloquearCliente': return adminBloquearCliente(p);
        case 'adminGetDashboard':         return adminGetDashboard();
        case 'adminInicializarMaster':    return inicializarMaster();
        case 'adminRegistrarPagamento':   return adminRegistrarPagamento(p);
        case 'adminGetPagamentos':        return adminGetPagamentos(p);
        case 'adminExtenderTrial':        return adminExtenderTrial(p);
        case 'adminVerificarInadimplentes': return adminVerificarInadimplentes();
        default: return { ok: false, erro: 'Ação admin desconhecida: ' + acao };
      }
    }

    // ── Rotas de cliente (precisam de token) ──
    if (!p.token) return { ok: false, erro: 'Token não informado.' };
    var cliente = _resolverCliente(p.token);
    if (!cliente) return { ok: false, erro: 'Token inválido.' };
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
    var acoesEscrita = ['registrarVenda','salvarProduto','apagarProduto','salvarUsuario','atualizarConfig'];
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
      case 'getEstoque':      return getEstoque(p, ss);
      case 'getUsuarios':     return getUsuarios(p, ss);
      case 'salvarUsuario':   return salvarUsuario(p, ss);
      case 'atualizarConfig': return atualizarConfig(p, ss);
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
  var campos = ['nomeEstabelecimento', 'cnpj', 'telefone', 'endereco', 'corMarca'];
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
      return { ok: true, usuario: { id: l[0], nome: l[1], perfil: l[2], email: l[3] } };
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
        return { ok: true, id: p.id };
      }
    }
    return { ok: false, erro: 'Produto não encontrado.' };
  }
  var id = Utilities.getUuid();
  aba.appendRow([id, p.codigoBarras||'', p.nome, p.categoria||'', p.unidade||'un',
    parseFloat(p.precoCusto)||0, parseFloat(p.precoVenda), 0,
    parseFloat(p.estoqueMinimo)||0, true, agora]);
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
  return { id:l[0], codigoBarras:l[1], nome:l[2], categoria:l[3], unidade:l[4],
           precoCusto:l[5], precoVenda:l[6], estoque:l[7], estoqueMinimo:l[8], ativo:l[9], updatedAt:l[10] };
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
  return { totalVendas: totalVendas, dinheiro: dinheiro, cartao: cartao, pix: pix };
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
    usuarios.push({id:linhas[i][0], nome:linhas[i][1], perfil:linhas[i][2], email:linhas[i][3], ativo:linhas[i][5], criadoEm:linhas[i][6]});
  }
  return { ok:true, usuarios:usuarios };
}

function salvarUsuario(p, ss) {
  _verificarPerfil(p, ['admin']);
  _exigir(p, ['nome','perfil','email']);
  var aba = _aba(ss,'Users');
  var agora = new Date().toISOString();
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
  aba.appendRow([id, p.nome, p.perfil, p.email, p.pin.toString(), true, agora]);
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

function _inicializarAbasCliente(ss, nomeLoja, cnpj) {
  var abas = {
    Config:         ['chave','valor'],
    Users:          ['id','nome','perfil','email','pin','ativo','criadoEm'],
    Products:       ['id','codigoBarras','nome','categoria','unidade','precoCusto','precoVenda','estoque','estoqueMinimo','ativo','updatedAt'],
    Sales:          ['id','caixaId','operadorId','operadorNome','dataHora','total','desconto','formaPagamento','pagamentos','status','deviceId'],
    SaleItems:      ['vendaId','produtoId','codigoBarras','nome','qtd','precoUnitario','total'],
    CaixaSessoes:   ['id','operadorId','operadorNome','abertura','fechamento','status','valorAbertura','totalVendas','totalDinheiro','totalCartao','totalPix','observacao'],
    StockMovements: ['id','produtoId','tipo','qtd','motivo','operadorId','dataHora']
  };
  for (var nome in abas) {
    var aba = ss.getSheetByName(nome) || ss.insertSheet(nome);
    aba.getRange(1,1,1,abas[nome].length).setValues([abas[nome]]).setFontWeight('bold').setBackground('#1a73e8').setFontColor('#fff');
  }
  // admin padrão
  var abaUsers = ss.getSheetByName('Users');
  if (abaUsers.getLastRow() < 2) {
    abaUsers.appendRow([Utilities.getUuid(),'Administrador','admin','admin@'+nomeLoja.toLowerCase().replace(/\s+/g,'')+'.com','1234',true,new Date().toISOString()]);
  }
  // config padrão
  var abaCfg = ss.getSheetByName('Config');
  if (abaCfg.getLastRow() < 2) {
    [['nomeEstabelecimento',nomeLoja],['cnpj',cnpj],['telefone',''],['endereco',''],['corMarca','#16a34a'],['versao','1.0.0']]
      .forEach(function(par){ abaCfg.appendRow(par); });
  }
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
// UTILITÁRIOS
// ─────────────────────────────────────────

function _aba(ss, nome) {
  var aba = ss.getSheetByName(nome);
  if (!aba) throw new Error('Aba "' + nome + '" não encontrada. Execute a inicialização.');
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
