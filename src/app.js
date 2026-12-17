// I.Merca — app.js — Fase 1.5
// SPA: login, dashboard, PDV, estoque, relatórios, usuários, configurações

(function () {
  'use strict';

  // ─────────────────────────────
  // CONFIGURAÇÃO
  // ─────────────────────────────
  var CFG_KEY = 'imerca_config';
  var SESSAO_KEY = 'imerca_sessao';
  var CAIXA_KEY = 'imerca_caixa';
  var OFFLINE_QUEUE_KEY = 'imerca_offline_queue';
  var OFFLINE_PRODUTOS_KEY = 'imerca_produtos_cache';
  var ULTIMO_FECHAMENTO_KEY = 'imerca_ultimo_fechamento'; // { data: 'YYYY-MM-DD' }
  var VENDAS_CACHE_PREFIX = 'imerca_vendas_';             // + YYYY-MM-DD → array de vendas do dia
  var SYNC_INTERVALO_MS    = 15 * 60 * 1000; // 15 minutos
  var BACKUP_INTERVALO_MS  = 60 * 60 * 1000; // 1 hora
  var IDB_NOME             = 'imerca_db';
  var IDB_VERSAO           = 1;

  // ─────────────────────────────
  // INDEXEDDB — fila e cache offline
  // ─────────────────────────────
  var _idb = null;

  function _abrirIDB() {
    if (_idb) return Promise.resolve(_idb);
    return new Promise(function (resolve, reject) {
      var req = indexedDB.open(IDB_NOME, IDB_VERSAO);
      req.onupgradeneeded = function (e) {
        var db = e.target.result;
        if (!db.objectStoreNames.contains('queue'))
          db.createObjectStore('queue', { keyPath: 'id', autoIncrement: true });
        if (!db.objectStoreNames.contains('config'))
          db.createObjectStore('config');
      };
      req.onsuccess = function (e) { _idb = e.target.result; resolve(_idb); };
      req.onerror   = function (e) { reject(e.target.error); };
    });
  }

  async function _idbAdd(store, valor) {
    var db = await _abrirIDB();
    return new Promise(function (resolve, reject) {
      var tx = db.transaction(store, 'readwrite');
      tx.objectStore(store).add(valor);
      tx.oncomplete = resolve;
      tx.onerror    = function (e) { reject(e.target.error); };
    });
  }

  async function _idbGetAll(store) {
    var db = await _abrirIDB();
    return new Promise(function (resolve, reject) {
      var req = db.transaction(store, 'readonly').objectStore(store).getAll();
      req.onsuccess = function (e) { resolve(e.target.result || []); };
      req.onerror   = function (e) { reject(e.target.error); };
    });
  }

  async function _idbDelete(store, ids) {
    if (!ids || !ids.length) return;
    var db = await _abrirIDB();
    return new Promise(function (resolve, reject) {
      var tx = db.transaction(store, 'readwrite');
      var s  = tx.objectStore(store);
      ids.forEach(function (id) { s.delete(id); });
      tx.oncomplete = resolve;
      tx.onerror    = function (e) { reject(e.target.error); };
    });
  }

  async function _idbCount(store) {
    var db = await _abrirIDB();
    return new Promise(function (resolve, reject) {
      var req = db.transaction(store, 'readonly').objectStore(store).count();
      req.onsuccess = function (e) { resolve(e.target.result || 0); };
      req.onerror   = function (e) { reject(e.target.error); };
    });
  }

  async function _idbSet(chave, valor) {
    var db = await _abrirIDB();
    return new Promise(function (resolve, reject) {
      var tx = db.transaction('config', 'readwrite');
      tx.objectStore('config').put(valor, chave);
      tx.oncomplete = resolve;
      tx.onerror    = function (e) { reject(e.target.error); };
    });
  }

  async function _idbGet(chave) {
    var db = await _abrirIDB();
    return new Promise(function (resolve, reject) {
      var req = db.transaction('config', 'readonly').objectStore('config').get(chave);
      req.onsuccess = function (e) { resolve(e.target.result); };
      req.onerror   = function (e) { reject(e.target.error); };
    });
  }

  // migrar fila antiga do localStorage → IDB (executado uma vez no init)
  async function _migrarFilaLocalStorage() {
    var fila = JSON.parse(localStorage.getItem(OFFLINE_QUEUE_KEY) || '[]');
    if (!fila.length) return;
    for (var i = 0; i < fila.length; i++) {
      await _idbAdd('queue', { params: fila[i].params, ts: fila[i].ts || Date.now(), retries: 0 });
    }
    localStorage.removeItem(OFFLINE_QUEUE_KEY);
  }

  // ─────────────────────────────
  // ESTADO GLOBAL
  // ─────────────────────────────
  var estado = {
    usuario: null,
    caixa: null,       // { id, valorAbertura, abertura }
    carrinho: [],
    desconto: 0,       // valor fixo em R$
    telaAtual: 'login',
    urlGas: '',
    token: '',         // token do cliente — injetado em toda chamada GAS
    nomeLoja: 'I.Merca',
    produtos: [],      // cache local
    scanner: null
  };

  // ─────────────────────────────
  // API — COMUNICAÇÃO COM GAS
  // ─────────────────────────────
  async function chamarGas(params) {
    var url = estado.urlGas;
    if (!url) throw new Error('URL do backend não configurada. Vá em Configurações.');
    // injetar token do cliente automaticamente em toda chamada
    var payload = Object.assign({}, params);
    if (estado.token && !payload.adminToken) payload.token = estado.token;
    // GAS redireciona POST com 302 — usar fetch com redirect: follow
    try {
      var resp = await fetch(url, {
        method: 'POST',
        body: JSON.stringify(payload),
        redirect: 'follow'
      });
      if (!resp.ok) throw new Error('Erro de rede: ' + resp.status);
      var json = await resp.json();
      return json;
    } catch (e) {
      // modo offline — enfileirar se for operação de escrita
      if (['registrarVenda', 'salvarProduto', 'salvarUsuario'].includes(params.acao)) {
        // incluir token no payload antes de salvar — o SW e sincronizarFila enviam
        // esses params direto via fetch sem passar por chamarGas, que injeta o token
        var paramsComToken = Object.assign({}, params);
        if (estado.token && !paramsComToken.token) paramsComToken.token = estado.token;
        enfileirarOffline(paramsComToken);
        return { ok: true, offline: true };
      }
      throw e;
    }
  }

  async function enfileirarOffline(params) {
    await _idbAdd('queue', { params: params, ts: Date.now(), retries: 0 });
    var n = await _idbCount('queue');
    _atualizarIndicadorSync(n);
    if (n >= 500) mostrarToast('⚠️ ' + n + ' operações pendentes de sincronização.');
    // solicitar background sync ao Service Worker
    if ('serviceWorker' in navigator && 'SyncManager' in window) {
      try {
        var reg = await navigator.serviceWorker.ready;
        await reg.sync.register('imerca-sync');
      } catch (_) {}
    }
  }

  async function sincronizarFila() {
    var fila = await _idbGetAll('queue');
    if (!fila.length) { _atualizarIndicadorSync(0); return; }
    var ids_ok = [];
    for (var i = 0; i < fila.length; i++) {
      try {
        var r = await fetch(estado.urlGas, {
          method:   'POST',
          body:     JSON.stringify(fila[i].params),
          redirect: 'follow'
        });
        if (r.ok) ids_ok.push(fila[i].id);
      } catch (_) {}
    }
    if (ids_ok.length) {
      await _idbDelete('queue', ids_ok);
      mostrarToast('✅ Sincronização: ' + ids_ok.length + ' operações enviadas.');
    }
    _atualizarIndicadorSync(fila.length - ids_ok.length);
  }

  // ─────────────────────────────
  // INDICADOR DE SYNC
  // ─────────────────────────────
  var _syncIndicadorTimer = null;

  function _atualizarIndicadorSync(pendentes) {
    var el = document.getElementById('sync-status');
    if (!el) return;
    clearTimeout(_syncIndicadorTimer);
    if (pendentes > 0) {
      el.textContent = '● ' + pendentes + (pendentes === 1 ? ' pendente' : ' pendentes');
      el.className = 'sync-pendente';
    } else {
      el.textContent = '✓ sincronizado';
      el.className = 'sync-ok';
      _syncIndicadorTimer = setTimeout(function () { el.textContent = ''; el.className = ''; }, 3000);
    }
  }

  // ─────────────────────────────
  // BACKUP PERIÓDICO (IndexedDB)
  // ─────────────────────────────
  var _backupTimer = null;

  async function _baixarBackup() {
    if (!estado.urlGas || !estado.token) return;
    try {
      var r = await chamarGas({ acao: 'exportarBackup' });
      if (!r.ok) return;
      await _idbSet('backup_produtos',  r.produtos  || []);
      await _idbSet('backup_usuarios',  r.usuarios  || []);
      await _idbSet('backup_ts',        r.ts        || new Date().toISOString());
    } catch (_) {}
  }

  function _iniciarBackupPeriodico() {
    if (_backupTimer) clearInterval(_backupTimer);
    _backupTimer = setInterval(_baixarBackup, BACKUP_INTERVALO_MS);
    setTimeout(_baixarBackup, 8000); // primeiro backup 8s após login
  }

  // ─────────────────────────────
  // FORMATAÇÃO
  // ─────────────────────────────
  function moeda(v) {
    return 'R$ ' + parseFloat(v || 0).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  }
  function dataHora(isoStr) {
    if (!isoStr) return '';
    var d = new Date(isoStr);
    return d.toLocaleDateString('pt-BR') + ' ' + d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  }
  function hojeISO() {
    return new Date().toISOString().split('T')[0];
  }

  // ─────────────────────────────
  // TOAST
  // ─────────────────────────────
  var _toastTimer = null;
  function mostrarToast(msg, duracao) {
    var el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.remove('oculto');
    clearTimeout(_toastTimer);
    _toastTimer = setTimeout(function () { el.classList.add('oculto'); }, duracao || 3000);
  }

  // ─────────────────────────────
  // MODAIS
  // ─────────────────────────────
  var App = window.App = {
    fecharModal: function (id) {
      document.getElementById(id).classList.add('oculto');
    }
  };
  function abrirModal(id) {
    document.getElementById(id).classList.remove('oculto');
  }
  document.querySelectorAll('.btn-fechar-modal').forEach(function (btn) {
    btn.addEventListener('click', function () {
      App.fecharModal(btn.dataset.modal);
    });
  });
  document.querySelectorAll('.modal-overlay').forEach(function (overlay) {
    overlay.addEventListener('click', function (e) {
      if (e.target === overlay) App.fecharModal(overlay.id);
    });
  });

  // ─────────────────────────────
  // NAVEGAÇÃO / ROTEAMENTO
  // ─────────────────────────────
  function irPara(nomeTela) {
    // esconder todas as telas de conteúdo
    document.querySelectorAll('.tela-conteudo').forEach(function (t) {
      t.classList.add('oculta');
    });
    var alvo = document.getElementById('tela-' + nomeTela);
    if (alvo) alvo.classList.remove('oculta');

    // atualizar header
    var titulos = {
      dashboard: 'Dashboard', pdv: 'PDV — Venda', estoque: 'Estoque',
      relatorios: 'Relatórios', usuarios: 'Usuários', configuracoes: 'Configurações'
    };
    document.getElementById('header-titulo').textContent = titulos[nomeTela] || nomeTela;

    // atualizar nav
    document.querySelectorAll('.nav-item').forEach(function (a) {
      a.classList.toggle('ativo', a.dataset.tela === nomeTela);
    });

    estado.telaAtual = nomeTela;
    fecharSidebar();

    // carregar dados da tela
    switch (nomeTela) {
      case 'dashboard':   carregarDashboard(); break;
      case 'estoque':     carregarEstoque(); break;
      case 'relatorios':  inicializarRelatorios(); break;
      case 'usuarios':    carregarUsuarios(); break;
      case 'pdv':         inicializarPdv(); break;
      case 'configuracoes': carregarConfiguracoes(); break;
    }
  }

  // ─────────────────────────────
  // SIDEBAR
  // ─────────────────────────────
  function abrirSidebar() {
    document.getElementById('sidebar').classList.add('aberta');
    document.getElementById('sidebar-overlay').classList.remove('oculto');
  }
  function fecharSidebar() {
    document.getElementById('sidebar').classList.remove('aberta');
    document.getElementById('sidebar-overlay').classList.add('oculto');
  }
  document.getElementById('btn-menu').addEventListener('click', abrirSidebar);
  document.getElementById('sidebar-overlay').addEventListener('click', fecharSidebar);
  document.querySelectorAll('.nav-item').forEach(function (a) {
    a.addEventListener('click', function (e) {
      e.preventDefault();
      irPara(a.dataset.tela);
    });
  });
  document.querySelectorAll('[data-nav]').forEach(function (el) {
    el.addEventListener('click', function () { irPara(el.dataset.nav); });
  });

  // ─────────────────────────────
  // TEMA ESCURO
  // ─────────────────────────────
  var toggleEscuro = document.getElementById('toggle-escuro');
  toggleEscuro.addEventListener('change', function () {
    document.body.classList.toggle('tema-escuro', toggleEscuro.checked);
    document.body.classList.toggle('tema-claro', !toggleEscuro.checked);
    localStorage.setItem('imerca_tema', toggleEscuro.checked ? 'escuro' : 'claro');
  });
  var temaGuardado = localStorage.getItem('imerca_tema');
  if (temaGuardado === 'escuro') {
    toggleEscuro.checked = true;
    document.body.classList.add('tema-escuro');
    document.body.classList.remove('tema-claro');
  }

  // ─────────────────────────────
  // LOGIN
  // ─────────────────────────────
  function carregarConfigLocal() {
    var cfg = JSON.parse(localStorage.getItem(CFG_KEY) || '{}');
    estado.urlGas  = cfg.urlGas  || '';
    estado.token   = cfg.token   || '';
    estado.nomeLoja = cfg.nomeLoja || 'I.Merca';
    document.getElementById('login-nome-loja').textContent = estado.nomeLoja;
    document.title = estado.nomeLoja + ' — Gestão';
  }

  // ─── mini-painel de config na tela de login (primeiro acesso / troca de servidor) ───

  function _abrirPainelConfigLogin() {
    var cfg = JSON.parse(localStorage.getItem(CFG_KEY) || '{}');
    document.getElementById('login-cfg-url').value   = cfg.urlGas || '';
    document.getElementById('login-cfg-token').value = cfg.token  || '';
    document.getElementById('painel-cfg-pin').style.display  = 'none';
    document.getElementById('painel-cfg-login').style.display = 'block';
    document.getElementById('login-cfg-ok').style.display = 'none';
  }

  document.getElementById('btn-abrir-cfg-login').addEventListener('click', function () {
    var cfg = JSON.parse(localStorage.getItem(CFG_KEY) || '{}');
    // primeiro acesso: sem URL configurada → abrir painel direto sem pedir PIN
    if (!cfg.urlGas) { _abrirPainelConfigLogin(); return; }
    // já configurado: exibir campos de PIN primeiro
    var pinPanel = document.getElementById('painel-cfg-pin');
    document.getElementById('painel-cfg-login').style.display = 'none';
    pinPanel.style.display = pinPanel.style.display === 'none' ? 'block' : 'none';
    document.getElementById('cfg-pin-input').value = '';
    document.getElementById('cfg-pin-erro').style.display = 'none';
  });

  document.getElementById('btn-cfg-pin-ok').addEventListener('click', async function () {
    var pin = document.getElementById('cfg-pin-input').value.trim();
    if (!pin) return;
    var erroEl = document.getElementById('cfg-pin-erro');
    erroEl.style.display = 'none';
    var btn = this;
    btn.disabled = true; btn.textContent = '...';
    try {
      var url = JSON.parse(localStorage.getItem(CFG_KEY) || '{}').urlGas;
      var resp = await fetch(url, { method: 'POST', body: JSON.stringify({ acao: 'verificarCfgPin', pin: pin }), redirect: 'follow' });
      var json = await resp.json();
      if (json.ok) {
        _abrirPainelConfigLogin();
      } else {
        erroEl.textContent = 'PIN incorreto.';
        erroEl.style.display = 'block';
      }
    } catch (_) {
      // sem conexão — mostrar painel direto (admin resolvendo problema)
      _abrirPainelConfigLogin();
    }
    btn.disabled = false; btn.textContent = 'OK';
  });

  document.getElementById('btn-salvar-cfg-login').addEventListener('click', function () {
    var url   = document.getElementById('login-cfg-url').value.trim();
    var token = document.getElementById('login-cfg-token').value.trim();
    if (!url || !token) { alert('Preencha a URL do backend e o token.'); return; }
    var cfg = JSON.parse(localStorage.getItem(CFG_KEY) || '{}');
    cfg.urlGas = url;
    cfg.token  = token;
    localStorage.setItem(CFG_KEY, JSON.stringify(cfg));
    estado.urlGas = url;
    estado.token  = token;
    // persistir no IDB para o Service Worker usar
    _abrirIDB().then(function () {
      _idbSet('urlGas', url);
      _idbSet('token',  token);
    }).catch(function () {});
    document.getElementById('login-cfg-ok').style.display = 'block';
    // fechar painel após 1.5s para o usuário ver a confirmação e partir pro login
    setTimeout(function () {
      document.getElementById('painel-cfg-login').style.display = 'none';
      document.getElementById('painel-cfg-pin').style.display   = 'none';
      document.getElementById('login-cfg-ok').style.display = 'none';
    }, 1500);
  });

  document.getElementById('form-login').addEventListener('submit', async function (e) {
    e.preventDefault();
    var email = document.getElementById('login-email').value.trim();
    var pin   = document.getElementById('login-pin').value.trim();
    var erro  = document.getElementById('login-erro');
    var btn   = document.getElementById('btn-entrar');
    erro.classList.add('oculto');
    btn.disabled = true;
    btn.textContent = 'Entrando...';
    try {
      var r = await chamarGas({ acao: 'login', email: email, pin: pin });
      if (r.ok) {
        estado.usuario = r.usuario;
        localStorage.setItem(SESSAO_KEY, JSON.stringify(r.usuario));
        // registrar login no servidor (sem bloquear o fluxo)
        chamarGas({ acao: 'registrarLogin', usuarioId: r.usuario.id,
          usuarioNome: r.usuario.nome, perfil: r.usuario.perfil,
          deviceId: navigator.userAgent.substring(0,50) }).catch(function(){});
        inicializarShell();
      } else {
        erro.textContent = r.erro || 'E-mail ou PIN incorretos.';
        erro.classList.remove('oculto');
      }
    } catch (ex) {
      erro.textContent = 'Sem conexão com o servidor. Verifique a URL do backend em Configurações.';
      erro.classList.remove('oculto');
    }
    btn.disabled = false;
    btn.textContent = 'Entrar';
  });

  // ─────────────────────────────
  // SHELL — pós-login
  // ─────────────────────────────
  function inicializarShell() {
    var u = estado.usuario;
    document.getElementById('tela-login').classList.remove('ativa');
    document.getElementById('shell').classList.remove('oculto');
    document.getElementById('header-usuario').textContent = u.nome;
    document.getElementById('sidebar-nome').textContent = u.nome;
    document.getElementById('sidebar-perfil-label').textContent = u.perfil;
    // aplicar classe de perfil ao body para controle de visibilidade
    document.body.className = document.body.className.replace(/perfil-\w+/g, '');
    document.body.classList.add('perfil-' + u.perfil);
    // restaurar caixa aberto da sessão anterior
    var caixaSalvo = JSON.parse(localStorage.getItem(CAIXA_KEY) || 'null');
    if (caixaSalvo && caixaSalvo.operadorId === u.id) estado.caixa = caixaSalvo;
    // sincronizar fila offline e verificar fechamento pendente
    sincronizarFila().then(function() {
      verificarFechamentoPendente(true);
    });
    // iniciar backup periódico
    _iniciarBackupPeriodico();
    // exibir indicador de sync com pendências atuais
    _idbCount('queue').then(function (n) { _atualizarIndicadorSync(n); }).catch(function () {});
    // verificar produtos vencendo (async, sem bloquear)
    verificarAlertasValidade();
    // iniciar ciclo de sync periódico
    iniciarSyncPeriodico();
    // mostrar/ocultar botão de fechar dia conforme perfil
    var btnFechDia = document.getElementById('btn-fechar-dia');
    if (btnFechDia) btnFechDia.style.display = (u.perfil === 'admin' || temPermissao('fechar_dia')) ? '' : 'none';
    irPara('dashboard');
  }

  document.getElementById('btn-sair').addEventListener('click', async function () {
    if (!confirm('Sair da conta?')) return;
    // registrar logout antes de apagar o estado
    if (estado.usuario && estado.urlGas) {
      chamarGas({ acao: 'registrarLogout', usuarioId: estado.usuario.id,
        usuarioNome: estado.usuario.nome, perfil: estado.usuario.perfil }).catch(function(){});
    }
    if (_syncTimer)  { clearInterval(_syncTimer);  _syncTimer  = null; }
    if (_backupTimer){ clearInterval(_backupTimer); _backupTimer = null; }
    estado.usuario = null;
    estado.caixa = null;
    estado.carrinho = [];
    localStorage.removeItem(SESSAO_KEY);
    document.getElementById('shell').classList.add('oculto');
    document.getElementById('tela-login').classList.add('ativa');
    document.getElementById('login-pin').value = '';
    document.getElementById('login-erro').classList.add('oculto');
  });

  // ─────────────────────────────
  // DASHBOARD
  // ─────────────────────────────
  async function carregarDashboard() {
    var u = estado.usuario;
    document.getElementById('dash-nome').textContent = u.nome.split(' ')[0];
    var hoje = new Date().toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' });
    document.getElementById('dash-data').textContent = hoje.charAt(0).toUpperCase() + hoje.slice(1);
    // exibir estado do caixa
    var avAberto = document.getElementById('aviso-caixa-aberto');
    var avFechado = document.getElementById('aviso-caixa');
    if (estado.caixa) {
      avAberto.classList.remove('oculto'); avFechado.classList.add('oculto');
      document.getElementById('dash-caixa-hora').textContent = dataHora(estado.caixa.abertura);
    } else {
      avFechado.classList.remove('oculto'); avAberto.classList.add('oculto');
    }
    // buscar vendas do dia em background
    try {
      var r = await chamarGas({ acao: 'getVendasDia', perfil: u.perfil });
      if (r.ok) document.getElementById('dash-vendas-hoje').textContent = moeda(r.totalVendas) + ' hoje';
    } catch (_) {}
    try {
      var re = await chamarGas({ acao: 'getEstoque', perfil: u.perfil });
      if (re.ok) document.getElementById('dash-estoque-sub').textContent = re.produtos.length + ' produtos';
    } catch (_) {}
  }

  document.getElementById('btn-abrir-caixa').addEventListener('click', function () { abrirModal('modal-abrir-caixa'); });
  document.getElementById('btn-ir-pdv').addEventListener('click', function () { irPara('pdv'); });

  // expor para onclick inline no banner de validade
  window.irParaEstoque = function () { irPara('estoque'); };

  // ─────────────────────────────
  // CAIXA — ABRIR
  // ─────────────────────────────
  document.getElementById('btn-confirmar-abrir-caixa').addEventListener('click', async function () {
    var valorStr = document.getElementById('caixa-valor-abertura').value;
    var valor = parseFloat(valorStr) || 0;
    var btn = this;
    btn.disabled = true; btn.textContent = 'Abrindo...';
    try {
      var r = await chamarGas({
        acao: 'abrirCaixa',
        perfil: estado.usuario.perfil,
        operadorId: estado.usuario.id,
        operadorNome: estado.usuario.nome,
        valorAbertura: valor
      });
      if (r.ok) {
        estado.caixa = { id: r.caixaId, operadorId: estado.usuario.id, abertura: new Date().toISOString(), valorAbertura: valor };
        localStorage.setItem(CAIXA_KEY, JSON.stringify(estado.caixa));
        App.fecharModal('modal-abrir-caixa');
        mostrarToast('✅ Caixa aberto!');
        carregarDashboard();
      } else {
        mostrarToast('❌ ' + (r.erro || 'Erro ao abrir caixa.'));
      }
    } catch (ex) { mostrarToast('❌ ' + ex.message); }
    btn.disabled = false; btn.textContent = 'Abrir caixa';
  });

  // ─────────────────────────────
  // CAIXA — FECHAR (do header PDV)
  // ─────────────────────────────
  async function abrirFecharCaixa() {
    if (!estado.caixa) { mostrarToast('Nenhum caixa aberto.'); return; }
    // buscar resumo do caixa
    var totais = null;
    try {
      var r = await chamarGas({ acao: 'getRelatorio', perfil: estado.usuario.perfil, dataInicio: estado.caixa.abertura, dataFim: new Date().toISOString() });
      if (r.ok) totais = r;
    } catch (_) {}
    var resumo = document.getElementById('fechamento-resumo');
    resumo.innerHTML = '';
    if (totais) {
      var linhas = [
        ['Total de vendas', moeda(totais.totalVendas)],
        ['Dinheiro', moeda(totais.formasPagamento.dinheiro)],
        ['Cartão', moeda(totais.formasPagamento.cartao)],
        ['Pix', moeda(totais.formasPagamento.pix)],
        ['Fundo de abertura', moeda(estado.caixa.valorAbertura)],
        ['Esperado no caixa', moeda(totais.formasPagamento.dinheiro + estado.caixa.valorAbertura)]
      ];
      linhas.forEach(function (par) {
        var div = document.createElement('div');
        div.className = 'fechamento-linha';
        div.innerHTML = '<span>' + par[0] + '</span><strong>' + par[1] + '</strong>';
        resumo.appendChild(div);
      });
    }
    abrirModal('modal-fechar-caixa');
  }

  document.getElementById('btn-confirmar-fechar-caixa').addEventListener('click', async function () {
    var valorContado = parseFloat(document.getElementById('caixa-valor-contado').value) || 0;
    var obs = document.getElementById('caixa-observacao').value;
    var btn = this;
    btn.disabled = true; btn.textContent = 'Fechando...';
    try {
      var r = await chamarGas({
        acao: 'fecharCaixa',
        perfil: estado.usuario.perfil,
        caixaId: estado.caixa.id,
        valorContado: valorContado,
        observacao: obs
      });
      if (r.ok) {
        App.fecharModal('modal-fechar-caixa');
        exibirResultadoFechamento(r, valorContado);
        estado.caixa = null;
        localStorage.removeItem(CAIXA_KEY);
      } else {
        mostrarToast('❌ ' + (r.erro || 'Erro ao fechar caixa.'));
      }
    } catch (ex) { mostrarToast('❌ ' + ex.message); }
    btn.disabled = false; btn.textContent = 'Fechar caixa';
  });

  function exibirResultadoFechamento(r, valorContado) {
    var diferenca = r.diferenca || 0;
    var corDif = diferenca >= 0 ? 'resultado-diferenca-ok' : 'resultado-diferenca-erro';
    var sinalDif = diferenca >= 0 ? '+' : '';
    document.getElementById('fechamento-resultado-corpo').innerHTML =
      '<div class="fechamento-resumo">' +
        '<div class="fechamento-linha"><span>Total vendido</span><strong>' + moeda(r.totais.totalVendas) + '</strong></div>' +
        '<div class="fechamento-linha"><span>Dinheiro em vendas</span><strong>' + moeda(r.totais.dinheiro) + '</strong></div>' +
        '<div class="fechamento-linha"><span>Cartão</span><strong>' + moeda(r.totais.cartao) + '</strong></div>' +
        '<div class="fechamento-linha"><span>Pix</span><strong>' + moeda(r.totais.pix) + '</strong></div>' +
        '<div class="fechamento-linha"><span>Valor contado</span><strong>' + moeda(valorContado) + '</strong></div>' +
        '<div class="fechamento-linha"><span>Diferença</span><strong class="' + corDif + '">' + sinalDif + moeda(diferenca) + '</strong></div>' +
      '</div>' +
      '<p style="font-size:13px;color:var(--texto2);text-align:center">Caixa fechado com sucesso.</p>';
    abrirModal('modal-fechamento-resultado');
    carregarDashboard();
  }

  // ─────────────────────────────
  // PDV
  // ─────────────────────────────
  var _buscaTimer = null;

  function inicializarPdv() {
    if (!estado.caixa) {
      mostrarToast('⚠️ Abra um caixa antes de registrar vendas.', 4000);
      abrirModal('modal-abrir-caixa');
    }
    renderCarrinho();
  }

  document.getElementById('pdv-busca').addEventListener('input', function () {
    clearTimeout(_buscaTimer);
    var q = this.value.trim();
    if (!q) { document.getElementById('pdv-resultados').classList.add('oculto'); return; }
    _buscaTimer = setTimeout(function () { buscarProdutoPdv(q); }, 300);
  });

  document.getElementById('pdv-busca').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') {
      e.preventDefault();
      var q = this.value.trim();
      if (q) { clearTimeout(_buscaTimer); buscarProdutoPdv(q); }
    }
  });

  async function buscarProdutoPdv(q) {
    var area = document.getElementById('pdv-resultados');
    area.innerHTML = '<div class="carregando">Buscando...</div>';
    area.classList.remove('oculto');
    // buscar localmente primeiro (cache)
    var locais = filtrarProdutosCache(q);
    if (locais.length > 0) {
      renderResultadosPdv(locais, area);
      return;
    }
    // buscar no servidor
    try {
      var r = await chamarGas({ acao: 'buscarProduto', perfil: estado.usuario.perfil, q: q });
      if (r.ok) {
        // atualizar cache
        r.produtos.forEach(function (p) { upsertCache(p); });
        renderResultadosPdv(r.produtos, area);
      }
    } catch (_) { area.innerHTML = '<div class="carregando">Sem conexão.</div>'; }
  }

  function filtrarProdutosCache(q) {
    q = q.toLowerCase().trim();
    return estado.produtos.filter(function (p) {
      return p.codigoBarras === q || p.nome.toLowerCase().indexOf(q) >= 0;
    });
  }

  function upsertCache(prod) {
    var idx = estado.produtos.findIndex(function (p) { return p.id === prod.id; });
    if (idx >= 0) estado.produtos[idx] = prod; else estado.produtos.push(prod);
    localStorage.setItem(OFFLINE_PRODUTOS_KEY, JSON.stringify(estado.produtos));
  }

  function renderResultadosPdv(produtos, area) {
    if (!produtos.length) { area.innerHTML = '<div class="carregando">Produto não encontrado.</div>'; return; }
    area.innerHTML = '';
    produtos.forEach(function (p) {
      var div = document.createElement('div');
      div.className = 'prod-resultado-item';
      var estBaixo = p.estoque <= (p.estoqueMinimo || 0) && p.estoqueMinimo > 0;
      div.innerHTML =
        '<div class="prod-res-info">' +
          '<div class="prod-res-nome">' + esc(p.nome) + '</div>' +
          '<div class="prod-res-codigo">' + esc(p.codigoBarras || '') + ' · ' + esc(p.categoria || '') + '</div>' +
          '<div class="prod-res-estoque ' + (estBaixo ? 'prod-estoque-baixo' : '') + '">Estoque: ' + (p.estoque || 0) + ' ' + (p.unidade || 'un') + '</div>' +
        '</div>' +
        '<div class="prod-res-preco">' + moeda(p.precoVenda) + '</div>';
      div.addEventListener('click', function () {
        adicionarAoCarrinho(p);
        document.getElementById('pdv-busca').value = '';
        area.classList.add('oculto');
      });
      area.appendChild(div);
    });
  }

  // ─── SCANNER DE CÂMERA ───
  document.getElementById('btn-scanner').addEventListener('click', function () {
    var c = document.getElementById('scanner-container');
    if (!c.classList.contains('oculto')) {
      pararScanner();
    } else {
      iniciarScanner('scanner-reader', function (codigo) {
        pararScanner();
        document.getElementById('pdv-busca').value = codigo;
        buscarProdutoPdv(codigo);
      });
      c.classList.remove('oculto');
    }
  });
  document.getElementById('btn-fechar-scanner').addEventListener('click', pararScanner);

  function iniciarScanner(elementId, callback) {
    if (!window.Html5Qrcode) return;
    if (estado.scanner) pararScanner();
    estado.scanner = new Html5Qrcode(elementId);
    estado.scanner.start(
      { facingMode: 'environment' },
      { fps: 10, qrbox: { width: 250, height: 150 } },
      function (decoded) { callback(decoded); },
      function () {}
    ).catch(function (err) { mostrarToast('Câmera indisponível: ' + err); });
  }

  function pararScanner() {
    var c = document.getElementById('scanner-container');
    c.classList.add('oculto');
    if (estado.scanner) {
      estado.scanner.stop().catch(function () {});
      estado.scanner = null;
    }
  }

  // ─── CARRINHO ───
  function adicionarAoCarrinho(produto) {
    var existente = estado.carrinho.find(function (i) { return i.produtoId === produto.id; });
    if (existente) {
      existente.qtd += 1;
      existente.total = existente.qtd * existente.precoUnitario;
    } else {
      estado.carrinho.push({
        produtoId: produto.id,
        codigoBarras: produto.codigoBarras,
        nome: produto.nome,
        qtd: 1,
        precoUnitario: produto.precoVenda,
        total: produto.precoVenda,
        unidade: produto.unidade || 'un'
      });
    }
    renderCarrinho();
    mostrarToast('+ ' + produto.nome.split(' ').slice(0,3).join(' '));
  }

  function renderCarrinho() {
    var lista = document.getElementById('carrinho-lista');
    var n = estado.carrinho.length;
    document.getElementById('carrinho-count').textContent = n;
    if (!n) { lista.innerHTML = '<div class="carrinho-vazio">Nenhum item adicionado.</div>'; }
    else {
      lista.innerHTML = '';
      estado.carrinho.forEach(function (item, idx) {
        var div = document.createElement('div');
        div.className = 'carrinho-item';
        div.innerHTML =
          '<div>' +
            '<div class="ci-nome">' + esc(item.nome.length > 28 ? item.nome.substring(0,28)+'…' : item.nome) + '</div>' +
            '<div class="ci-preco-unit">' + moeda(item.precoUnitario) + '/' + esc(item.unidade || 'un') + '</div>' +
          '</div>' +
          '<div class="ci-qtd">' +
            '<button class="ci-btn-qtd ci-menos" data-idx="' + idx + '">−</button>' +
            '<span class="ci-qtd-valor">' + item.qtd + '</span>' +
            '<button class="ci-btn-qtd ci-mais" data-idx="' + idx + '">+</button>' +
          '</div>' +
          '<div>' +
            '<div class="ci-total">' + moeda(item.total) + '</div>' +
            '<button class="ci-remover" data-idx="' + idx + '" title="Remover">🗑</button>' +
          '</div>';
        lista.appendChild(div);
      });
      lista.querySelectorAll('.ci-mais').forEach(function (btn) {
        btn.addEventListener('click', function () { alterarQtd(+btn.dataset.idx, 1); });
      });
      lista.querySelectorAll('.ci-menos').forEach(function (btn) {
        btn.addEventListener('click', function () { alterarQtd(+btn.dataset.idx, -1); });
      });
      lista.querySelectorAll('.ci-remover').forEach(function (btn) {
        btn.addEventListener('click', function () { removerDoCarrinho(+btn.dataset.idx); });
      });
    }
    atualizarTotaisCarrinho();
  }

  function alterarQtd(idx, delta) {
    var item = estado.carrinho[idx];
    item.qtd = Math.max(1, item.qtd + delta);
    item.total = item.qtd * item.precoUnitario;
    renderCarrinho();
  }

  function removerDoCarrinho(idx) {
    estado.carrinho.splice(idx, 1);
    renderCarrinho();
  }

  function atualizarTotaisCarrinho() {
    var subtotal = estado.carrinho.reduce(function (s, i) { return s + i.total; }, 0);
    var total = Math.max(0, subtotal - estado.desconto);
    document.getElementById('carrinho-subtotal').textContent = moeda(subtotal);
    document.getElementById('carrinho-total').textContent = moeda(total);
    var linhaDesc = document.querySelector('.desconto-linha');
    if (estado.desconto > 0) {
      linhaDesc.classList.remove('oculto');
      document.getElementById('carrinho-desconto-valor').textContent = '-' + moeda(estado.desconto);
    } else {
      linhaDesc.classList.add('oculto');
    }
    document.getElementById('btn-pagar').disabled = estado.carrinho.length === 0;
  }

  document.getElementById('btn-limpar-carrinho').addEventListener('click', function () {
    if (!estado.carrinho.length) return;
    if (!confirm('Limpar o carrinho?')) return;
    estado.carrinho = [];
    estado.desconto = 0;
    renderCarrinho();
  });

  // ─── DESCONTO ───
  document.getElementById('btn-desconto').addEventListener('click', function () {
    var subtotal = estado.carrinho.reduce(function (s, i) { return s + i.total; }, 0);
    document.getElementById('desc-pct').value = '';
    document.getElementById('desc-valor').value = '';
    abrirModal('modal-desconto');
  });

  document.getElementById('btn-aplicar-desconto').addEventListener('click', function () {
    var subtotal = estado.carrinho.reduce(function (s, i) { return s + i.total; }, 0);
    var pct = parseFloat(document.getElementById('desc-pct').value) || 0;
    var val = parseFloat(document.getElementById('desc-valor').value) || 0;
    if (pct > 0) val = subtotal * (pct / 100);
    val = Math.min(val, subtotal);
    estado.desconto = val;
    atualizarTotaisCarrinho();
    App.fecharModal('modal-desconto');
    if (val > 0) mostrarToast('Desconto de ' + moeda(val) + ' aplicado.');
  });

  // ─── PAGAMENTO ───
  var _formaPagamento = '';

  document.getElementById('btn-pagar').addEventListener('click', function () {
    if (!estado.caixa) { mostrarToast('Abra o caixa antes.', 3000); return; }
    var total = Math.max(0, estado.carrinho.reduce(function (s, i) { return s + i.total; }, 0) - estado.desconto);
    document.getElementById('pag-total').textContent = moeda(total);
    document.getElementById('pag-recebido').value = '';
    document.getElementById('pag-troco').textContent = moeda(0);
    document.getElementById('pag-misto-dinheiro').value = '';
    document.getElementById('pag-misto-pix').value = '';
    document.getElementById('pag-misto-cartao').value = '';
    document.getElementById('pag-dinheiro-area').classList.add('oculto');
    document.getElementById('pag-misto-area').classList.add('oculto');
    document.querySelectorAll('.btn-forma').forEach(function (b) { b.classList.remove('selecionado'); });
    document.getElementById('btn-confirmar-venda').disabled = true;
    _formaPagamento = '';
    abrirModal('modal-pagamento');
  });

  document.querySelectorAll('.btn-forma').forEach(function (btn) {
    btn.addEventListener('click', function () {
      document.querySelectorAll('.btn-forma').forEach(function (b) { b.classList.remove('selecionado'); });
      btn.classList.add('selecionado');
      _formaPagamento = btn.dataset.forma;
      document.getElementById('pag-dinheiro-area').classList.toggle('oculto', _formaPagamento !== 'dinheiro');
      document.getElementById('pag-misto-area').classList.toggle('oculto', _formaPagamento !== 'misto');
      atualizarBotaoConfirmar();
    });
  });

  document.getElementById('pag-recebido').addEventListener('input', function () {
    var total = parseFloat(document.getElementById('pag-total').textContent.replace('R$ ', '').replace(',', '.')) || 0;
    var recebido = parseFloat(this.value) || 0;
    var troco = Math.max(0, recebido - total);
    document.getElementById('pag-troco').textContent = moeda(troco);
    atualizarBotaoConfirmar();
  });

  ['pag-misto-dinheiro', 'pag-misto-pix', 'pag-misto-cartao'].forEach(function (id) {
    document.getElementById(id).addEventListener('input', function () {
      var total = parseFloat(document.getElementById('pag-total').textContent.replace('R$ ', '').replace(',', '.')) || 0;
      var d = parseFloat(document.getElementById('pag-misto-dinheiro').value) || 0;
      var p = parseFloat(document.getElementById('pag-misto-pix').value) || 0;
      var c = parseFloat(document.getElementById('pag-misto-cartao').value) || 0;
      var soma = d + p + c;
      var dif = soma - total;
      var divDif = document.getElementById('pag-misto-diferenca');
      if (Math.abs(dif) < 0.01) {
        divDif.textContent = '✅ Valor correto';
        divDif.style.background = 'var(--verde-bg)'; divDif.style.color = '#15803d';
      } else if (dif > 0) {
        divDif.textContent = 'Excede em ' + moeda(dif) + ' — ajuste os valores';
        divDif.style.background = 'var(--amarelo-bg)'; divDif.style.color = '#92400e';
      } else {
        divDif.textContent = 'Faltam ' + moeda(-dif);
        divDif.style.background = 'var(--vermelho-bg)'; divDif.style.color = '#991b1b';
      }
      atualizarBotaoConfirmar();
    });
  });

  function atualizarBotaoConfirmar() {
    var total = parseFloat(document.getElementById('pag-total').textContent.replace('R$ ', '').replace(',', '.')) || 0;
    var ok = false;
    if (_formaPagamento === 'dinheiro') {
      ok = (parseFloat(document.getElementById('pag-recebido').value) || 0) >= total;
    } else if (_formaPagamento === 'misto') {
      var d = parseFloat(document.getElementById('pag-misto-dinheiro').value) || 0;
      var p = parseFloat(document.getElementById('pag-misto-pix').value) || 0;
      var c = parseFloat(document.getElementById('pag-misto-cartao').value) || 0;
      ok = Math.abs(d + p + c - total) < 0.01;
    } else if (_formaPagamento) {
      ok = true;
    }
    document.getElementById('btn-confirmar-venda').disabled = !ok;
  }

  document.getElementById('btn-confirmar-venda').addEventListener('click', async function () {
    var total = parseFloat(document.getElementById('pag-total').textContent.replace('R$ ', '').replace(',', '.')) || 0;
    var subtotal = estado.carrinho.reduce(function (s, i) { return s + i.total; }, 0);
    var pagamentos = {};
    if (_formaPagamento === 'dinheiro') {
      var recebido = parseFloat(document.getElementById('pag-recebido').value) || 0;
      pagamentos = { dinheiro: total };
    } else if (_formaPagamento === 'misto') {
      pagamentos = {
        dinheiro: parseFloat(document.getElementById('pag-misto-dinheiro').value) || 0,
        pix: parseFloat(document.getElementById('pag-misto-pix').value) || 0,
        cartao: parseFloat(document.getElementById('pag-misto-cartao').value) || 0
      };
    }
    var btn = this;
    btn.disabled = true; btn.textContent = 'Registrando...';
    try {
      var r = await chamarGas({
        acao: 'registrarVenda',
        perfil: estado.usuario.perfil,
        caixaId: estado.caixa.id,
        operadorId: estado.usuario.id,
        operadorNome: estado.usuario.nome,
        itens: estado.carrinho,
        total: total,
        desconto: estado.desconto,
        formaPagamento: _formaPagamento,
        pagamentos: pagamentos
      });
      if (r.ok) {
        App.fecharModal('modal-pagamento');
        var troco = _formaPagamento === 'dinheiro'
          ? Math.max(0, (parseFloat(document.getElementById('pag-recebido').value) || 0) - total)
          : 0;
        mostrarToast('✅ Venda registrada!' + (troco > 0 ? ' Troco: ' + moeda(troco) : ''), 4000);
        // salvar no cache local do dia (usado para relatório offline)
        _salvarVendaCache({
          hora: new Date().toISOString(),
          total: total, desconto: estado.desconto,
          formaPagamento: _formaPagamento, pagamentos: pagamentos,
          itens: estado.carrinho.map(function(i){ return { nome: i.nome, qtd: i.qtd, total: i.total }; })
        });
        estado.carrinho = [];
        estado.desconto = 0;
        renderCarrinho();
        if (r.offline) mostrarToast('⚠️ Offline: venda salva localmente.', 4000);
      } else {
        mostrarToast('❌ ' + (r.erro || 'Erro ao registrar venda.'));
      }
    } catch (ex) { mostrarToast('❌ ' + ex.message); }
    btn.disabled = false; btn.textContent = 'Confirmar venda';
  });

  // ─────────────────────────────
  // ESTOQUE
  // ─────────────────────────────
  var _produtosEstoque = [];

  async function carregarEstoque() {
    document.getElementById('tabela-estoque').innerHTML = '<div class="carregando">Carregando produtos...</div>';
    try {
      var r = await chamarGas({ acao: 'getEstoque', perfil: estado.usuario.perfil });
      if (!r.ok) { mostrarToast('❌ ' + r.erro); return; }
      _produtosEstoque = r.produtos;
      r.produtos.forEach(function (p) { upsertCache(p); });
      var categorias = [...new Set(r.produtos.map(function (p) { return p.categoria; }).filter(Boolean))];
      var sel = document.getElementById('estoque-categoria');
      sel.innerHTML = '<option value="">Todas as categorias</option>';
      categorias.forEach(function (c) {
        var o = document.createElement('option'); o.value = c; o.textContent = c; sel.appendChild(o);
      });
      // preencher datalist de categorias para o form de produto
      var dl = document.getElementById('categorias-lista');
      dl.innerHTML = '';
      categorias.forEach(function (c) { var o = document.createElement('option'); o.value = c; dl.appendChild(o); });
      var baixo = r.produtos.filter(function (p) { return p.alertaBaixo; });
      var aviso = document.getElementById('estoque-alerta');
      if (baixo.length) {
        aviso.classList.remove('oculto');
        document.getElementById('estoque-alerta-txt').textContent = '⚠️ ' + baixo.length + ' produto(s) com estoque baixo.';
      } else { aviso.classList.add('oculto'); }
      renderTabelaEstoque(r.produtos);
    } catch (ex) { mostrarToast('❌ ' + ex.message); }
  }

  function renderTabelaEstoque(produtos) {
    var div = document.getElementById('tabela-estoque');
    if (!produtos.length) { div.innerHTML = '<div class="carregando">Nenhum produto cadastrado.</div>'; return; }
    var hoje = new Date(); hoje.setHours(0,0,0,0);
    var html = '<table><thead><tr><th>Produto</th><th>Código</th><th>Categoria</th><th>Estoque</th><th>Validade</th><th>Preço venda</th><th>Ações</th></tr></thead><tbody>';
    produtos.forEach(function (p) {
      var alerta = p.alertaBaixo ? ' <span class="tag-baixo">Baixo</span>' : '';
      var validadeHtml = '—';
      if (p.dataValidade) {
        var dv = new Date(p.dataValidade); dv.setHours(0,0,0,0);
        var dias = Math.ceil((dv - hoje) / 86400000);
        var dvFmt = p.dataValidade.split('-').reverse().join('/');
        if (dias < 0) validadeHtml = '<span class="tag-vencido">⚠ ' + dvFmt + '</span>';
        else if (dias <= 15) validadeHtml = '<span class="tag-vencendo">' + dvFmt + ' (' + dias + 'd)</span>';
        else validadeHtml = dvFmt;
      }
      html += '<tr>' +
        '<td><strong>' + esc(p.nome) + '</strong></td>' +
        '<td><code>' + esc(p.codigoBarras || '—') + '</code></td>' +
        '<td>' + esc(p.categoria || '—') + '</td>' +
        '<td>' + p.estoque + ' ' + (p.unidade || 'un') + alerta + '</td>' +
        '<td>' + validadeHtml + '</td>' +
        '<td>' + moeda(p.precoVenda) + '</td>' +
        '<td><button class="btn-secundario btn-sm btn-editar-prod" data-id="' + esc(p.id) + '">Editar</button></td>' +
        '</tr>';
    });
    html += '</tbody></table>';
    div.innerHTML = html;
    div.querySelectorAll('.btn-editar-prod').forEach(function (btn) {
      btn.addEventListener('click', function () { abrirModalProduto(btn.dataset.id); });
    });
  }

  // ─── Alertas de validade no login ───
  async function verificarAlertasValidade() {
    var perfil = estado.usuario ? estado.usuario.perfil : '';
    if (!['admin','gerente','repositor'].includes(perfil)) return;
    try {
      var r = await chamarGas({ acao: 'getProdutosVencendo', perfil: perfil });
      if (!r.ok) return;
      var total = (r.vencidos || []).length + (r.vencendo || []).length;
      if (!total) return;
      var msgs = [];
      if (r.vencidos.length)  msgs.push(r.vencidos.length + ' VENCIDO(S)');
      if (r.vencendo.length) msgs.push(r.vencendo.length + ' vencendo em até ' + r.diasAlerta + ' dias');
      var txt = '🗓️ Validade: ' + msgs.join(' · ') + ' — veja Estoque.';
      mostrarToast(txt, 8000);
      var banner = document.getElementById('aviso-validade');
      if (banner) {
        banner.textContent = txt;
        banner.classList.remove('oculto');
      }
    } catch (_) {}
  }

  document.getElementById('estoque-filtro').addEventListener('input', filtrarEstoque);
  document.getElementById('estoque-categoria').addEventListener('change', filtrarEstoque);

  function filtrarEstoque() {
    var q = document.getElementById('estoque-filtro').value.toLowerCase();
    var cat = document.getElementById('estoque-categoria').value;
    var filtrado = _produtosEstoque.filter(function (p) {
      return (!q || p.nome.toLowerCase().includes(q) || (p.codigoBarras || '').includes(q)) &&
             (!cat || p.categoria === cat);
    });
    renderTabelaEstoque(filtrado);
  }

  // ─────────────────────────────
  // MODAL PRODUTO
  // ─────────────────────────────
  document.getElementById('btn-novo-produto').addEventListener('click', function () { abrirModalProduto(null); });

  function abrirModalProduto(id) {
    document.getElementById('modal-produto-titulo').textContent = id ? 'Editar Produto' : 'Novo Produto';
    document.getElementById('prod-id').value = id || '';
    document.getElementById('prod-nome').value = '';
    document.getElementById('prod-barcode').value = '';
    document.getElementById('prod-categoria').value = '';
    document.getElementById('prod-unidade').value = 'un';
    document.getElementById('prod-preco-venda').value = '';
    document.getElementById('prod-preco-custo').value = '';
    document.getElementById('prod-estoque-min').value = '';
    document.getElementById('prod-validade').value = '';
    document.getElementById('prod-erro').classList.add('oculto');
    if (id) {
      var p = _produtosEstoque.find(function (x) { return x.id === id; });
      if (p) {
        document.getElementById('prod-nome').value = p.nome;
        document.getElementById('prod-barcode').value = p.codigoBarras || '';
        document.getElementById('prod-categoria').value = p.categoria || '';
        document.getElementById('prod-unidade').value = p.unidade || 'un';
        document.getElementById('prod-preco-venda').value = p.precoVenda;
        document.getElementById('prod-preco-custo').value = p.precoCusto || '';
        document.getElementById('prod-estoque-min').value = p.estoqueMinimo || '';
        document.getElementById('prod-validade').value = p.dataValidade || '';
      }
    }
    abrirModal('modal-produto');
  }

  document.getElementById('btn-salvar-produto').addEventListener('click', async function () {
    var nome = document.getElementById('prod-nome').value.trim();
    var preco = document.getElementById('prod-preco-venda').value;
    var erro = document.getElementById('prod-erro');
    if (!nome) { erro.textContent = 'O nome é obrigatório.'; erro.classList.remove('oculto'); return; }
    if (!preco) { erro.textContent = 'O preço de venda é obrigatório.'; erro.classList.remove('oculto'); return; }
    erro.classList.add('oculto');
    var btn = this;
    btn.disabled = true; btn.textContent = 'Salvando...';
    try {
      var r = await chamarGas({
        acao: 'salvarProduto',
        perfil: estado.usuario.perfil,
        id: document.getElementById('prod-id').value || undefined,
        nome: nome,
        codigoBarras: document.getElementById('prod-barcode').value.trim(),
        categoria: document.getElementById('prod-categoria').value.trim(),
        unidade: document.getElementById('prod-unidade').value,
        precoVenda: preco,
        precoCusto: document.getElementById('prod-preco-custo').value,
        estoqueMinimo: document.getElementById('prod-estoque-min').value,
        dataValidade: document.getElementById('prod-validade').value || ''
      });
      if (r.ok) {
        App.fecharModal('modal-produto');
        mostrarToast('✅ Produto salvo!');
        carregarEstoque();
      } else {
        erro.textContent = r.erro || 'Erro ao salvar.';
        erro.classList.remove('oculto');
      }
    } catch (ex) { erro.textContent = ex.message; erro.classList.remove('oculto'); }
    btn.disabled = false; btn.textContent = 'Salvar produto';
  });

  // scanner para produto
  document.getElementById('btn-scanner-prod').addEventListener('click', function () {
    iniciarScanner('scanner-reader', function (codigo) {
      pararScanner();
      document.getElementById('prod-barcode').value = codigo;
      App.fecharModal('modal-produto'); // reabre
      setTimeout(function () { abrirModal('modal-produto'); }, 50);
    });
    abrirModal('modal-produto');
  });

  // ─────────────────────────────
  // RELATÓRIOS
  // ─────────────────────────────
  function inicializarRelatorios() {
    var hoje = hojeISO();
    document.getElementById('rel-data-inicio').value = hoje;
    document.getElementById('rel-data-fim').value = hoje;
  }

  document.getElementById('btn-gerar-relatorio').addEventListener('click', async function () {
    var di = document.getElementById('rel-data-inicio').value;
    var df = document.getElementById('rel-data-fim').value;
    if (!di || !df) { mostrarToast('Selecione as datas.'); return; }
    var btn = this;
    btn.disabled = true; btn.textContent = 'Gerando...';
    try {
      var r = await chamarGas({ acao: 'getRelatorio', perfil: estado.usuario.perfil, dataInicio: di + 'T00:00:00', dataFim: df + 'T23:59:59' });
      if (r.ok) {
        document.getElementById('rel-total').textContent = moeda(r.totalVendas);
        document.getElementById('rel-num-vendas').textContent = r.numVendas;
        document.getElementById('rel-ticket').textContent = moeda(r.ticketMedio);
        document.getElementById('rel-dinheiro').textContent = moeda(r.formasPagamento.dinheiro);
        document.getElementById('rel-cartao').textContent = moeda(r.formasPagamento.cartao);
        document.getElementById('rel-pix').textContent = moeda(r.formasPagamento.pix);
        var topEl = document.getElementById('rel-top-lista');
        topEl.innerHTML = '';
        (r.topProdutos || []).forEach(function (p, i) {
          topEl.innerHTML += '<div class="rel-top-item"><span class="rel-top-pos">' + (i+1) + '</span><span class="rel-top-nome">' + esc(p.nome) + '</span><span class="rel-top-qtd">' + p.qtd + 'x</span><strong class="rel-top-total">' + moeda(p.total) + '</strong></div>';
        });
        document.getElementById('relatorio-resultado').classList.remove('oculto');
      } else { mostrarToast('❌ ' + r.erro); }
    } catch (ex) { mostrarToast('❌ ' + ex.message); }
    btn.disabled = false; btn.textContent = 'Gerar';
  });

  // ─────────────────────────────
  // USUÁRIOS
  // ─────────────────────────────
  var _usuarios = [];
  async function carregarUsuarios() {
    document.getElementById('tabela-usuarios').innerHTML = '<div class="carregando">Carregando...</div>';
    try {
      var r = await chamarGas({ acao: 'getUsuarios', perfil: estado.usuario.perfil });
      if (!r.ok) { mostrarToast('❌ ' + r.erro); return; }
      _usuarios = r.usuarios;
      var html = '<table><thead><tr><th>Nome</th><th>E-mail</th><th>Perfil</th><th>Status</th><th>Ações</th></tr></thead><tbody>';
      r.usuarios.forEach(function (u) {
        html += '<tr>' +
          '<td><strong>' + esc(u.nome) + '</strong></td>' +
          '<td>' + esc(u.email) + '</td>' +
          '<td><span class="badge-perfil badge-' + u.perfil + '">' + u.perfil + '</span></td>' +
          '<td>' + (u.ativo ? '✅ Ativo' : '⛔ Inativo') + '</td>' +
          '<td><button class="btn-secundario btn-sm btn-editar-usr" data-id="' + esc(u.id) + '">Editar</button></td>' +
          '</tr>';
      });
      html += '</tbody></table>';
      document.getElementById('tabela-usuarios').innerHTML = html;
      document.querySelectorAll('.btn-editar-usr').forEach(function (btn) {
        btn.addEventListener('click', function () { abrirModalUsuario(btn.dataset.id); });
      });
    } catch (ex) { mostrarToast('❌ ' + ex.message); }
  }

  document.getElementById('btn-novo-usuario').addEventListener('click', function () { abrirModalUsuario(null); });

  function abrirModalUsuario(id) {
    document.getElementById('modal-usuario-titulo').textContent = id ? 'Editar Usuário' : 'Novo Usuário';
    document.getElementById('usr-id').value = id || '';
    ['usr-nome','usr-email','usr-pin'].forEach(function (f) { document.getElementById(f).value = ''; });
    document.getElementById('usr-perfil').value = 'caixa';
    document.getElementById('usr-erro').classList.add('oculto');
    if (id) {
      var u = _usuarios.find(function (x) { return x.id === id; });
      if (u) {
        document.getElementById('usr-nome').value = u.nome;
        document.getElementById('usr-email').value = u.email;
        document.getElementById('usr-perfil').value = u.perfil;
      }
    }
    abrirModal('modal-usuario');
  }

  document.getElementById('btn-salvar-usuario').addEventListener('click', async function () {
    var nome = document.getElementById('usr-nome').value.trim();
    var email = document.getElementById('usr-email').value.trim();
    var pin = document.getElementById('usr-pin').value.trim();
    var perfil = document.getElementById('usr-perfil').value;
    var id = document.getElementById('usr-id').value;
    var erro = document.getElementById('usr-erro');
    if (!nome || !email || (!id && !pin)) { erro.textContent = 'Preencha todos os campos obrigatórios.'; erro.classList.remove('oculto'); return; }
    erro.classList.add('oculto');
    var btn = this;
    btn.disabled = true; btn.textContent = 'Salvando...';
    try {
      var r = await chamarGas({ acao: 'salvarUsuario', perfil: estado.usuario.perfil, id: id || undefined, nome: nome, email: email, pin: pin, perfil: perfil, ativo: true });
      if (r.ok) {
        App.fecharModal('modal-usuario');
        mostrarToast('✅ Usuário salvo!');
        carregarUsuarios();
      } else {
        erro.textContent = r.erro || 'Erro ao salvar.';
        erro.classList.remove('oculto');
      }
    } catch (ex) { erro.textContent = ex.message; erro.classList.remove('oculto'); }
    btn.disabled = false; btn.textContent = 'Salvar';
  });

  // ─────────────────────────────
  // CONFIGURAÇÕES
  // ─────────────────────────────
  function carregarConfiguracoes() {
    var cfg = JSON.parse(localStorage.getItem(CFG_KEY) || '{}');
    document.getElementById('cfg-url-gas').value           = cfg.urlGas            || '';
    document.getElementById('cfg-token').value             = cfg.token             || '';
    document.getElementById('cfg-nome-loja').value         = cfg.nomeLoja          || '';
    document.getElementById('cfg-cnpj').value              = cfg.cnpj              || '';
    document.getElementById('cfg-telefone').value          = cfg.telefone          || '';
    document.getElementById('cfg-endereco').value          = cfg.endereco          || '';
    document.getElementById('cfg-horario-fechamento').value = cfg.horarioFechamento || '23:00';
  }

  document.getElementById('btn-salvar-config').addEventListener('click', function () {
    var cfg = {
      urlGas:             document.getElementById('cfg-url-gas').value.trim(),
      token:              document.getElementById('cfg-token').value.trim(),
      nomeLoja:           document.getElementById('cfg-nome-loja').value.trim(),
      cnpj:               document.getElementById('cfg-cnpj').value.trim(),
      telefone:           document.getElementById('cfg-telefone').value.trim(),
      endereco:           document.getElementById('cfg-endereco').value.trim(),
      horarioFechamento:  document.getElementById('cfg-horario-fechamento').value || '23:00'
    };
    localStorage.setItem(CFG_KEY, JSON.stringify(cfg));
    estado.urlGas  = cfg.urlGas;
    estado.token   = cfg.token;
    estado.nomeLoja = cfg.nomeLoja || 'I.Merca';
    _abrirIDB().then(function () {
      _idbSet('urlGas', cfg.urlGas);
      _idbSet('token',  cfg.token);
    }).catch(function () {});
    document.getElementById('cfg-msg').classList.remove('oculto');
    setTimeout(function () { document.getElementById('cfg-msg').classList.add('oculto'); }, 3000);
    mostrarToast('✅ Configurações salvas!');
  });

  // ─────────────────────────────
  // PERMISSÕES (cliente)
  // ─────────────────────────────
  function temPermissao(permissao) {
    var u = estado.usuario;
    if (!u) return false;
    if (u.perfil === 'admin') return true;
    if (!Array.isArray(u.permissoes)) return false;
    return u.permissoes.indexOf(permissao) >= 0;
  }

  // ─────────────────────────────
  // SYNC PERIÓDICO + ONLINE
  // ─────────────────────────────
  var _syncTimer = null;

  function iniciarSyncPeriodico() {
    if (_syncTimer) clearInterval(_syncTimer);
    _syncTimer = setInterval(async function () {
      if (!navigator.onLine || !estado.urlGas) return;
      await sincronizarFila();
      // verificar horário de fechamento a cada ciclo (sem prompt — automático)
      await verificarFechamentoPendente(false);
    }, SYNC_INTERVALO_MS);
  }

  window.addEventListener('online', async function () {
    if (!estado.urlGas) return;
    await sincronizarFila();
    mostrarToast('🌐 Conexão restaurada. Dados sincronizados.');
    // verificar fechamento pendente ao reconectar também
    await verificarFechamentoPendente(false);
  });

  // ─────────────────────────────
  // FECHAMENTO AUTOMÁTICO / PENDENTE
  // ─────────────────────────────

  function _hojeStr() { return new Date().toISOString().split('T')[0]; }

  function _horaAtualStr() {
    var n = new Date();
    return (n.getHours().toString().padStart(2,'0')) + ':' + (n.getMinutes().toString().padStart(2,'0'));
  }

  function _marcarFechamento(data) {
    localStorage.setItem(ULTIMO_FECHAMENTO_KEY, JSON.stringify({ data: data }));
  }

  function _ultimoFechamento() {
    return JSON.parse(localStorage.getItem(ULTIMO_FECHAMENTO_KEY) || 'null');
  }

  function _horarioFechamentoConfigurado() {
    var cfg = JSON.parse(localStorage.getItem(CFG_KEY) || '{}');
    return cfg.horarioFechamento || '23:00'; // padrão
  }

  async function _executarFechamentoAutomatico(data) {
    mostrarToast('⏳ Fechando automaticamente o dia ' + _fmtData(data) + '...');
    try {
      var r = await chamarGas({
        acao: 'fecharDia', data: data,
        usuarioId: estado.usuario.id, usuarioNome: estado.usuario.nome,
        automatico: true
      });
      if (r.ok) {
        _marcarFechamento(data);
        mostrarToast('✅ Fechamento do dia ' + _fmtData(data) + ' gerado e salvo no Drive.');
        // abrir relatório em nova aba se tiver URL do Drive
        if (r.urlDrive && !r.urlDrive.startsWith('Erro')) {
          setTimeout(function() {
            if (confirm('Fechamento do dia ' + _fmtData(data) + ' concluído!\nAbrir relatório no Drive?')) {
              window.open(r.urlDrive, '_blank');
            }
          }, 500);
        }
        return true;
      } else {
        mostrarToast('⚠️ Falha no fechamento: ' + (r.erro || 'Erro desconhecido'));
        return false;
      }
    } catch (e) {
      mostrarToast('⚠️ Falha no fechamento automático: ' + e.message);
      return false;
    }
  }

  async function verificarFechamentoPendente(mostrarPrompt) {
    if (!estado.usuario || !estado.urlGas) return;
    var hoje = _hojeStr();
    var ult = _ultimoFechamento();
    var dataAnterior = ult ? ult.data : null;

    // dia anterior sem fechamento — fechar automaticamente (prioridade máxima)
    if (dataAnterior && dataAnterior < hoje) {
      await _executarFechamentoAutomatico(dataAnterior);
      return;
    }

    // mesmo dia: verificar se passou o horário configurado sem fechamento
    var horarioConfig = _horarioFechamentoConfigurado();
    var horarioAtual = _horaAtualStr();
    var jaFechouHoje = dataAnterior === hoje;

    if (!jaFechouHoje && horarioAtual >= horarioConfig && (estado.usuario.perfil === 'admin' || temPermissao('fechar_dia'))) {
      // horário configurado passou e ainda não houve fechamento hoje
      if (mostrarPrompt) {
        _mostrarModalFechamento(hoje, false);
      } else {
        // chamado pelo reconectar/ciclo — fechar automaticamente
        await _executarFechamentoAutomatico(hoje);
      }
    }
  }

  function _fmtData(d) {
    if (!d) return '';
    var p = d.split('-');
    return p[2] + '/' + p[1] + '/' + p[0];
  }

  function _mostrarModalFechamento(data, automatico) {
    var modal = document.getElementById('modal-fechamento');
    if (!modal) return;
    document.getElementById('fech-data-label').textContent = _fmtData(data);
    document.getElementById('fech-resultado').classList.add('oculto');
    document.getElementById('fech-footer').style.display = 'flex';
    modal.classList.remove('oculto');
    modal.dataset.data = data;
    modal.dataset.automatico = automatico ? '1' : '0';
  }

  // ─── Event listeners do modal de fechamento ───

  document.getElementById('btn-fechar-dia').addEventListener('click', function () {
    _mostrarModalFechamento(_hojeStr(), false);
  });

  document.getElementById('btn-fech-cancelar').addEventListener('click', function () {
    document.getElementById('modal-fechamento').classList.add('oculto');
  });

  document.getElementById('btn-fech-adiar').addEventListener('click', function () {
    document.getElementById('modal-fechamento').classList.add('oculto');
    mostrarToast('⏰ Fechamento adiado. Lembrando no próximo acesso.');
  });

  document.getElementById('btn-fech-gerar').addEventListener('click', async function () {
    var modal = document.getElementById('modal-fechamento');
    var data = modal.dataset.data;
    var btn = this;
    btn.disabled = true;
    btn.textContent = '⏳ Gerando...';
    document.getElementById('fech-footer').style.display = 'none';

    var res = document.getElementById('fech-resultado');
    res.classList.remove('oculto');
    res.style.cssText = 'padding:10px;border-radius:8px;';

    try {
      var r = await chamarGas({
        acao: 'fecharDia', data: data,
        usuarioId: estado.usuario.id, usuarioNome: estado.usuario.nome,
        automatico: false
      });
      if (r.ok) {
        _marcarFechamento(data);
        _limparVendasCache(data); // cache local já não é mais necessário após salvar no Drive
        res.style.background = '#f0fdf4';
        res.style.color = '#166534';
        var linkDrive = r.urlDrive && !r.urlDrive.startsWith('Erro')
          ? ' <a href="' + esc(r.urlDrive) + '" target="_blank" style="color:#15803d">📂 Abrir no Drive</a>' : '';
        res.innerHTML = '✅ Fechamento do dia ' + esc(_fmtData(data)) + ' gerado com sucesso!' + linkDrive;
        // oferecer abrir o relatório como HTML separado
        if (r.html) {
          var blob = new Blob([r.html], { type: 'text/html' });
          var url = URL.createObjectURL(blob);
          res.innerHTML += '<br><a href="' + url + '" target="_blank" style="color:#15803d">🖨️ Abrir para imprimir</a>'
            + ' &nbsp; <a href="' + url + '" download="Fechamento_' + data + '.html" style="color:#15803d">⬇️ Baixar HTML</a>';
        }
      } else {
        res.style.background = '#fef2f2'; res.style.color = '#991b1b';
        res.textContent = '❌ Erro: ' + (r.erro || 'Falha ao gerar.');
        document.getElementById('fech-footer').style.display = 'flex';
      }
    } catch (e) {
      // sem internet — gerar relatório a partir do cache local do dia
      var vendas = _lerVendasCache(data);
      if (vendas.length > 0) {
        var htmlLocal = _gerarRelatorioLocalHTML(data, vendas);
        var blob = new Blob([htmlLocal], { type: 'text/html' });
        var blobUrl = URL.createObjectURL(blob);
        _marcarFechamento(data);
        // enfileirar para sincronizar com Drive quando voltar internet
        enfileirarOffline({ acao: 'fecharDia', data: data,
          usuarioId: estado.usuario.id, usuarioNome: estado.usuario.nome, automatico: false });
        res.style.background = '#1a1f10'; res.style.color = '#a3e635';
        res.innerHTML = '📴 Sem internet — relatório gerado localmente.'
          + '<br><a href="' + blobUrl + '" target="_blank" style="color:#86efac">🖨️ Abrir para imprimir</a>'
          + ' &nbsp; <a href="' + blobUrl + '" download="Fechamento_' + data + '.html" style="color:#86efac">⬇️ Baixar HTML</a>'
          + '<br><small style="color:#6b7280">Quando a internet retornar, será sincronizado com o Drive automaticamente.</small>';
      } else {
        res.style.background = '#fef2f2'; res.style.color = '#991b1b';
        res.textContent = '❌ Sem conexão e sem vendas em cache para este dia. Tente quando a internet retornar.';
        document.getElementById('fech-footer').style.display = 'flex';
      }
    }
    btn.disabled = false;
    btn.textContent = '📋 Gerar e salvar';
  });

  // ─────────────────────────────
  // CACHE LOCAL DE VENDAS (relatório offline)
  // ─────────────────────────────

  function _salvarVendaCache(venda) {
    var key = VENDAS_CACHE_PREFIX + hojeISO();
    var lista = JSON.parse(localStorage.getItem(key) || '[]');
    lista.push(venda);
    localStorage.setItem(key, JSON.stringify(lista));
  }

  function _lerVendasCache(data) {
    return JSON.parse(localStorage.getItem(VENDAS_CACHE_PREFIX + data) || '[]');
  }

  function _limparVendasCache(data) {
    localStorage.removeItem(VENDAS_CACHE_PREFIX + data);
  }

  function _gerarRelatorioLocalHTML(data, vendas) {
    var totalGeral = vendas.reduce(function(s,v){ return s + v.total; }, 0);
    var totFp = { dinheiro: 0, pix: 0, cartao: 0, misto: 0 };
    vendas.forEach(function(v) {
      if (v.formaPagamento === 'misto') {
        totFp.dinheiro += (v.pagamentos && v.pagamentos.dinheiro) || 0;
        totFp.pix      += (v.pagamentos && v.pagamentos.pix)      || 0;
        totFp.cartao   += (v.pagamentos && v.pagamentos.cartao)    || 0;
      } else if (totFp[v.formaPagamento] !== undefined) {
        totFp[v.formaPagamento] += v.total;
      }
    });
    // top produtos
    var prodMap = {};
    vendas.forEach(function(v){ (v.itens||[]).forEach(function(it){
      if (!prodMap[it.nome]) prodMap[it.nome] = { nome: it.nome, qtd: 0, total: 0 };
      prodMap[it.nome].qtd   += it.qtd;
      prodMap[it.nome].total += it.total;
    }); });
    var top = Object.values(prodMap).sort(function(a,b){ return b.total - a.total; }).slice(0, 10);
    var fmtMoeda = function(v){ return 'R$ ' + (v||0).toFixed(2).replace('.',','); };
    var fmtData  = function(d){ var p=d.split('-'); return p[2]+'/'+p[1]+'/'+p[0]; };
    var linhas = vendas.map(function(v,i){
      var h = v.hora ? new Date(v.hora).toLocaleTimeString('pt-BR',{hour:'2-digit',minute:'2-digit'}) : '';
      return '<tr><td>'+(i+1)+'</td><td>'+h+'</td><td>'+fmtMoeda(v.total)+'</td><td>'+(v.formaPagamento||'—')+'</td></tr>';
    }).join('');
    var topLinhas = top.map(function(p,i){
      return '<tr><td>'+(i+1)+'</td><td>'+p.nome+'</td><td>'+p.qtd+'x</td><td>'+fmtMoeda(p.total)+'</td></tr>';
    }).join('');
    var nomeLoja = estado.nomeLoja || 'I.Merca';
    var operador = estado.usuario ? estado.usuario.nome : '—';
    return '<!DOCTYPE html><html lang="pt-BR"><head><meta charset="UTF-8"><title>Fechamento '+fmtData(data)+'</title>'
      +'<style>body{font-family:sans-serif;background:#0a0f0d;color:#d4e8d8;padding:20px;}'
      +'h1,h2{color:#2ea851;}table{width:100%;border-collapse:collapse;margin-bottom:20px;}'
      +'th,td{padding:8px 12px;border:1px solid #1e3024;text-align:left;}th{background:#111a13;}'
      +'.total{font-size:24px;color:#2ea851;font-weight:bold;}'
      +'.aviso{background:#1a1a0a;border:1px solid #f5a623;color:#f5a623;padding:10px 16px;border-radius:8px;margin-bottom:20px;}'
      +'</style></head><body>'
      +'<div class="aviso">⚠️ Relatório gerado <strong>localmente</strong> (offline). Dados baseados no cache deste dispositivo.<br>'
      +'Quando a internet retornar, o fechamento será sincronizado automaticamente com o Drive.</div>'
      +'<h1>📋 Fechamento do Dia — '+fmtData(data)+'</h1>'
      +'<p>Loja: <strong>'+nomeLoja+'</strong> &nbsp;|&nbsp; Operador: <strong>'+operador+'</strong></p>'
      +'<p>Gerado em: '+new Date().toLocaleString('pt-BR')+'</p><hr style="border-color:#1e3024;margin:16px 0">'
      +'<p class="total">Total do dia: '+fmtMoeda(totalGeral)+'</p>'
      +'<p>Nº de vendas: <strong>'+vendas.length+'</strong></p>'
      +'<h2>💳 Por forma de pagamento</h2>'
      +'<table><tr><th>Forma</th><th>Total</th></tr>'
      +'<tr><td>💵 Dinheiro</td><td>'+fmtMoeda(totFp.dinheiro)+'</td></tr>'
      +'<tr><td>📱 Pix</td><td>'+fmtMoeda(totFp.pix)+'</td></tr>'
      +'<tr><td>💳 Cartão</td><td>'+fmtMoeda(totFp.cartao)+'</td></tr>'
      +'</table>'
      +'<h2>🏆 Top 10 Produtos</h2><table><tr><th>#</th><th>Produto</th><th>Qtd</th><th>Total</th></tr>'+topLinhas+'</table>'
      +'<h2>📄 Vendas do dia</h2><table><tr><th>#</th><th>Hora</th><th>Total</th><th>Pagamento</th></tr>'+linhas+'</table>'
      +'</body></html>';
  }

  // ─────────────────────────────
  // UTILITÁRIOS
  // ─────────────────────────────
  function esc(str) {
    return String(str || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  }

  // ─────────────────────────────
  // INICIALIZAÇÃO
  // ─────────────────────────────
  function init() {
    carregarConfigLocal();
    // restaurar produtos do cache offline
    var prodCache = JSON.parse(localStorage.getItem(OFFLINE_PRODUTOS_KEY) || '[]');
    if (prodCache.length) estado.produtos = prodCache;
    // verificar sessão salva
    var sessao = JSON.parse(localStorage.getItem(SESSAO_KEY) || 'null');
    if (sessao && estado.urlGas) {
      estado.usuario = sessao;
      inicializarShell();
    }
    // migrar fila do localStorage → IDB (uma vez)
    _migrarFilaLocalStorage().catch(function () {});
    // persistir urlGas/token no IDB para o Service Worker usar
    if (estado.urlGas) {
      _abrirIDB().then(function () {
        _idbSet('urlGas', estado.urlGas);
        if (estado.token) _idbSet('token', estado.token);
      }).catch(function () {});
    }
    // registrar Service Worker (Fase 1.5)
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('./sw.js').then(function (reg) {
        // escutar mensagens do SW (sync_concluido)
        navigator.serviceWorker.addEventListener('message', function (e) {
          if (e.data && e.data.tipo === 'sync_concluido') {
            mostrarToast('✅ Sincronização em segundo plano: ' + e.data.enviados + ' operações enviadas.');
            _idbCount('queue').then(function (n) { _atualizarIndicadorSync(n); }).catch(function () {});
          }
        });
      }).catch(function () {});
    }
  }

  init();
})();
