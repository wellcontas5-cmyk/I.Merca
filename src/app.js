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
      if (['registrarVenda', 'salvarProduto', 'salvarUsuario', 'registrarRecebimento'].includes(params.acao)) {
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
      relatorios: 'Relatórios', usuarios: 'Usuários', configuracoes: 'Configurações',
      recebimento: 'Recebimento', rodizio: 'Rodízio'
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
      case 'recebimento': carregarRecebimento(); break;
      case 'rodizio':     carregarRodizio(); break;
      case 'clientes':       carregarClientes(); break;
      case 'receber-fiado':  carregarDevedores(); break;
      case 'inventario':     carregarInventario(); break;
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
      // Bypass de PIN só quando o aparelho está REALMENTE offline (navigator.onLine
      // === false) — "admin resolvendo problema" sem internet nenhuma. Qualquer
      // outra falha de rede (timeout, CORS, servidor fora do ar com internet
      // presente) cai aqui também antes dessa checagem existir, e abria o painel
      // sem validar o PIN — bastava derrubar/atrasar a requisição pra pular a
      // verificação. Corrigido em 2026-12-25.
      if (!navigator.onLine) {
        _abrirPainelConfigLogin();
      } else {
        erroEl.textContent = 'Não foi possível verificar o PIN agora. Tente de novo.';
        erroEl.style.display = 'block';
      }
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
      if (r.ok) {
        document.getElementById('dash-vendas-hoje').textContent = moeda(r.totalVendas) + ' hoje';
        // KPIs (admin/gerente)
        var kpisEl = document.getElementById('dash-kpis');
        if (kpisEl && r.numVendas > 0) {
          var ticket = r.numVendas > 0 ? r.totalVendas / r.numVendas : 0;
          document.getElementById('dash-ticket-medio').textContent = moeda(ticket);
          document.getElementById('dash-kpi-dinheiro').textContent = moeda(r.formasPagamento ? r.formasPagamento.dinheiro : 0);
          document.getElementById('dash-kpi-cartao').textContent = moeda(r.formasPagamento ? r.formasPagamento.cartao : 0);
          document.getElementById('dash-kpi-pix').textContent = moeda(r.formasPagamento ? r.formasPagamento.pix : 0);
          kpisEl.classList.remove('oculto');
        }
      }
    } catch (_) {}
    try {
      var re = await chamarGas({ acao: 'getEstoque', perfil: u.perfil });
      if (re.ok) document.getElementById('dash-estoque-sub').textContent = re.produtos.length + ' produtos';
    } catch (_) {}
    // resumo de rodízio no tile (apenas admin/gerente/repositor)
    var perfilAtual = u.perfil;
    if (['admin','gerente','repositor'].includes(perfilAtual)) {
      try {
        var rr = await chamarGas({ acao: 'getRodizio', perfil: perfilAtual });
        if (rr.ok) {
          var urgentes = rr.itens.filter(function(it) { return it.urgencia > 0; }).length;
          var subRod = document.getElementById('dash-rodizio-sub');
          if (subRod) subRod.textContent = urgentes > 0 ? urgentes + ' urgente(s)' : rr.itens.length + ' lotes';
        }
      } catch (_) {}
    }
    // fiado tile (apenas admin/gerente)
    if (['admin','gerente'].includes(u.perfil)) {
      _atualizarDashboardFiado();
      carregarSugestaoReposicao();
    }
  }

  document.getElementById('btn-abrir-caixa').addEventListener('click', function () { abrirModal('modal-abrir-caixa'); });
  document.getElementById('btn-ir-pdv').addEventListener('click', function () { irPara('pdv'); });

  // ─────────────────────────────
  // SANGRIA / SUPRIMENTO
  // ─────────────────────────────
  var _movTipoAtual = 'sangria';

  document.getElementById('btn-abrir-mov-caixa').addEventListener('click', function () {
    _movTipoAtual = 'sangria';
    document.getElementById('mov-tipo-sangria').classList.add('ativo');
    document.getElementById('mov-tipo-suprimento').classList.remove('ativo');
    document.getElementById('mov-valor').value = '';
    document.getElementById('mov-motivo').value = '';
    document.getElementById('mov-erro').classList.add('oculto');
    abrirModal('modal-mov-caixa');
  });

  document.getElementById('mov-tipo-sangria').addEventListener('click', function () {
    _movTipoAtual = 'sangria';
    this.classList.add('ativo');
    document.getElementById('mov-tipo-suprimento').classList.remove('ativo');
  });

  document.getElementById('mov-tipo-suprimento').addEventListener('click', function () {
    _movTipoAtual = 'suprimento';
    this.classList.add('ativo');
    document.getElementById('mov-tipo-sangria').classList.remove('ativo');
  });

  document.getElementById('btn-confirmar-mov-caixa').addEventListener('click', async function () {
    var valor = parseFloat(document.getElementById('mov-valor').value) || 0;
    var motivo = document.getElementById('mov-motivo').value.trim();
    var erroEl = document.getElementById('mov-erro');
    if (valor <= 0) { erroEl.textContent = 'Informe um valor maior que zero.'; erroEl.classList.remove('oculto'); return; }
    if (!motivo) { erroEl.textContent = 'Informe o motivo.'; erroEl.classList.remove('oculto'); return; }
    erroEl.classList.add('oculto');
    var btn = this;
    btn.disabled = true; btn.textContent = 'Registrando...';
    try {
      var r = await chamarGas({
        acao: 'registrarMovCaixa',
        perfil: estado.usuario.perfil,
        caixaId: estado.caixa ? estado.caixa.id : '',
        operadorId: estado.usuario.id,
        operadorNome: estado.usuario.nome,
        tipo: _movTipoAtual,
        valor: valor,
        motivo: motivo
      });
      if (r.ok) {
        App.fecharModal('modal-mov-caixa');
        mostrarToast(_movTipoAtual === 'sangria' ? '↓ Sangria registrada' : '↑ Suprimento registrado');
        carregarDashboard();
      } else {
        erroEl.textContent = r.erro || 'Erro ao registrar.';
        erroEl.classList.remove('oculto');
      }
    } catch (ex) {
      erroEl.textContent = ex.message;
      erroEl.classList.remove('oculto');
    }
    btn.disabled = false; btn.textContent = 'Registrar';
  });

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
    var fiadoAreaReset = document.getElementById('pag-fiado-area');
    if (fiadoAreaReset) fiadoAreaReset.classList.add('oculto');
    document.querySelectorAll('.btn-forma').forEach(function (b) { b.classList.remove('selecionado'); });
    document.getElementById('btn-confirmar-venda').disabled = true;
    _formaPagamento = '';
    _clienteSelecionadoId = null;
    var fiadoBusca = document.getElementById('pag-fiado-busca');
    if (fiadoBusca) fiadoBusca.value = '';
    var fiadoSaldo = document.getElementById('pag-fiado-saldo');
    if (fiadoSaldo) fiadoSaldo.textContent = '';
    abrirModal('modal-pagamento');
  });

  document.querySelectorAll('.btn-forma').forEach(function (btn) {
    btn.addEventListener('click', function () {
      document.querySelectorAll('.btn-forma').forEach(function (b) { b.classList.remove('selecionado'); });
      btn.classList.add('selecionado');
      _formaPagamento = btn.dataset.forma;
      document.getElementById('pag-dinheiro-area').classList.toggle('oculto', _formaPagamento !== 'dinheiro');
      document.getElementById('pag-misto-area').classList.toggle('oculto', _formaPagamento !== 'misto');
      var fiadoArea = document.getElementById('pag-fiado-area');
      if (fiadoArea) fiadoArea.classList.toggle('oculto', _formaPagamento !== 'fiado');
      if (_formaPagamento !== 'fiado') _clienteSelecionadoId = null;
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
    } else if (_formaPagamento === 'fiado') {
      ok = !!_clienteSelecionadoId;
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
        pagamentos: pagamentos,
        clienteId: _formaPagamento === 'fiado' ? _clienteSelecionadoId : undefined,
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
        '<td>' +
          '<button class="btn-secundario btn-sm btn-editar-prod" data-id="' + esc(p.id) + '">Editar</button> ' +
          '<button class="btn-link btn-sm btn-lotes-prod" data-id="' + esc(p.id) + '" data-nome="' + esc(p.nome) + '" title="Ver lotes FIFO">🗂 Lotes</button>' +
        '</td>' +
        '</tr>';
    });
    html += '</tbody></table>';
    div.innerHTML = html;
    div.querySelectorAll('.btn-editar-prod').forEach(function (btn) {
      btn.addEventListener('click', function () { abrirModalProduto(btn.dataset.id); });
    });
    div.querySelectorAll('.btn-lotes-prod').forEach(function (btn) {
      btn.addEventListener('click', function () { abrirModalLotes(btn.dataset.id, btn.dataset.nome); });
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
        // carregar seções complementares em paralelo
        carregarVendasLista(di, df);
        carregarCurvaABC(di, df);
        carregarEstoqueValorizado();
        carregarComparativoSemanal(di, df);
      } else { mostrarToast('❌ ' + r.erro); }
    } catch (ex) { mostrarToast('❌ ' + ex.message); }
    btn.disabled = false; btn.textContent = 'Gerar';
  });

  // ─────────────────────────────
  // LISTA DE VENDAS + CANCELAR
  // ─────────────────────────────
  async function carregarVendasLista(dataInicio, dataFim) {
    var listaEl = document.getElementById('rel-vendas-lista');
    listaEl.innerHTML = '<div class="carregando">Carregando...</div>';
    try {
      var r = await chamarGas({ acao: 'getVendasLista', perfil: estado.usuario.perfil, dataInicio: dataInicio + 'T00:00:00', dataFim: dataFim + 'T23:59:59' });
      if (!r.ok) { listaEl.innerHTML = '<p class="texto-vazio">Erro ao carregar.</p>'; return; }
      var vendas = r.vendas || [];
      if (!vendas.length) { listaEl.innerHTML = '<p class="texto-vazio">Nenhuma venda no período.</p>'; return; }
      var html = '';
      vendas.forEach(function (v) {
        var isCancelada = v.status === 'cancelada';
        var cancelada = isCancelada ? ' cancelada' : '';
        var hora = v.dataHora ? new Date(v.dataHora).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '—';
        var btnCancelar = !isCancelada
          ? '<button class="btn-cancelar-venda" data-id="' + esc(v.id) + '" data-desc="' + esc(moeda(v.total) + ' — ' + hora) + '">Cancelar</button>'
          : '<span style="color:var(--vermelho);font-size:11px">Cancelada</span>';
        html += '<div class="venda-item' + cancelada + '">'
          + '<span class="venda-hora">' + hora + '</span>'
          + '<span class="venda-forma">' + esc(v.formaPagamento || '—') + '</span>'
          + '<span class="venda-total">' + moeda(v.total) + '</span>'
          + btnCancelar
          + '</div>';
      });
      listaEl.innerHTML = html;
      // event delegation para botões de cancelar
      listaEl.querySelectorAll('.btn-cancelar-venda').forEach(function (b) {
        b.addEventListener('click', function () {
          document.getElementById('cancelar-venda-id').value = this.dataset.id;
          document.getElementById('cancelar-venda-desc').textContent = 'Venda: ' + this.dataset.desc;
          document.getElementById('cancelar-motivo').value = '';
          document.getElementById('cancelar-erro').classList.add('oculto');
          abrirModal('modal-cancelar-venda');
        });
      });
    } catch (ex) { listaEl.innerHTML = '<p class="texto-vazio">' + esc(ex.message) + '</p>'; }
  }

  document.getElementById('btn-confirmar-cancelar-venda').addEventListener('click', async function () {
    var vendaId = document.getElementById('cancelar-venda-id').value;
    var motivo = document.getElementById('cancelar-motivo').value.trim();
    var erroEl = document.getElementById('cancelar-erro');
    if (!motivo) { erroEl.textContent = 'Informe o motivo do cancelamento.'; erroEl.classList.remove('oculto'); return; }
    erroEl.classList.add('oculto');
    var btn = this;
    btn.disabled = true; btn.textContent = 'Cancelando...';
    try {
      var r = await chamarGas({
        acao: 'cancelarVenda',
        perfil: estado.usuario.perfil,
        vendaId: vendaId,
        motivo: motivo,
        operadorId: estado.usuario.id
      });
      if (r.ok) {
        App.fecharModal('modal-cancelar-venda');
        mostrarToast('🚫 Venda cancelada');
        // recarregar lista com as mesmas datas
        var di = document.getElementById('rel-data-inicio').value;
        var df = document.getElementById('rel-data-fim').value;
        if (di && df) carregarVendasLista(di, df);
      } else {
        erroEl.textContent = r.erro || 'Erro ao cancelar.';
        erroEl.classList.remove('oculto');
      }
    } catch (ex) {
      erroEl.textContent = ex.message;
      erroEl.classList.remove('oculto');
    }
    btn.disabled = false; btn.textContent = 'Cancelar venda';
  });

  // ─────────────────────────────
  // REGISTRAR PERDA
  // ─────────────────────────────
  function abrirModalPerda(produtoId, produtoNome, loteId) {
    document.getElementById('perda-produto-id').value = produtoId || '';
    document.getElementById('perda-produto-busca').value = produtoNome || '';
    document.getElementById('perda-lote-id').innerHTML = '<option value="">Sem lote específico</option>';
    document.getElementById('perda-quantidade').value = '';
    document.getElementById('perda-motivo-select').value = '';
    document.getElementById('perda-motivo-outro').classList.add('oculto');
    document.getElementById('perda-motivo-outro').value = '';
    document.getElementById('perda-erro').classList.add('oculto');
    document.getElementById('perda-produto-sugestoes').classList.add('oculto');
    if (produtoId) _carregarLotesParaPerda(produtoId, loteId || '');
    abrirModal('modal-perda');
  }

  async function _carregarLotesParaPerda(produtoId, preselLoteId) {
    try {
      var r = await chamarGas({ acao: 'getLotes', perfil: estado.usuario.perfil, produtoId: produtoId });
      if (!r.ok || !r.lotes || !r.lotes.length) return;
      var sel = document.getElementById('perda-lote-id');
      r.lotes.forEach(function (l) {
        var opt = document.createElement('option');
        opt.value = l.id;
        var dv = l.dataValidade ? l.dataValidade.split('-').reverse().join('/') : '—';
        opt.textContent = 'Lote ' + (l.numero || l.id.slice(0,6)) + ' · ' + l.quantidade + ' un · val. ' + dv;
        sel.appendChild(opt);
      });
      if (preselLoteId) sel.value = preselLoteId;
    } catch (_) {}
  }

  // autocomplete de produto no modal de perda
  var _perdaTimeout = null;
  document.getElementById('perda-produto-busca').addEventListener('input', function () {
    var q = this.value.trim();
    clearTimeout(_perdaTimeout);
    var sugsEl = document.getElementById('perda-produto-sugestoes');
    if (q.length < 2) { sugsEl.classList.add('oculto'); return; }
    _perdaTimeout = setTimeout(async function () {
      try {
        var r = await chamarGas({ acao: 'buscarProduto', perfil: estado.usuario.perfil, q: q });
        if (!r.ok || !r.produtos || !r.produtos.length) { sugsEl.classList.add('oculto'); return; }
        sugsEl.innerHTML = '';
        r.produtos.slice(0, 8).forEach(function (p) {
          var item = document.createElement('div');
          item.className = 'autocomplete-item';
          item.textContent = p.nome + (p.codigoBarras ? ' — ' + p.codigoBarras : '');
          item.addEventListener('click', function () {
            document.getElementById('perda-produto-id').value = p.id;
            document.getElementById('perda-produto-busca').value = p.nome;
            sugsEl.classList.add('oculto');
            document.getElementById('perda-lote-id').innerHTML = '<option value="">Sem lote específico</option>';
            _carregarLotesParaPerda(p.id);
          });
          sugsEl.appendChild(item);
        });
        sugsEl.classList.remove('oculto');
      } catch (_) { sugsEl.classList.add('oculto'); }
    }, 300);
  });

  document.getElementById('perda-produto-busca').addEventListener('blur', function () {
    setTimeout(function () {
      document.getElementById('perda-produto-sugestoes').classList.add('oculto');
    }, 200);
  });

  document.getElementById('perda-motivo-select').addEventListener('change', function () {
    var outroEl = document.getElementById('perda-motivo-outro');
    if (this.value === 'Outro') outroEl.classList.remove('oculto');
    else { outroEl.classList.add('oculto'); outroEl.value = ''; }
  });

  ['btn-perda-estoque', 'btn-perda-rodizio'].forEach(function (id) {
    var el = document.getElementById(id);
    if (el) el.addEventListener('click', function () { abrirModalPerda('', ''); });
  });

  // botão "📉 Registrar perda" por lote dentro dos cards de Rodízio (delegado)
  document.getElementById('rodizio-lista').addEventListener('click', function (e) {
    var btn = e.target.closest('.btn-perda-lote');
    if (!btn) return;
    abrirModalPerda(btn.dataset.prodId, btn.dataset.prodNome, btn.dataset.loteId);
  });

  document.getElementById('btn-confirmar-perda').addEventListener('click', async function () {
    var produtoId = document.getElementById('perda-produto-id').value.trim();
    var loteId = document.getElementById('perda-lote-id').value;
    var qtd = parseFloat(document.getElementById('perda-quantidade').value) || 0;
    var motivoSel = document.getElementById('perda-motivo-select').value;
    var motivo = motivoSel === 'Outro' ? document.getElementById('perda-motivo-outro').value.trim() : motivoSel;
    var erroEl = document.getElementById('perda-erro');
    if (!produtoId) { erroEl.textContent = 'Selecione um produto.'; erroEl.classList.remove('oculto'); return; }
    if (qtd <= 0) { erroEl.textContent = 'Informe a quantidade.'; erroEl.classList.remove('oculto'); return; }
    if (!motivo) { erroEl.textContent = 'Selecione o motivo.'; erroEl.classList.remove('oculto'); return; }
    erroEl.classList.add('oculto');
    var btn = this;
    btn.disabled = true; btn.textContent = 'Registrando...';
    try {
      var r = await chamarGas({
        acao: 'registrarPerda',
        perfil: estado.usuario.perfil,
        produtoId: produtoId,
        loteId: loteId || undefined,
        quantidade: qtd,
        motivo: motivo,
        operadorId: estado.usuario.id
      });
      if (r.ok) {
        App.fecharModal('modal-perda');
        mostrarToast('📉 Perda registrada');
        if (estado.telaAtual === 'estoque') carregarEstoque();
        if (estado.telaAtual === 'rodizio') carregarRodizio();
      } else {
        erroEl.textContent = r.erro || 'Erro ao registrar.';
        erroEl.classList.remove('oculto');
      }
    } catch (ex) {
      erroEl.textContent = ex.message;
      erroEl.classList.remove('oculto');
    }
    btn.disabled = false; btn.textContent = 'Registrar perda';
  });

  // ─────────────────────────────
  // CURVA ABC
  // ─────────────────────────────
  async function carregarEstoqueValorizado() {
    var el = document.getElementById('rel-estoque-valor');
    if (!el) return;
    el.innerHTML = '<div class="carregando">Carregando estoque...</div>';
    try {
      var r = await chamarGas({ acao: 'getEstoque', perfil: estado.usuario.perfil });
      if (!r.ok) { el.innerHTML = ''; return; }
      var prods = (r.produtos || [])
        .filter(function (p) { return p.precoCusto > 0 && p.estoque > 0; })
        .map(function (p) { return { nome: p.nome, estoque: p.estoque, custo: p.precoCusto, total: p.precoCusto * p.estoque }; })
        .sort(function (a, b) { return b.total - a.total; });
      if (!prods.length) {
        el.innerHTML = '<p style="color:#888;font-size:0.9rem;margin-top:8px">Nenhum produto com custo cadastrado.</p>';
        return;
      }
      var totalGeral = prods.reduce(function (s, p) { return s + p.total; }, 0);
      var html = '<table class="abc-tabela"><thead><tr><th>Produto</th><th>Estoque</th><th>Custo un.</th><th>Valor total</th></tr></thead><tbody>';
      prods.forEach(function (p) {
        html += '<tr><td>' + esc(p.nome) + '</td><td>' + p.estoque + '</td><td>' + moeda(p.custo) + '</td><td>' + moeda(p.total) + '</td></tr>';
      });
      html += '</tbody><tfoot><tr><td colspan="3"><strong>Total em estoque</strong></td><td><strong>' + moeda(totalGeral) + '</strong></td></tr></tfoot></table>';
      el.innerHTML = html;
    } catch (_) { el.innerHTML = '<p style="color:#888;font-size:0.9rem">Erro ao carregar estoque.</p>'; }
  }

  async function carregarComparativoSemanal(di, df) {
    var el = document.getElementById('rel-comparativo');
    if (!el) return;
    el.innerHTML = '<div class="carregando">Calculando comparativo...</div>';
    try {
      // calcula período anterior com mesma duração
      var dIni = new Date(di + 'T00:00:00'), dFim = new Date(df + 'T23:59:59');
      var durMs = dFim - dIni;
      var dAntFim = new Date(dIni.getTime() - 1);
      var dAntIni = new Date(dAntFim.getTime() - durMs);
      var fmt2 = function (d) { return d.toISOString().split('T')[0]; };
      var [rAtual, rAnt] = await Promise.all([
        chamarGas({ acao: 'getRelatorio', perfil: estado.usuario.perfil, dataInicio: di + 'T00:00:00', dataFim: df + 'T23:59:59' }),
        chamarGas({ acao: 'getRelatorio', perfil: estado.usuario.perfil, dataInicio: fmt2(dAntIni) + 'T00:00:00', dataFim: fmt2(dAntFim) + 'T23:59:59' })
      ]);
      if (!rAtual.ok || !rAnt.ok) { el.innerHTML = ''; return; }
      var diff = function (a, b) {
        if (b === 0) return a > 0 ? '+100%' : '—';
        var pct = ((a - b) / b * 100).toFixed(0);
        return (pct > 0 ? '+' : '') + pct + '%';
      };
      var corDiff = function (a, b) { return a >= b ? 'color:#16a34a' : 'color:#dc2626'; };
      var linhas = [
        ['Total vendido', moeda(rAtual.totalVendas), moeda(rAnt.totalVendas), diff(rAtual.totalVendas, rAnt.totalVendas), corDiff(rAtual.totalVendas, rAnt.totalVendas)],
        ['Nº de vendas', rAtual.numVendas, rAnt.numVendas, diff(rAtual.numVendas, rAnt.numVendas), corDiff(rAtual.numVendas, rAnt.numVendas)],
        ['Ticket médio', moeda(rAtual.ticketMedio), moeda(rAnt.ticketMedio), diff(rAtual.ticketMedio, rAnt.ticketMedio), corDiff(rAtual.ticketMedio, rAnt.ticketMedio)]
      ];
      var html = '<table class="abc-tabela"><thead><tr><th></th><th>Período atual</th><th>Período anterior</th><th>Variação</th></tr></thead><tbody>';
      linhas.forEach(function (l) {
        html += '<tr><td><strong>' + l[0] + '</strong></td><td>' + l[1] + '</td><td>' + l[2] + '</td><td style="' + l[4] + ';font-weight:600">' + l[3] + '</td></tr>';
      });
      html += '</tbody></table>';
      el.innerHTML = html;
    } catch (_) { el.innerHTML = '<p style="color:#888;font-size:0.9rem">Erro ao calcular comparativo.</p>'; }
  }

  async function carregarCurvaABC(dataInicio, dataFim) {
    var el = document.getElementById('rel-curva-abc');
    el.innerHTML = '<div class="carregando">Calculando...</div>';
    try {
      var r = await chamarGas({ acao: 'getCurvaABC', perfil: estado.usuario.perfil, dataInicio: dataInicio + 'T00:00:00', dataFim: dataFim + 'T23:59:59' });
      if (!r.ok) { el.innerHTML = '<p class="texto-vazio">Erro ao carregar.</p>'; return; }
      if (!r.itens || !r.itens.length) { el.innerHTML = '<p class="texto-vazio">Sem vendas no período.</p>'; return; }
      var html = '<table class="abc-tabela"><thead><tr>'
        + '<th>#</th><th>Produto</th><th>Qtd vendida</th><th>Faturamento</th><th>% acum.</th><th>Classe</th>'
        + '</tr></thead><tbody>';
      r.itens.forEach(function (item, i) {
        html += '<tr>'
          + '<td>' + (i + 1) + '</td>'
          + '<td>' + esc(item.nome) + '</td>'
          + '<td>' + item.qtd + '</td>'
          + '<td>' + moeda(item.total) + '</td>'
          + '<td>' + item.pctAcum + '%</td>'
          + '<td><span class="abc-badge ' + esc(item.classe) + '">' + esc(item.classe) + '</span></td>'
          + '</tr>';
      });
      html += '</tbody></table>';
      el.innerHTML = html;
    } catch (ex) { el.innerHTML = '<p class="texto-vazio">' + esc(ex.message) + '</p>'; }
  }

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
          '<td><span class="badge-perfil badge-' + esc(u.perfil) + '">' + esc(u.perfil) + '</span></td>' +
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
      return '<tr><td>'+(i+1)+'</td><td>'+esc(p.nome)+'</td><td>'+p.qtd+'x</td><td>'+fmtMoeda(p.total)+'</td></tr>';
    }).join('');
    var nomeLoja = esc(estado.nomeLoja || 'I.Merca');
    var operador = esc(estado.usuario ? estado.usuario.nome : '—');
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
  // RECEBIMENTO DE MERCADORIA (Fase 2)
  // ─────────────────────────────

  async function carregarRecebimento() {
    var div = document.getElementById('recebimento-lista');
    div.innerHTML = '<div class="carregando">Carregando recebimentos...</div>';
    try {
      var r = await chamarGas({ acao: 'getRecebimentos', perfil: estado.usuario.perfil });
      if (!r.ok) { div.innerHTML = '<div class="carregando">Erro ao carregar.</div>'; return; }
      if (!r.recebimentos.length) {
        div.innerHTML = '<div class="carregando">Nenhum recebimento registrado.</div>';
        return;
      }
      var html = '<table><thead><tr><th>Data</th><th>Fornecedor</th><th>Nota Fiscal</th><th>Itens</th><th>Operador</th></tr></thead><tbody>';
      r.recebimentos.forEach(function (rec) {
        html += '<tr>' +
          '<td>' + dataHora(rec.data) + '</td>' +
          '<td>' + esc(rec.fornecedor || '—') + '</td>' +
          '<td>' + esc(rec.notaFiscal || '—') + '</td>' +
          '<td>' + (rec.totalItens || (rec.itens && rec.itens.length) || 0) + ' iten(s)</td>' +
          '<td>' + esc(rec.operadorNome || '—') + '</td>' +
          '</tr>';
        // expandir itens se houver
        if (rec.itens && rec.itens.length) {
          html += '<tr><td colspan="5" class="rec-itens-detalhe"><ul>';
          rec.itens.forEach(function (it) {
            html += '<li>' + esc(it.produtoNome || it.produtoId) + ' — ' + it.quantidade + ' un';
            if (it.loteNumero) html += ' | Lote: ' + esc(it.loteNumero);
            if (it.dataValidade) html += ' | Val: ' + it.dataValidade.split('-').reverse().join('/');
            html += '</li>';
          });
          html += '</ul></td></tr>';
        }
      });
      html += '</tbody></table>';
      div.innerHTML = html;
    } catch (err) {
      div.innerHTML = '<div class="carregando">Sem conexão. Tente novamente.</div>';
    }
  }

  // ─── Formulário de novo recebimento ───

  function _criarLinhaRecItem(idx) {
    var row = document.createElement('div');
    row.className = 'rec-item-row';
    row.dataset.idx = idx;
    row.innerHTML =
      '<div class="rec-busca-wrapper"><input type="text" class="rec-prod-busca" placeholder="Produto..." autocomplete="off"></div>' +
      '<input type="number" class="rec-qtd" placeholder="Qtd" min="0.01" step="0.01" inputmode="decimal" value="1">' +
      '<input type="number" class="rec-custo" placeholder="Custo R$" min="0" step="0.01" inputmode="decimal">' +
      '<input type="text" class="rec-lote" placeholder="Lote (opcional)">' +
      '<input type="date" class="rec-validade" title="Data de validade">' +
      '<button class="btn-link rec-remover-item" title="Remover">✕</button>';
    // busca de produto com autocomplete do cache local
    var wrapper    = row.querySelector('.rec-busca-wrapper');
    var inputBusca = row.querySelector('.rec-prod-busca');
    inputBusca.addEventListener('input', function () {
      var q = inputBusca.value.toLowerCase();
      if (q.length < 2) { wrapper.querySelector('.rec-sugestoes') && wrapper.querySelector('.rec-sugestoes').remove(); return; }
      var sug = wrapper.querySelector('.rec-sugestoes');
      if (!sug) { sug = document.createElement('div'); sug.className = 'rec-sugestoes pdv-resultados'; wrapper.appendChild(sug); }
      var matches = estado.produtos.filter(function (p) { return p.nome.toLowerCase().includes(q) || (p.codigoBarras && p.codigoBarras.includes(q)); }).slice(0, 8);
      if (!matches.length) { sug.remove(); return; }
      sug.innerHTML = '';
      sug.classList.remove('oculto');
      matches.forEach(function (prod) {
        var item = document.createElement('div');
        item.className = 'pdv-resultado-item';
        item.textContent = prod.nome + (prod.codigoBarras ? ' — ' + prod.codigoBarras : '');
        item.addEventListener('mousedown', function (e) { e.preventDefault(); });
        item.addEventListener('click', function () {
          inputBusca.value = prod.nome;
          inputBusca.dataset.produtoId   = prod.id;
          inputBusca.dataset.barcode     = prod.codigoBarras || '';
          row.querySelector('.rec-custo').value = prod.precoCusto || '';
          sug.remove();
        });
        sug.appendChild(item);
      });
    });
    inputBusca.addEventListener('blur', function () { setTimeout(function () { var s = wrapper.querySelector('.rec-sugestoes'); if (s) s.remove(); }, 200); });
    row.querySelector('.rec-remover-item').addEventListener('click', function () { row.remove(); });
    return row;
  }

  document.getElementById('btn-rec-add-item').addEventListener('click', function () {
    var lista = document.getElementById('rec-itens-lista');
    lista.appendChild(_criarLinhaRecItem(lista.children.length));
  });

  document.getElementById('btn-salvar-recebimento').addEventListener('click', async function () {
    var btn = this;
    var fornecedor = document.getElementById('rec-fornecedor').value.trim();
    var nf         = document.getElementById('rec-nf').value.trim();
    var erroEl     = document.getElementById('rec-erro');
    erroEl.classList.add('oculto');
    // coletar itens das linhas
    var linhas = document.querySelectorAll('.rec-item-row');
    if (!linhas.length) { erroEl.textContent = 'Adicione pelo menos um item.'; erroEl.classList.remove('oculto'); return; }
    var itens = [];
    var ok = true;
    linhas.forEach(function (row) {
      var inputBusca = row.querySelector('.rec-prod-busca');
      var pid = inputBusca.dataset.produtoId;
      var nome = inputBusca.value.trim();
      var qtd  = parseFloat(row.querySelector('.rec-qtd').value) || 0;
      if (!pid || !nome || qtd <= 0) { ok = false; return; }
      itens.push({
        produtoId:    pid,
        codigoBarras: inputBusca.dataset.barcode || '',
        produtoNome:  nome,
        quantidade:   qtd,
        precoCusto:   parseFloat(row.querySelector('.rec-custo').value) || 0,
        loteNumero:   row.querySelector('.rec-lote').value.trim(),
        dataValidade: row.querySelector('.rec-validade').value
      });
    });
    if (!ok || !itens.length) { erroEl.textContent = 'Selecione um produto com quantidade válida em todos os itens.'; erroEl.classList.remove('oculto'); return; }
    btn.disabled = true; btn.textContent = 'Registrando...';
    try {
      var r = await chamarGas({
        acao:         'registrarRecebimento',
        perfil:       estado.usuario.perfil,
        operadorId:   estado.usuario.id,
        operadorNome: estado.usuario.nome,
        fornecedor:   fornecedor,
        notaFiscal:   nf,
        itens:        itens
      });
      if (r.ok) {
        App.fecharModal('modal-recebimento');
        mostrarToast('✅ Recebimento registrado com sucesso!');
        // atualizar cache de produtos (estoque mudou)
        if (estado.telaAtual === 'recebimento') carregarRecebimento();
        if (estado.telaAtual === 'estoque') carregarEstoque();
      } else {
        erroEl.textContent = r.erro || 'Erro ao registrar.';
        erroEl.classList.remove('oculto');
      }
    } catch (_) {
      erroEl.textContent = 'Erro inesperado ao registrar. Tente novamente.';
      erroEl.classList.remove('oculto');
    } finally {
      btn.disabled = false; btn.textContent = '✅ Registrar recebimento';
    }
  });

  document.getElementById('btn-novo-recebimento').addEventListener('click', async function () {
    // resetar form
    document.getElementById('rec-fornecedor').value = '';
    document.getElementById('rec-nf').value = '';
    document.getElementById('rec-itens-lista').innerHTML = '';
    document.getElementById('rec-erro').classList.add('oculto');
    // garantir cache de produtos para o autocomplete
    if (!estado.produtos.length) {
      try {
        var rp = await chamarGas({ acao: 'getProdutos', perfil: estado.usuario.perfil });
        if (rp.ok) rp.produtos.forEach(function (p) { upsertCache(p); });
      } catch (_) {}
    }
    // adicionar uma linha inicial
    var lista = document.getElementById('rec-itens-lista');
    lista.appendChild(_criarLinhaRecItem(0));
    abrirModal('modal-recebimento');
  });

  // ─────────────────────────────
  // LOTES (modal — abre do estoque)
  // ─────────────────────────────

  async function abrirModalLotes(produtoId, nomeProduto) {
    document.getElementById('modal-lotes-titulo').textContent = 'Lotes — ' + (nomeProduto || produtoId);
    document.getElementById('modal-lotes-corpo').innerHTML = '<div class="carregando">Carregando lotes...</div>';
    abrirModal('modal-lotes');
    try {
      var r = await chamarGas({ acao: 'getLotes', perfil: estado.usuario.perfil, produtoId: produtoId });
      if (!r.ok) { document.getElementById('modal-lotes-corpo').innerHTML = '<p class="erro-inline">Erro ao carregar lotes.</p>'; return; }
      if (!r.lotes.length) {
        document.getElementById('modal-lotes-corpo').innerHTML =
          '<p style="color:var(--texto2)">Nenhum lote cadastrado para este produto.<br>' +
          'Os lotes são criados automaticamente no Recebimento.</p>';
        return;
      }
      var hoje = new Date(); hoje.setHours(0,0,0,0);
      var html = '<p class="subtitulo" style="margin-bottom:8px">Ordem FIFO — o primeiro lote será vendido primeiro</p>' +
        '<table><thead><tr><th>#</th><th>Nº Lote</th><th>Validade</th><th>Dias</th><th>Qtd</th><th>Entrada</th><th>Fornecedor</th></tr></thead><tbody>';
      r.lotes.forEach(function (l, i) {
        var tagVal = '';
        if (l.vencido) tagVal = '<span class="tag-vencido">⚠ Vencido</span>';
        else if (l.diasRestantes !== null && l.diasRestantes <= 15) tagVal = '<span class="tag-vencendo">(' + l.diasRestantes + 'd)</span>';
        var dvFmt = l.dataValidade ? l.dataValidade.split('-').reverse().join('/') : '—';
        var deFmt = l.dataEntrada  ? l.dataEntrada.split('-').reverse().join('/')  : '—';
        html += '<tr' + (i === 0 ? ' class="lote-proximo"' : '') + '>' +
          '<td>' + (i + 1) + (i === 0 ? ' <span class="tag-proximo">→ próximo</span>' : '') + '</td>' +
          '<td>' + esc(l.numero || '—') + '</td>' +
          '<td>' + dvFmt + ' ' + tagVal + '</td>' +
          '<td>' + (l.diasRestantes !== null ? l.diasRestantes : '—') + '</td>' +
          '<td><strong>' + l.quantidade + '</strong></td>' +
          '<td>' + deFmt + '</td>' +
          '<td>' + esc(l.fornecedor || '—') + '</td>' +
          '</tr>';
      });
      html += '</tbody></table>';
      document.getElementById('modal-lotes-corpo').innerHTML = html;
    } catch (_) {
      document.getElementById('modal-lotes-corpo').innerHTML = '<p class="erro-inline">Sem conexão.</p>';
    }
  }

  // ─────────────────────────────
  // RODÍZIO (Fase 2)
  // ─────────────────────────────

  async function carregarRodizio() {
    var div = document.getElementById('rodizio-lista');
    var sub = document.getElementById('rodizio-subtitulo');
    div.innerHTML = '<div class="carregando">Carregando...</div>';
    if (sub) sub.textContent = '';
    try {
      var r = await chamarGas({ acao: 'getRodizio', perfil: estado.usuario.perfil });
      if (!r.ok) { div.innerHTML = '<div class="carregando">Erro ao carregar.</div>'; return; }
      if (!r.itens.length) {
        div.innerHTML = '<div class="carregando">✅ Nenhum produto precisa de rodízio no momento.</div>';
        return;
      }
      var urgentes = r.itens.filter(function (it) { return it.urgencia > 0; }).length;
      if (sub) sub.textContent = 'alerta ' + r.diasAlerta + ' dias · ' + r.itens.length + ' produto(s) · ' + urgentes + ' urgente(s)';
      var podePerda = ['admin','gerente'].indexOf(estado.usuario.perfil) >= 0;
      var html = '';
      r.itens.forEach(function (item) {
        var corHeader = item.temVencido ? 'rodizio-urgente' : (item.temExpiraBreve ? 'rodizio-atencao' : 'rodizio-normal');
        html += '<div class="rodizio-card ' + corHeader + '">' +
          '<div class="rodizio-card-header">' +
            '<strong>' + esc(item.nome) + '</strong>' +
            (item.categoria ? ' <span class="badge-perfil">' + esc(item.categoria) + '</span>' : '') +
            (item.temVencido ? ' <span class="tag-vencido">⚠ Vencido</span>' : '') +
            (item.temExpiraBreve ? ' <span class="tag-vencendo">⏱ Vence em breve</span>' : '') +
          '</div>' +
          '<div class="rodizio-lotes">';
        item.lotes.forEach(function (l, i) {
          var dvFmt = l.dataValidade ? l.dataValidade.split('-').reverse().join('/') : '—';
          var tagVal = '';
          if (l.vencido) tagVal = '<span class="tag-vencido">⚠ Vencido</span>';
          else if (l.expiraBreve) tagVal = '<span class="tag-vencendo">⏱</span>';
          html += '<div class="rodizio-lote' + (i === 0 ? ' lote-proximo' : '') + '">' +
            (i === 0 ? '<span class="tag-proximo">→</span> ' : '') +
            '<span>Val: ' + dvFmt + ' ' + tagVal + '</span>' +
            '<span>' + l.quantidade + ' un</span>' +
            (l.numero ? '<span>Lote: ' + esc(l.numero) + '</span>' : '') +
            (l.diasRestantes !== null ? '<span class="lote-dias">' + l.diasRestantes + 'd</span>' : '') +
            (podePerda && l.id ? '<button class="btn-sm btn-secundario btn-perda-lote" data-prod-id="' + esc(item.id) + '" data-prod-nome="' + esc(item.nome) + '" data-lote-id="' + esc(l.id) + '">📉 Registrar perda</button>' : '') +
          '</div>';
        });
        html += '</div></div>';
      });
      div.innerHTML = html;
    } catch (err) {
      div.innerHTML = '<div class="carregando">Sem conexão. Tente novamente.</div>';
    }
  }

  // ─────────────────────────────
  // CLIENTES
  // ─────────────────────────────
  var _clientes = [];

  async function carregarClientes() {
    var el = document.getElementById('clientes-lista');
    if (!el) return;
    el.innerHTML = '<div class="carregando">Carregando clientes...</div>';
    try {
      var r = await chamarGas({ acao: 'getClientes' });
      if (!r.ok) { el.innerHTML = '<p class="texto-vazio">Erro ao carregar clientes.</p>'; return; }
      _clientes = r.clientes || [];
      if (!_clientes.length) {
        el.innerHTML = '<p class="texto-vazio">Nenhum cliente cadastrado.</p>';
        return;
      }
      var html = '<table><thead><tr><th>Nome</th><th>Telefone</th><th>Limite</th><th>Saldo devedor</th><th>Ações</th></tr></thead><tbody>';
      _clientes.forEach(function (c) {
        var saldoCls = c.saldo > 0 ? 'style="color:var(--erro)"' : '';
        html += '<tr>'
          + '<td>' + esc(c.nome) + '</td>'
          + '<td>' + esc(c.telefone || '—') + '</td>'
          + '<td>' + moeda(c.limiteFiado || 0) + '</td>'
          + '<td ' + saldoCls + '>' + moeda(c.saldo || 0) + '</td>'
          + '<td><button class="btn-sm btn-editar-cliente" data-id="' + esc(c.id) + '">✏️</button>'
          + (c.saldo > 0 ? '<button class="btn-sm btn-cobrar-fiado" data-id="' + esc(c.id) + '" style="margin-left:4px">💸</button>' : '')
          + '</td>'
          + '</tr>';
      });
      html += '</tbody></table>';
      el.innerHTML = html;
    } catch (err) {
      el.innerHTML = '<p class="texto-vazio">Sem conexão. Tente novamente.</p>';
    }
  }

  document.getElementById('btn-novo-cliente') && document.getElementById('btn-novo-cliente').addEventListener('click', function () {
    _abrirModalCliente(null);
  });

  var _clientesBuscaInput = document.getElementById('clientes-busca');
  if (_clientesBuscaInput) {
    _clientesBuscaInput.addEventListener('input', function () {
      var q = this.value.toLowerCase();
      var el = document.getElementById('clientes-lista');
      if (!el) return;
      var linhas = el.querySelectorAll('tbody tr');
      linhas.forEach(function (tr) {
        tr.style.display = tr.textContent.toLowerCase().includes(q) ? '' : 'none';
      });
    });
  }

  document.addEventListener('click', function (e) {
    var btn = e.target.closest('.btn-editar-cliente');
    if (btn) {
      var c = _clientes.find(function (x) { return x.id === btn.dataset.id; });
      if (c) _abrirModalCliente(c);
    }
    var btnCobrar = e.target.closest('.btn-cobrar-fiado');
    if (btnCobrar) {
      var c2 = _clientes.find(function (x) { return x.id === btnCobrar.dataset.id; });
      if (c2) _abrirModalReceberFiado(c2);
    }
  });

  function _abrirModalCliente(cliente) {
    document.getElementById('modal-cliente-titulo').textContent = cliente ? '✏️ Editar Cliente' : '👤 Novo Cliente';
    document.getElementById('cliente-id').value        = cliente ? cliente.id : '';
    document.getElementById('cliente-nome').value      = cliente ? (cliente.nome || '') : '';
    document.getElementById('cliente-cpf').value       = cliente ? (cliente.cpf || '') : '';
    document.getElementById('cliente-telefone').value  = cliente ? (cliente.telefone || '') : '';
    document.getElementById('cliente-email').value     = cliente ? (cliente.email || '') : '';
    document.getElementById('cliente-limite').value    = cliente ? (cliente.limiteFiado || '') : '';
    document.getElementById('cliente-erro').classList.add('oculto');
    document.getElementById('modal-cliente').classList.remove('oculto');
    document.getElementById('cliente-nome').focus();
  }

  document.getElementById('btn-salvar-cliente').addEventListener('click', async function () {
    var nome = document.getElementById('cliente-nome').value.trim();
    if (!nome) {
      var erEl = document.getElementById('cliente-erro');
      erEl.textContent = 'Nome é obrigatório.';
      erEl.classList.remove('oculto');
      return;
    }
    var btn = document.getElementById('btn-salvar-cliente');
    btn.disabled = true;
    btn.textContent = 'Salvando...';
    try {
      var r = await chamarGas({
        acao: 'salvarCliente',
        id:         document.getElementById('cliente-id').value || undefined,
        nome:       nome,
        cpf:        document.getElementById('cliente-cpf').value.trim(),
        telefone:   document.getElementById('cliente-telefone').value.trim(),
        email:      document.getElementById('cliente-email').value.trim(),
        limiteFiado: parseFloat(document.getElementById('cliente-limite').value) || 0,
      });
      if (!r.ok) {
        var erEl2 = document.getElementById('cliente-erro');
        erEl2.textContent = r.erro || 'Erro ao salvar.';
        erEl2.classList.remove('oculto');
        return;
      }
      document.getElementById('modal-cliente').classList.add('oculto');
      mostrarToast('✅ Cliente salvo!');
      carregarClientes();
      _atualizarDashboardFiado();
    } catch (err) {
      var erEl3 = document.getElementById('cliente-erro');
      erEl3.textContent = 'Sem conexão. Tente novamente.';
      erEl3.classList.remove('oculto');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Salvar';
    }
  });

  // ─────────────────────────────
  // RECEBER FIADO
  // ─────────────────────────────
  async function carregarDevedores() {
    var el = document.getElementById('devedores-lista');
    if (!el) return;
    el.innerHTML = '<div class="carregando">Carregando...</div>';
    try {
      var r = await chamarGas({ acao: 'getDevedores' });
      if (!r.ok) { el.innerHTML = '<p class="texto-vazio">Erro ao carregar.</p>'; return; }
      var lista = r.clientes || [];
      if (!lista.length) {
        el.innerHTML = '<p class="texto-vazio">Nenhum cliente com fiado em aberto. 🎉</p>';
        return;
      }
      var html = '<table><thead><tr><th>Nome</th><th>Telefone</th><th>Saldo devedor</th><th>Ação</th></tr></thead><tbody>';
      lista.forEach(function (c) {
        html += '<tr>'
          + '<td>' + esc(c.nome) + '</td>'
          + '<td>' + esc(c.telefone || '—') + '</td>'
          + '<td style="color:var(--erro)">' + moeda(c.saldo) + '</td>'
          + '<td><button class="btn-sm btn-cobrar-fiado" data-id="' + esc(c.id) + '">Receber 💸</button></td>'
          + '</tr>';
      });
      html += '</tbody></table>';
      el.innerHTML = html;
      // guardar em _clientes para o delegate de clique funcionar
      lista.forEach(function (c) {
        var ex = _clientes.find(function (x) { return x.id === c.id; });
        if (!ex) _clientes.push(c);
        else Object.assign(ex, c);
      });
    } catch (err) {
      el.innerHTML = '<p class="texto-vazio">Sem conexão. Tente novamente.</p>';
    }
  }

  function _abrirModalReceberFiado(cliente) {
    document.getElementById('fiado-cliente-id').value  = cliente.id;
    document.getElementById('fiado-cliente-nome').textContent   = cliente.nome;
    document.getElementById('fiado-cliente-saldo').textContent  = 'Saldo devedor: ' + moeda(cliente.saldo);
    document.getElementById('fiado-valor').value = '';
    document.getElementById('fiado-obs').value   = '';
    document.getElementById('fiado-erro').classList.add('oculto');
    document.getElementById('modal-receber-fiado').classList.remove('oculto');
    document.getElementById('fiado-valor').focus();
  }

  document.getElementById('btn-confirmar-fiado').addEventListener('click', async function () {
    var valor = parseFloat(document.getElementById('fiado-valor').value);
    if (!valor || valor <= 0) {
      var erEl = document.getElementById('fiado-erro');
      erEl.textContent = 'Informe um valor válido.';
      erEl.classList.remove('oculto');
      return;
    }
    var btn = document.getElementById('btn-confirmar-fiado');
    btn.disabled = true;
    btn.textContent = 'Confirmando...';
    try {
      var r = await chamarGas({
        acao:       'receberFiado',
        clienteId:  document.getElementById('fiado-cliente-id').value,
        valor:      valor,
        obs:        document.getElementById('fiado-obs').value.trim(),
        usuarioId:  estado.usuario.id,
        usuarioNome: estado.usuario.nome,
      });
      if (!r.ok) {
        var erEl2 = document.getElementById('fiado-erro');
        erEl2.textContent = r.erro || 'Erro ao registrar.';
        erEl2.classList.remove('oculto');
        return;
      }
      document.getElementById('modal-receber-fiado').classList.add('oculto');
      mostrarToast('✅ Recebimento registrado!');
      carregarDevedores();
      _atualizarDashboardFiado();
    } catch (err) {
      var erEl3 = document.getElementById('fiado-erro');
      erEl3.textContent = 'Sem conexão. Tente novamente.';
      erEl3.classList.remove('oculto');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Confirmar recebimento';
    }
  });

  async function _atualizarDashboardFiado() {
    try {
      var r = await chamarGas({ acao: 'getDevedores' });
      if (!r.ok) return;
      var lista = r.clientes || [];
      var total = lista.reduce(function (s, c) { return s + (c.saldo || 0); }, 0);
      var elTile = document.getElementById('dash-fiado-sub');
      if (elTile) elTile.textContent = lista.length + ' devedor' + (lista.length !== 1 ? 'es' : '') + ' · ' + moeda(total);
    } catch (_) {}
  }

  // ─────────────────────────────
  // PDV — FIADO
  // ─────────────────────────────
  var _clienteSelecionadoId = null;

  (function _inicializarFiadoPdv() {
    var inputBusca = document.getElementById('pag-fiado-busca');
    if (!inputBusca) return;
    var _sugestoes = document.getElementById('pag-fiado-sugestoes');

    inputBusca.addEventListener('input', async function () {
      var q = inputBusca.value.trim();
      _clienteSelecionadoId = null;
      document.getElementById('pag-fiado-saldo').textContent = '';
      if (q.length < 2) { _sugestoes.innerHTML = ''; _sugestoes.classList.add('oculto'); return; }
      try {
        var r = await chamarGas({ acao: 'buscarCliente', q: q });
        if (!r.ok || !r.clientes || !r.clientes.length) {
          _sugestoes.innerHTML = '<div class="autocomplete-item">Nenhum cliente encontrado</div>';
        } else {
          _sugestoes.innerHTML = r.clientes.map(function (c) {
            return '<div class="autocomplete-item" data-id="' + esc(c.id) + '" data-nome="' + esc(c.nome) + '" data-saldo="' + (c.saldo || 0) + '">'
              + esc(c.nome) + (c.telefone ? ' · ' + esc(c.telefone) : '') + '</div>';
          }).join('');
        }
        _sugestoes.classList.remove('oculto');
      } catch (_) {}
    });

    _sugestoes.addEventListener('click', function (e) {
      var item = e.target.closest('.autocomplete-item');
      if (!item || !item.dataset.id) return;
      _clienteSelecionadoId = item.dataset.id;
      inputBusca.value = item.dataset.nome;
      var saldo = parseFloat(item.dataset.saldo) || 0;
      var saldoEl = document.getElementById('pag-fiado-saldo');
      saldoEl.textContent = saldo > 0 ? 'Saldo devedor atual: ' + moeda(saldo) : 'Sem fiado em aberto';
      _sugestoes.innerHTML = '';
      _sugestoes.classList.add('oculto');
      atualizarBotaoConfirmar();
    });

    // esconder sugestões ao clicar fora
    document.addEventListener('click', function (e) {
      if (!e.target.closest('#pag-fiado-area')) {
        _sugestoes.innerHTML = '';
        _sugestoes.classList.add('oculto');
      }
    });
  })();

  // ─────────────────────────────
  // INVENTÁRIO
  // ─────────────────────────────
  async function carregarInventario() {
    var el = document.getElementById('inventario-lista');
    if (!el) return;
    el.innerHTML = '<div class="carregando">Carregando produtos...</div>';
    try {
      var r = await chamarGas({ acao: 'getEstoque' });
      if (!r.ok) { el.innerHTML = '<p class="texto-vazio">Erro ao carregar.</p>'; return; }
      var prods = (r.produtos || []).filter(function (p) { return p.ativo !== false; });
      if (!prods.length) { el.innerHTML = '<p class="texto-vazio">Nenhum produto cadastrado.</p>'; return; }
      prods.sort(function (a, b) { return String(a.nome).localeCompare(String(b.nome)); });
      var html = '<div style="font-size:0.8rem;color:var(--texto2);margin-bottom:8px">Preencha a contagem física e clique em "Confirmar ajustes".</div>'
        + '<table><thead><tr><th>Produto</th><th>Sistema</th><th>Contagem</th></tr></thead><tbody>';
      prods.forEach(function (p) {
        html += '<tr>'
          + '<td>' + esc(p.nome) + '</td>'
          + '<td>' + (p.estoque || 0) + ' ' + esc(p.unidade || 'un') + '</td>'
          + '<td><input type="number" class="inv-contagem" inputmode="decimal" step="0.001" min="0" data-id="' + esc(p.id) + '" placeholder="—" style="width:70px"></td>'
          + '</tr>';
      });
      html += '</tbody></table>';
      el.innerHTML = html;
    } catch (err) {
      el.innerHTML = '<p class="texto-vazio">Sem conexão. Tente novamente.</p>';
    }
  }

  var btnSalvarInv = document.getElementById('btn-confirmar-inventario');
  if (btnSalvarInv) {
    btnSalvarInv.addEventListener('click', async function () {
      var itens = [];
      document.querySelectorAll('.inv-contagem').forEach(function (inp) {
        var v = inp.value.trim();
        if (v !== '' && !isNaN(parseFloat(v))) {
          itens.push({ produtoId: inp.dataset.id, contagem: parseFloat(v) });
        }
      });
      if (!itens.length) { mostrarToast('⚠️ Nenhuma contagem preenchida.'); return; }
      btnSalvarInv.disabled = true;
      btnSalvarInv.textContent = 'Salvando...';
      try {
        var r = await chamarGas({
          acao: 'registrarInventario',
          itens: itens,
          usuarioId: estado.usuario.id,
          usuarioNome: estado.usuario.nome,
        });
        if (!r.ok) { mostrarToast('❌ ' + (r.erro || 'Erro ao salvar.')); return; }
        mostrarToast('✅ Inventário salvo! ' + r.ajustes + ' ajuste(s) aplicado(s).');
        carregarInventario();
      } catch (err) {
        mostrarToast('❌ Sem conexão. Tente novamente.');
      } finally {
        btnSalvarInv.disabled = false;
        btnSalvarInv.textContent = '✔ Confirmar ajustes';
      }
    });
  }

  // ─────────────────────────────
  // SUGESTÃO DE REPOSIÇÃO (dashboard tile)
  // ─────────────────────────────
  async function carregarSugestaoReposicao() {
    var el = document.getElementById('dash-reposicao');
    if (!el) return;
    try {
      var r = await chamarGas({ acao: 'getEstoque' });
      if (!r.ok) return;
      var criticos = (r.produtos || []).filter(function (p) {
        return p.ativo !== false && p.estoqueMinimo > 0 && p.estoque <= p.estoqueMinimo;
      });
      el.textContent = criticos.length
        ? criticos.length + ' produto' + (criticos.length !== 1 ? 's' : '') + ' abaixo do mínimo'
        : 'Estoque OK ✅';
      el.style.color = criticos.length ? 'var(--erro)' : '';
    } catch (_) {}
  }

  // ─────────────────────────────
  // IMPORTAR CSV
  // ─────────────────────────────
  var _csvParsed = [];

  var inputCsv = document.getElementById('csv-arquivo');
  if (inputCsv) {
    inputCsv.addEventListener('change', function () {
      _csvParsed = [];
      var preview = document.getElementById('csv-preview');
      var btnImp  = document.getElementById('btn-confirmar-importar');
      var erEl    = document.getElementById('csv-erro');
      erEl.classList.add('oculto');
      var file = inputCsv.files[0];
      if (!file) { preview.textContent = ''; btnImp.disabled = true; return; }
      var reader = new FileReader();
      reader.onload = function (e) {
        try {
          _csvParsed = _parseCsv(e.target.result);
          if (!_csvParsed.length) throw new Error('Nenhum produto encontrado no arquivo.');
          preview.textContent = _csvParsed.length + ' produto(s) encontrado(s). Ex: ' + _csvParsed.slice(0, 3).map(function (p) { return p.nome; }).join(', ');
          btnImp.disabled = false;
        } catch (ex) {
          preview.textContent = '';
          erEl.textContent = ex.message;
          erEl.classList.remove('oculto');
          btnImp.disabled = true;
        }
      };
      reader.readAsText(file, 'UTF-8');
    });
  }

  function _parseCsv(texto) {
    var linhas = texto.split(/\r?\n/).map(function (l) { return l.trim(); }).filter(Boolean);
    if (linhas.length < 2) throw new Error('CSV vazio ou sem dados.');
    // detectar separador: tenta ; primeiro, cai em , se não achar coluna nome
    var sep = ';';
    var cabecalhoTeste = linhas[0].split(';').map(function (h) { return h.trim().toLowerCase(); });
    if (cabecalhoTeste.indexOf('nome') === -1 && cabecalhoTeste.indexOf('name') === -1) {
      sep = ',';
    }
    var cabecalho = linhas[0].split(sep).map(function (h) { return h.trim().toLowerCase(); });
    if (cabecalho.indexOf('nome') === -1 && cabecalho.indexOf('name') === -1)
      throw new Error('Coluna "nome" não encontrada. Verifique o cabeçalho (separador esperado: ; ou ,).');
    var idx = {
      nome:          cabecalho.indexOf('nome') !== -1 ? cabecalho.indexOf('nome') : cabecalho.indexOf('name'),
      precoVenda:    Math.max(cabecalho.indexOf('precovenda'), cabecalho.indexOf('preco_venda'), cabecalho.indexOf('preco')),
      precoCusto:    Math.max(cabecalho.indexOf('precocusto'), cabecalho.indexOf('preco_custo'), cabecalho.indexOf('custo')),
      codigoBarras:  Math.max(cabecalho.indexOf('codigobarras'), cabecalho.indexOf('codigo_barras'), cabecalho.indexOf('codigo')),
      estoque:       cabecalho.indexOf('estoque'),
      estoqueMinimo: Math.max(cabecalho.indexOf('estoqueminimo'), cabecalho.indexOf('estoque_minimo'), cabecalho.indexOf('minimo')),
      categoria:     cabecalho.indexOf('categoria'),
      unidade:       cabecalho.indexOf('unidade'),
    };
    return linhas.slice(1).map(function (l) {
      var cols = l.split(sep);
      var obj = { nome: (cols[idx.nome] || '').trim() };
      if (!obj.nome) return null;
      function _n(i) { return i >= 0 ? parseFloat((cols[i] || '').replace(',', '.')) || 0 : 0; }
      function _s(i) { return i >= 0 ? (cols[i] || '').trim() : ''; }
      obj.precoVenda    = _n(idx.precoVenda);
      obj.precoCusto    = _n(idx.precoCusto);
      obj.codigoBarras  = _s(idx.codigoBarras);
      obj.estoque       = _n(idx.estoque);
      obj.estoqueMinimo = _n(idx.estoqueMinimo);
      obj.categoria     = _s(idx.categoria);
      obj.unidade       = _s(idx.unidade) || 'un';
      return obj;
    }).filter(Boolean);
  }

  var btnConfImp = document.getElementById('btn-confirmar-importar');
  if (btnConfImp) {
    btnConfImp.addEventListener('click', async function () {
      if (!_csvParsed.length) return;
      btnConfImp.disabled = true;
      btnConfImp.textContent = 'Importando...';
      var erEl = document.getElementById('csv-erro');
      erEl.classList.add('oculto');
      try {
        var r = await chamarGas({ acao: 'importarProdutos', produtos: _csvParsed });
        if (!r.ok) {
          erEl.textContent = r.erro || 'Erro ao importar.';
          erEl.classList.remove('oculto');
          return;
        }
        document.getElementById('modal-importar-csv').classList.add('oculto');
        mostrarToast('✅ ' + r.inseridos + ' inserido(s), ' + r.atualizados + ' atualizado(s).');
        _csvParsed = [];
        document.getElementById('csv-arquivo').value = '';
        document.getElementById('csv-preview').textContent = '';
        carregarEstoque();
      } catch (err) {
        erEl.textContent = 'Sem conexão. Tente novamente.';
        erEl.classList.remove('oculto');
      } finally {
        btnConfImp.disabled = false;
        btnConfImp.textContent = 'Importar produtos';
      }
    });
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
