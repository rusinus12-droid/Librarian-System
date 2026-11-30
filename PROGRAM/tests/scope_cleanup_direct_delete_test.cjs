'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { createMemorySuiteServer } = require('../server/server.cjs');
const { createFixture: createFlashbackFixture } = require('./fixtures/flashback_native_runtime_fixture.cjs');
const { fixture: createSdkFixture, variants } = require('./storage_global_allchat_job_test.cjs');

const fnv1aBase36 = value => {
  let h = 0x811c9dc5;
  const s = String(value || '');
  for (let i = 0; i < s.length; i += 1) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
};

async function testServerDirectScopeDeletes() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scope-cleanup-srv-'));
  const app = createMemorySuiteServer({ host: '127.0.0.1', port: 0, dataDir: dir, autoBackup: false });
  try {
    const addr = await app.listen();
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    // Degrade scope-catalog on purpose to prove direct scope cleanup is not blocked by catalog state
    fs.mkdirSync(path.join(dir, 'config'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'config', 'scope-catalog.json'), '{corrupt json', 'utf8');

    const bootstrapFor = async (namespace, pluginId) => {
      const res = await fetch(`${baseUrl}/bootstrap`, {
        method: 'GET',
        headers: {
          'X-Memory-Suite-Plugin': pluginId,
          'X-Memory-Suite-Plugin-Version': '1.0.0'
        }
      });
      const json = await res.json();
      assert.equal(res.status, 200, JSON.stringify(json));
      return { ...(json.result || json), pluginId };
    };

    const callRoute = async (conn, route, body, headers = {}) => {
      const res = await fetch(`${baseUrl}${route}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${conn.token}`,
          'X-Memory-Suite-Plugin': conn.pluginId,
          'X-Memory-Suite-Plugin-Version': '1.0.0',
          'X-Memory-Suite-Storage-Mode': 'plugin_only',
          'X-Memory-Suite-Data-Instance': conn.dataInstanceId,
          'X-Memory-Suite-Reset-Epochs': JSON.stringify(conn.resetEpochs || {}),
          ...headers
        },
        body: JSON.stringify(body)
      });
      const json = await res.json();
      return { status: res.status, json };
    };

    // 1. LIBRA: /v1/owner/scope-copy-delete & /v1/owner/scope-delete with corrupt/unverified/referenced data
    {
      const libraRepo = app.repositories.libra;
      libraRepo.mutate({ kind: 'set', space: 'plugin', key: 'libra:v1:scope:targetA:manifest', value: '{broken', operationId: 'seed-libra-a1' });
      libraRepo.mutate({ kind: 'set', space: 'plugin', key: 'libra:v1:scope:targetA:mem:1', value: { wrongOwner: 'other' }, operationId: 'seed-libra-a2' });
      libraRepo.mutate({ kind: 'set', space: 'plugin', key: 'libra:v1:scope:sibling:manifest', value: { schema: 'libra.manifest.v1', scopeKey: 'sibling', sourceScopeKey: 'targetA' }, operationId: 'seed-libra-sib' });
      libraRepo.mutate({ kind: 'set', space: 'plugin', key: 'libra:v1:memory-settings', value: { keepSettings: true }, operationId: 'seed-libra-ctrl' });

      const conn = await bootstrapFor('libra', 'libra');
      const planRes = await callRoute(conn, '/v1/owner/scope-copy-delete/plan', {
        namespace: 'libra',
        scopeId: 'targetA',
        scopeKey: 'targetA',
        directServerDelete: true,
        mutations: [{ kind: 'remove', space: 'plugin', key: 'libra:v1:scope:targetA:manifest', expectedRevision: 999 }]
      }, { 'X-Memory-Suite-Scope-Id': 'targetA' });
      assert.equal(planRes.status, 200, JSON.stringify(planRes));

      const execRes = await callRoute(conn, '/v1/owner/scope-copy-delete/execute', {
        planId: planRes.json.result.planId,
        mutationFingerprint: planRes.json.result.mutationFingerprint
      }, { 'X-Memory-Suite-Scope-Id': 'targetA' });
      assert.equal(execRes.status, 200, JSON.stringify(execRes));
      assert.equal(execRes.json.result.ok, true);
      assert.equal(libraRepo.get('plugin', 'libra:v1:scope:targetA:manifest').exists, false);
      assert.equal(libraRepo.get('plugin', 'libra:v1:scope:targetA:mem:1').exists, false);
      assert.equal(libraRepo.get('plugin', 'libra:v1:scope:sibling:manifest').exists, true);
      assert.equal(libraRepo.get('plugin', 'libra:v1:memory-settings').exists, true);

      // Also test /v1/owner/scope-delete/* directly
      libraRepo.mutate({ kind: 'set', space: 'plugin', key: 'libra:v1:scope:targetB:mem:1', value: { noScopeKey: true }, operationId: 'seed-libra-b1' });
      const legacyPlan = await callRoute(conn, '/v1/owner/scope-delete/plan', { scopeKey: 'targetB' }, { 'X-Memory-Suite-Scope-Id': 'targetB' });
      assert.equal(legacyPlan.status, 200, JSON.stringify(legacyPlan));
      const legacyExec = await callRoute(conn, '/v1/owner/scope-delete/execute', {
        planId: legacyPlan.json.result.planId,
        scopeKey: 'targetB',
        fingerprint: 'stale-or-ignored'
      }, { 'X-Memory-Suite-Scope-Id': 'targetB' });
      assert.equal(legacyExec.status, 200, JSON.stringify(legacyExec));
      assert.equal(legacyExec.json.result.ok, true);
      assert.equal(libraRepo.get('plugin', 'libra:v1:scope:targetB:mem:1').exists, false);
      assert.equal(libraRepo.get('plugin', 'libra:v1:scope:sibling:manifest').exists, true);
    }

    // 2. HAYAKU: /v1/owner/scope-copy-delete with plugin_only header & auto key discovery
    {
      const hayakuRepo = app.repositories.hayaku;
      hayakuRepo.mutate({ kind: 'set', space: 'plugin', key: 'hayaku.v2.ledger.targetH', value: { records: [1] }, operationId: 'seed-hayaku-h1' });
      hayakuRepo.mutate({ kind: 'set', space: 'plugin', key: 'hayaku.v2.ledger_chunk.targetH::c0', value: { rows: [] }, operationId: 'seed-hayaku-h2' });
      hayakuRepo.mutate({ kind: 'set', space: 'plugin', key: 'hayaku.v2.ledger.siblingH', value: { records: [2] }, operationId: 'seed-hayaku-sib' });
      hayakuRepo.mutate({ kind: 'set', space: 'plugin', key: 'hayaku.v2.settings', value: { keep: true }, operationId: 'seed-hayaku-ctrl' });

      const conn = await bootstrapFor('hayaku', 'hayaku_locator_continuity');
      const planRes = await callRoute(conn, '/v1/owner/scope-copy-delete/plan', {
        namespace: 'hayaku',
        scopeId: 'targetH',
        scopeKey: 'targetH',
        directServerDelete: true,
        mutations: []
      }, { 'X-Memory-Suite-Scope-Id': 'targetH' });
      assert.equal(planRes.status, 200, JSON.stringify(planRes));

      const execRes = await callRoute(conn, '/v1/owner/scope-copy-delete/execute', {
        planId: planRes.json.result.planId,
        mutationFingerprint: planRes.json.result.mutationFingerprint
      }, { 'X-Memory-Suite-Scope-Id': 'targetH' });
      assert.equal(execRes.status, 200, JSON.stringify(execRes));
      assert.equal(execRes.json.result.ok, true);
      assert.equal(hayakuRepo.get('plugin', 'hayaku.v2.ledger.targetH').exists, false);
      assert.equal(hayakuRepo.get('plugin', 'hayaku.v2.ledger_chunk.targetH::c0').exists, false);
      assert.equal(hayakuRepo.get('plugin', 'hayaku.v2.ledger.siblingH').exists, true);
      assert.equal(hayakuRepo.get('plugin', 'hayaku.v2.settings').exists, true);
    }

    // 3. Flashback: /v1/flashback/scope-delete with plugin_only header, corrupt sibling, permanentSessionHistory & local shards
    {
      const fbRepo = app.repositories.flashback;
      const targetHash = fnv1aBase36('fb-target');
      const siblingHash = fnv1aBase36('fb-sibling');
      fbRepo.mutate({ kind: 'set', space: 'plugin', key: `vector_rag_memory:scope:${targetHash}:manifest:v2`, value: '{corrupt-manifest', operationId: 'seed-fb-1' });
      fbRepo.mutate({ kind: 'set', space: 'plugin', key: `vector_rag_memory:scope:${targetHash}:shard:0`, value: { records: [{ id: '1', permanentSessionHistory: true }] }, operationId: 'seed-fb-2' });
      fbRepo.mutate({ kind: 'set', space: 'local', key: `vector_rag_memory:local-vector-shard:v1:${targetHash}:0`, value: { vectors: [] }, operationId: 'seed-fb-3' });
      fbRepo.mutate({ kind: 'set', space: 'plugin', key: `vector_rag_memory:scope:${siblingHash}:manifest:v2`, value: { badManifest: true }, operationId: 'seed-fb-4' });
      fbRepo.mutate({ kind: 'set', space: 'plugin', key: 'vector_rag_memory:scope_registry:v2', value: { scopes: [{ scopeKey: 'fb-target' }, { scopeKey: 'fb-sibling' }] }, operationId: 'seed-fb-5' });

      const conn = await bootstrapFor('flashback', 'flashback_memory');
      const planRes = await callRoute(conn, '/v1/flashback/scope-delete/plan', {
        scopeKey: 'fb-target',
        dataInstanceId: conn.dataInstanceId,
        epoch: conn.resetEpochs?.flashback ?? 0
      }, { 'X-Memory-Suite-Scope-Id': 'fb-target' });
      assert.equal(planRes.status, 200, JSON.stringify(planRes));

      const execRes = await callRoute(conn, '/v1/flashback/scope-delete/execute', {
        scopeKey: 'fb-target',
        planId: planRes.json.result.planId,
        fingerprint: planRes.json.result.fingerprint
      }, { 'X-Memory-Suite-Scope-Id': 'fb-target' });
      assert.equal(execRes.status, 200, JSON.stringify(execRes));
      assert.equal(execRes.json.result.ok, true);
      assert.equal(fbRepo.get('plugin', `vector_rag_memory:scope:${targetHash}:manifest:v2`).exists, false);
      assert.equal(fbRepo.get('plugin', `vector_rag_memory:scope:${targetHash}:shard:0`).exists, false);
      assert.equal(fbRepo.get('local', `vector_rag_memory:local-vector-shard:v1:${targetHash}:0`).exists, false);
      assert.equal(fbRepo.get('plugin', `vector_rag_memory:scope:${siblingHash}:manifest:v2`).exists, true);
      const regAfter = fbRepo.get('plugin', 'vector_rag_memory:scope_registry:v2').value;
      assert.deepEqual(regAfter.scopes.map(s => s.scopeKey), ['fb-sibling']);
    }

    console.log('server direct scope deletes (LIBRA / HAYAKU / Flashback): PASS');
  } finally {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function testClientSdkScopeCleanup() {
  const origCrypto = globalThis.crypto;
  const origDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  const withoutSubtle = async fn => {
    Object.defineProperty(globalThis, 'crypto', {
      configurable: true,
      value: { getRandomValues: origCrypto.getRandomValues.bind(origCrypto), randomUUID: origCrypto.randomUUID.bind(origCrypto) }
    });
    try { return await fn(); } finally {
      if (origDescriptor) Object.defineProperty(globalThis, 'crypto', origDescriptor);
    }
  };
  for (const variant of variants.filter(([name]) => ['libra', 'hayaku'].includes(name))) {
    const [ns] = variant;
    for (const deleteTarget of ['local', 'server', 'both']) {
      let injectBlocker = false;
      const f = await createSdkFixture(variant, {
        bridgeOptions: {
          scopeManagement: true,
          discoverGlobalScopes: async ({ records }) => ({
            scopes: [
              { scopeId: 'A', scopeKey: 'A', characterId: 'one', chatId: 'A' },
              // Deliberately omit characterId/chatId on target B once blocker injection starts
              injectBlocker
                ? { scopeId: 'B', scopeKey: 'B' }
                : { scopeId: 'B', scopeKey: 'B', characterId: 'two', chatId: 'B' },
              { scopeId: 'C', scopeKey: 'C', characterId: 'two', chatId: 'C' }
            ],
            records: records.map(r => {
              if (r.logicalKey.startsWith(`${ns}.B`)) return { ...r, classification: 'scope', scopeId: 'B' };
              if (r.logicalKey.startsWith(`${ns}.C`)) return { ...r, classification: 'scope', scopeId: 'C' };
              return { ...r, classification: 'scope', scopeId: 'A' };
            }),
            // Inject an unrelated blocker after mode setup so completeKnownScopes === false
            blockers: injectBlocker ? [{ code: 'unrelated_corrupt_sibling', scopeId: 'C' }] : [],
            completeKnownScopes: !injectBlocker
          })
        }
      });
      const dom = new JSDOM('<!doctype html><div id="host"></div>');
      try {
        await f.bridge.setGlobalMode('server_only');
        if (deleteTarget === 'local') await f.bridge.setGlobalMode('plugin_only');
        injectBlocker = true;
        f.values.set(`${ns}.B`, 'B_SOURCE');
        f.values.set(`${ns}.C`, 'C_SOURCE');
        f.app.repositories[ns].mutate({ kind: 'set', space: 'plugin', key: `${ns}.C`, value: 'C_SOURCE', operationId: `seed-${ns}-c-${deleteTarget}` });

        await withoutSubtle(async () => {
          const host = dom.window.document.getElementById('host');
          await f.bridge.mountScopeManagementPanel(host);
          const q = sel => host.querySelector(sel);

          assert.equal(q('[data-scope-readonly]').hidden, true, `${ns} HTTP readonly banner stays hidden`);
          assert.equal(q('[data-scope-select="B"]').disabled, false, `${ns} target B selectable despite no WebCrypto and incomplete catalog`);
          assert.equal(q('[data-scope-delete-one="B"]').disabled, false, `${ns} target B delete button enabled`);

          const cat = await f.bridge.inspectScopeCatalog({ deleteTarget });
          const rowB = cat.rows.find(r => r.scopeId === 'B');
          assert.ok(rowB && rowB.fingerprint, `${ns} fallback fingerprint generated without WebCrypto`);
          assert.equal(cat.completeKnownScopes, false);

          const result = await f.bridge.manageScope({ scopeId: 'B', action: 'delete', deleteTarget });
          assert.equal(result.ok, true, `${ns} ${deleteTarget} delete succeeds`);
          assert.equal(f.values.has(`${ns}.B`), deleteTarget === 'server', `${ns} ${deleteTarget} local state`);
          assert.equal(f.app.repositories[ns].get('plugin', `${ns}.B`).exists, deleteTarget === 'local', `${ns} ${deleteTarget} server state`);
          assert.equal(f.values.get(`${ns}.C`), 'C_SOURCE', `${ns} sibling C local untouched`);
          assert.equal(f.app.repositories[ns].get('plugin', `${ns}.C`).exists, true, `${ns} sibling C server untouched`);
        });
      } finally {
        dom.window.close();
        await f.close();
      }
    }
    console.log(`SDK ${ns} direct scope cleanup (no WebCrypto, incomplete catalog, no char/chat id): PASS`);
  }
}

async function testFlashbackDirectScopeCleanup() {
  for (const deleteTarget of ['local', 'server', 'both']) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-direct-del-'));
    const app = createMemorySuiteServer({ host: '127.0.0.1', port: 0, dataDir: dir, autoBackup: false });
    const url = `http://127.0.0.1:${(await app.listen()).port}`;
    let f;
    try {
      const source = fs.readFileSync(require.resolve('../plugins/Flashback_Memory.js'), 'utf8')
        .replace('_test: { maintenanceResultText,', '_test: { Runtime, listScopeDeletionPreviewRows, scopeKeys, keyHash, maintenanceResultText,');
      f = await createFlashbackFixture({ source, exposeStorageBridge: true, arguments: { memory_suite_server_url: url }, nativeFetch: (...args) => fetch(...args) });
      const t = f.api._test;
      t.Runtime.nativeCopyObserver.running = false;

      const targetKey = 'char-target::chat-corrupt';
      const siblingKey = 'char-sibling::chat-intact';
      const targetManifestKey = t.scopeKeys.manifest(targetKey);
      const targetShardKey = `vector_rag_memory:scope:${t.keyHash(targetKey)}:shard:0`;
      const siblingManifestKey = t.scopeKeys.manifest(siblingKey);

      // Seed corrupt manifest + permanentSessionHistory + missing local vector store on client
      await f.pluginStorage.setItem(targetManifestKey, '{corrupt-json');
      await f.pluginStorage.setItem(targetShardKey, JSON.stringify({ scopeKey: targetKey, records: [{ id: 'p1', permanentSessionHistory: true }] }));
      await f.pluginStorage.setItem(siblingManifestKey, JSON.stringify({ schema: 'vector_rag_memory.scope_manifest.v2', scopeKey: siblingKey, count: 1, records: [] }));
      await f.pluginStorage.setItem('vector_rag_memory:scope_registry:v2', JSON.stringify({ scopes: [{ scopeKey: targetKey }, { scopeKey: siblingKey }] }));

      // Simulate missing local vector store on local target
      f.host.safeLocalStorage = null;

      // Seed server copy too
      app.repositories.flashback.mutate({ kind: 'set', space: 'plugin', key: targetManifestKey, value: '{corrupt-server', operationId: 'fb-srv-1' });
      app.repositories.flashback.mutate({ kind: 'set', space: 'plugin', key: siblingManifestKey, value: { schema: 'vector_rag_memory.scope_manifest.v2', scopeKey: siblingKey }, operationId: 'fb-srv-2' });

      // listScopeDeletionPreviewRows must not crash on corrupt manifest
      const preview = await t.listScopeDeletionPreviewRows(deleteTarget);
      assert.ok(preview.some(r => r.scopeKey === siblingKey), 'preview tolerates corrupt manifest');

      const res = await f.api.deleteSelectedScopeStorages([targetKey], { deleteTarget });
      assert.equal(res.deleted, 1, JSON.stringify(res));
      assert.equal(res.failed, 0, JSON.stringify(res));

      assert.equal((await f.pluginStorage.getItem(targetManifestKey)) != null, deleteTarget === 'server');
      assert.equal((await f.pluginStorage.getItem(targetShardKey)) != null, deleteTarget === 'server');
      assert.equal(app.repositories.flashback.get('plugin', targetManifestKey).exists, deleteTarget === 'local');

      // Sibling remains intact
      assert.ok(await f.pluginStorage.getItem(siblingManifestKey));
      assert.equal(app.repositories.flashback.get('plugin', siblingManifestKey).exists, true);

      // Registry-only removal works immediately without 2-pass check
      await f.pluginStorage.setItem('vector_rag_memory:scope_registry:v2', JSON.stringify({ scopes: [{ scopeKey: 'ghost-reg' }, { scopeKey: siblingKey }] }));
      const regRes = await f.api.removeVerifiedRegistryOnlyScope('ghost-reg');
      assert.equal(regRes.removed, true);
      const regAfter = JSON.parse(await f.pluginStorage.getItem('vector_rag_memory:scope_registry:v2'));
      assert.deepEqual(regAfter.scopes.map(s => s.scopeKey), [siblingKey]);
    } finally {
      await f?.dispose();
      await app.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  console.log('Flashback direct scope cleanup (corrupt manifest, permanentSessionHistory, no local vector store, registry-only): PASS');
}

(async () => {
  await testServerDirectScopeDeletes();
  await testClientSdkScopeCleanup();
  await testFlashbackDirectScopeCleanup();
  console.log('scope_cleanup_direct_delete_test: ALL PASS');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
