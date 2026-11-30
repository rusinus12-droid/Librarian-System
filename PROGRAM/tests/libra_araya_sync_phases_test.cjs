'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { fixture } = require('./fixtures/libra_unified_runtime_fixture.cjs');
const { serverFixture } = require('./fixtures/libra_server_runtime_fixture.cjs');
const { waitFor } = require('./fixtures/libra_vm_harness.cjs');

const LIBRA_PATH = path.join(__dirname, '../plugins/LIBRA.js');
const libraSource = fs.readFileSync(LIBRA_PATH, 'utf8');
const plain = v => JSON.parse(JSON.stringify(v));

test('Phase 1: Runtime.scopeMemoryCache LRU/hits, deterministic sort keys, and dirty-only manifest skip', async () => {
  const f = await fixture({
    transformSource: src => {
      const coreReturnAnchor = '      syncLiveChatRaw, runLibraAutoSync, getAutoSyncState, cleanupLegacyPendingLiveBoundaries,';
      assert.ok(src.includes(coreReturnAnchor), 'locate LibraMemoryCore return export anchor');
      const helpers = [
        'debugRunPhase1Checks: async () => {',
        '  const context = await resolveContext();',
        '  const scope = context.scope;',
        '  const pairs = buildPairs(context.chat, scope.scopeKey);',
        '  const m1 = await loadManifest(scope, pairs.length);',
        '  m1.observedTurnCount = Number(m1.observedTurnCount || 0) + 1;',
        '  const beforeWrites = Number(state.storageWriteStats.writes || 0);',
        '  await saveManifest(scope, m1);',
        '  const afterFirstSave = Number(state.storageWriteStats.writes || 0);',
        '  await saveManifest(scope, m1);',
        '  const afterCleanSave = Number(state.storageWriteStats.writes || 0);',
        '  const cachedManifest = await loadManifest(scope, pairs.length);',
        '  const sortRefs = sortCanonicalRefs([{ turnRange: { start: 11, end: 15 }, memoryId: "m11" }, { turnRange: { start: 1, end: 5 }, memoryId: "m1" }]);',
        '  return {',
        '    hasCache: Boolean(Runtime.scopeMemoryCache && typeof Runtime.scopeMemoryCache.getManifest === "function"),',
        '    afterFirstSave: afterFirstSave - beforeWrites,',
        '    afterCleanSave: afterCleanSave - afterFirstSave,',
        '    cacheHits: Number(state.scopeMemoryCacheStats?.hits || 0),',
        '    cachedStartOrder: sortRefs.map(r => r.turnRange.start),',
        '    manifestMatches: cachedManifest.scopeKey === scope.scopeKey',
        '  };',
        '},\n'
      ].join('\n');
      const rootAnchor = '    async syncLibraLiveChatRaw(options = {}) {';
      assert.ok(src.includes(rootAnchor), 'locate publicApi syncLibraLiveChatRaw anchor');
      return src
        .replace(rootAnchor, `    async debugRunPhase1Checks() { return safeClone(await LibraMemoryCore.debugRunPhase1Checks()); },\n${rootAnchor}`)
        .replace(coreReturnAnchor, `${helpers}${coreReturnAnchor}`);
    }
  });
  try {
    const diag = f.r.api.debugRuntimeForDisplay();
    assert.ok(diag.operationalHealth.scopeMemoryCache, 'operationalHealth exposes scopeMemoryCache metrics');
    const phase1 = await f.r.api.debugRunPhase1Checks();
    assert.equal(phase1.hasCache, true);
    assert.equal(phase1.manifestMatches, true);
    assert.deepEqual(plain(phase1.cachedStartOrder), [1, 11]);
    assert.ok(phase1.afterFirstSave >= 1, 'initial manifest save persists physically');
    assert.equal(phase1.afterCleanSave, 0, 'clean identical manifest skips redundant physical write');
    assert.ok(phase1.cacheHits >= 1, 'second manifest read serves from Runtime.scopeMemoryCache');
  } finally {
    await f.r.cleanup();
  }
});

test('Phase 2: syncLiveChatRaw pull-syncs new/edited/rolled-back turns and deduplicates via cursor', async () => {
  const fx = await serverFixture({ mode: 'plugin_only' });
  try {
    const { f } = fx;
    f.chat.message = f.chat.message.slice(0, 2);
    f.chat.messages = f.chat.message;

    const first = await f.r.api.syncLibraLiveChatRaw({ trigger: 'test_initial' });
    assert.equal(first.ok, true);
    assert.equal(first.skipped, false);
    assert.deepEqual(plain(first.syncedTurns), [1]);
    assert.deepEqual(plain(first.changedTurns), [1]);
    assert.equal(first.rolledBack, false);
    assert.equal((await f.r.api.debugReadActiveCompletedTurnReceipt(1)).status, 'verified');

    const second = await f.r.api.syncLibraLiveChatRaw({ trigger: 'test_dedup' });
    assert.equal(second.ok, true);
    assert.equal(second.skipped, true);
    assert.equal(second.reason, 'already_synced');

    f.chat.message[1].data = 'Edited assistant response for pull sync revision check.';
    const edited = await f.r.api.syncLibraLiveChatRaw({ trigger: 'test_edit' });
    assert.equal(edited.ok, true);
    assert.equal(edited.skipped, false);
    assert.deepEqual(plain(edited.changedTurns), [1]);
    assert.equal((await f.r.api.debugReadActiveCompletedTurnReceipt(1)).receipt.assistant.text,
      'Edited assistant response for pull sync revision check.');

    f.chat.message.push(
      { role: 'user', chatId: 'pull-t2-u', data: 'Second turn question.' },
      { role: 'assistant', chatId: 'pull-t2-a', data: 'Second turn answer.' }
    );
    const grown = await f.r.api.syncLibraLiveChatRaw({ trigger: 'test_t2' });
    assert.equal(grown.observedTurns, 2);
    assert.ok(grown.syncedTurns.includes(2));

    f.chat.message = f.chat.message.slice(0, 2);
    f.chat.messages = f.chat.message;
    const rolled = await f.r.api.syncLibraLiveChatRaw({ trigger: 'test_rollback' });
    assert.equal(rolled.ok, true);
    assert.equal(rolled.rolledBack, true);
    assert.equal(rolled.observedTurns, 1);
    assert.equal(f.control.calls.length, 0, 'pull raw sync makes zero LLM calls');
  } finally {
    await fx.cleanup();
  }
});

test('Phase 2: pendingLiveBoundaries journal removed and legacy key cleaned without touching stateTrackingJournal', async () => {
  for (const retired of [
    'const armPendingLiveBoundary =',
    'const loadPendingBoundaryStore =',
    'const recoverPendingLiveBoundaryAtStartup =',
    'const scheduleBeforeRequestRecovery =',
    'pollLibraAttention',
    'LIBRA_ATTENTION_POLL_MS'
  ]) {
    assert.equal(libraSource.includes(retired), false, `retired symbol absent from LIBRA.js: ${retired}`);
  }
  assert.match(libraSource, /const recoverPendingStateTrackingJournal = async/, 'stateTrackingJournal stays intact');

  const fx = await serverFixture({ mode: 'plugin_only' });
  try {
    const { f } = fx;
    const ctxDiag = f.r.api.debugRuntimeForDisplay();
    assert.equal(typeof f.r.api.getPendingLiveBoundaryState, 'undefined');
    assert.equal(typeof f.r.api.debugArmPendingLiveBoundary, 'undefined');
    assert.ok('lastLibraAutoSync' in ctxDiag);
    assert.ok('lastLiveRawSync' in ctxDiag);

    const ranges = await f.r.api.listCanonicalBatchRanges();
    const legacyKey = `libra:v1:scope:${ranges.scopeKey}:pending-live-boundaries:v1`;
    await fx.backend.setItem(legacyKey, JSON.stringify({
      schema: 'libra.pending_live_boundary_store.v1',
      entries: [{ startTurn: 1, expectedEndTurn: 5 }]
    }));
    const syncResult = await f.r.api.runLibraAutoSync({ trigger: 'legacy_cleanup_test', force: true });
    assert.equal(syncResult.legacyCleanup.ok, true);
    assert.equal(syncResult.legacyCleanup.pendingBoundaryCleanup, true);
    assert.equal(await fx.backend.getItem(legacyKey), null, 'legacy pending-live-boundaries key removed');
  } finally {
    await fx.cleanup();
  }
});

test('Phase 3: runLibraAutoSync enforces 0-LLM untouched guard and schedules bounded catch-up only for initialized chats', async () => {
  const untouched = await serverFixture({ mode: 'plugin_only' });
  try {
    const { f } = untouched;
    const result = await f.r.api.runLibraAutoSync({ trigger: 'startup', force: true });
    assert.equal(result.ok, true);
    assert.equal(result.rawSync.ok, true);
    assert.equal(result.catchup.initialized, false);
    assert.equal(result.catchup.scheduled, false);
    assert.equal(result.catchup.reason, 'untouched_chat_requires_manual_cold_start');
    assert.equal(f.control.calls.length, 0, 'untouched chat auto-sync must never run cold-start LLM calls');
  } finally {
    await untouched.cleanup();
  }

  const initialized = await serverFixture({ mode: 'plugin_only' });
  try {
    const { f } = initialized;
    f.chat.message = f.chat.message.slice(0, 10);
    f.chat.messages = f.chat.message;
    const seeded = await f.run();
    assert.ok(seeded.completed >= 1);
    const nextStart = seeded.completed * 5 + 1;

    for (let t = 11; t <= 15; t += 1) {
      f.chat.message.push(
        { role: 'user', chatId: `catchup-${t}-u`, data: `Catchup user ${t}` },
        { role: 'assistant', chatId: `catchup-${t}-a`, data: `Catchup assistant ${t}` }
      );
    }
    const callsBefore = f.control.calls.length;
    const syncResult = await f.r.api.runLibraAutoSync({
      trigger: 'display_chat_switch',
      force: true,
      skipVectorMaintenance: true
    });
    assert.equal(syncResult.ok, true);
    assert.equal(syncResult.catchup.initialized, true);
    assert.ok(syncResult.catchup.missingStartTurns.includes(nextStart));
    assert.equal(syncResult.catchup.scheduled, true);
    assert.equal(syncResult.catchup.reason, 'bounded_catchup_scheduled');
    await waitFor(() => f.control.calls.length > callsBefore, 5000);
  } finally {
    await initialized.cleanup();
  }
});

test('Phase 3: display script handler detects chat switches with debounced auto-sync and single startup timer', async () => {
  assert.match(libraSource, /const timerKey = 'startup_auto_sync';/);
  assert.equal(libraSource.includes('nativeCopyStartupRetryDelays'), false);
  assert.equal(libraSource.includes('pendingBoundaryStartupRetryDelays'), false);

  let displayHandler = null;
  let currentChar = 0;
  let currentChat = 0;
  let characterReadCount = 0;
  const fx = await serverFixture({
    mode: 'plugin_only',
    host: {
      addRisuScriptHandler: async (kind, fn) => {
        if (kind === 'display') displayHandler = fn;
        return true;
      },
      getCurrentCharacterIndex: async () => currentChar,
      getCurrentChatIndex: async () => currentChat,
      getCharacter: async () => {
        characterReadCount += 1;
        return fx.f.character;
      }
    }
  });
  try {
    assert.equal(typeof displayHandler, 'function', 'LIBRA registers synchronous display script handler');
    await waitFor(() => fx.f.r.api.debugRuntimeForDisplay().hookStatus?.output !== undefined, 5000);

    const rendered = displayHandler('<LIBRA_CLASSIC_RECALL>Visible line</LIBRA_CLASSIC_RECALL>');
    assert.equal(rendered, 'Visible line', 'display handler returns sanitized content synchronously');

    await new Promise(resolve => setTimeout(resolve, 400));
    const beforeCharsSameChat = characterReadCount;
    const switchesBeforeSameChat = fx.f.r.api.debugRuntimeForDisplay().displayChatSwitchCount;
    displayHandler('Same chat second render');
    await new Promise(resolve => setTimeout(resolve, 250));
    assert.equal(characterReadCount, beforeCharsSameChat, 'same-chat display checks indexes without cloning full character');
    assert.equal(fx.f.r.api.debugRuntimeForDisplay().displayChatSwitchCount, switchesBeforeSameChat);

    currentChat = 2;
    await new Promise(resolve => setTimeout(resolve, 400));
    displayHandler('Another chat render');
    await waitFor(() => fx.f.r.api.debugRuntimeForDisplay().displayChatSwitchCount > switchesBeforeSameChat
      && fx.f.r.api.getLibraAutoSyncState()?.lastAutoSync?.trigger === 'display_chat_switch', 5000);
  } finally {
    await fx.cleanup();
  }
});
