// I.Merca — Service Worker — Fase 1.5
// Background sync: processa a fila offline do IndexedDB quando a internet volta

var IDB_NOME    = 'imerca_db';
var IDB_VERSAO  = 1;
var SYNC_TAG    = 'imerca-sync';

self.addEventListener('install', function (e) {
  self.skipWaiting();
});

self.addEventListener('activate', function (e) {
  e.waitUntil(clients.claim());
});

// Background Sync API: dispara quando o navegador detecta que a internet voltou
self.addEventListener('sync', function (e) {
  if (e.tag === SYNC_TAG) e.waitUntil(_processarFila());
});

async function _processarFila() {
  var db = await _abrirIDB();

  var urlGas = await _idbGet(db, 'urlGas');
  if (!urlGas) return;

  var fila = await _idbGetAll(db, 'queue');
  if (!fila.length) return;

  var ids_ok = [];
  for (var i = 0; i < fila.length; i++) {
    try {
      var r = await fetch(urlGas, {
        method:   'POST',
        body:     JSON.stringify(fila[i].params),
        redirect: 'follow'
      });
      if (r.ok) ids_ok.push(fila[i].id);
    } catch (_) {}
  }

  if (ids_ok.length) {
    await _idbDelete(db, 'queue', ids_ok);
    // notificar a aba aberta (se houver)
    var cs = await clients.matchAll({ includeUncontrolled: true, type: 'window' });
    cs.forEach(function (c) { c.postMessage({ tipo: 'sync_concluido', enviados: ids_ok.length }); });
  }
}

// ── helpers IDB (duplicados do app.js para o SW rodar isolado) ──

function _abrirIDB() {
  return new Promise(function (resolve, reject) {
    var req = indexedDB.open(IDB_NOME, IDB_VERSAO);
    req.onupgradeneeded = function (e) {
      var db = e.target.result;
      if (!db.objectStoreNames.contains('queue'))
        db.createObjectStore('queue', { keyPath: 'id', autoIncrement: true });
      if (!db.objectStoreNames.contains('config'))
        db.createObjectStore('config');
    };
    req.onsuccess = function (e) { resolve(e.target.result); };
    req.onerror   = function (e) { reject(e.target.error); };
  });
}

function _idbGetAll(db, store) {
  return new Promise(function (resolve, reject) {
    var req = db.transaction(store, 'readonly').objectStore(store).getAll();
    req.onsuccess = function (e) { resolve(e.target.result || []); };
    req.onerror   = function (e) { reject(e.target.error); };
  });
}

function _idbGet(db, chave) {
  return new Promise(function (resolve, reject) {
    var req = db.transaction('config', 'readonly').objectStore('config').get(chave);
    req.onsuccess = function (e) { resolve(e.target.result); };
    req.onerror   = function (e) { reject(e.target.error); };
  });
}

function _idbDelete(db, store, ids) {
  return new Promise(function (resolve, reject) {
    var tx  = db.transaction(store, 'readwrite');
    var s   = tx.objectStore(store);
    ids.forEach(function (id) { s.delete(id); });
    tx.oncomplete = resolve;
    tx.onerror    = function (e) { reject(e.target.error); };
  });
}
