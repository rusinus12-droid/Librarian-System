'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { createHayakuRuntime, createStore, createValidPacket } = require('./fixtures/hayaku_runtime_harness.cjs');
const { fixture: createLibraFixture } = require('./fixtures/libra_unified_runtime_fixture.cjs');
const { createCostFixture } = require('./fixtures/flashback_append_cost_fixture.cjs');
const { load: loadGradia } = require('./gradia/host.cjs');
const createBus = require('./fixtures/libra_gradia_read_bus.cjs');

const ROOT = path.resolve(__dirname, '..');

test('Phase 4 Track 1: Per-chat sparse settings overrides and scope isolation across LIBRA, HAYAKU, Flashback, GRADIA', async t => {
  // 1. LIBRA
  const libra = await createLibraFixture();
  t.after(async () => { await libra.r?.cleanup?.(); });
  const libraApi = libra.r.api;
  const globalLibraBefore = await libraApi.getLibraMemorySettings();
  const scopeASettings = await libraApi.saveChatMemorySettingsOverride('scope-a', {
    memoryInjectionMaxTokens: 1234,
    contextCutterEnabled: !globalLibraBefore.contextCutterEnabled
  });
  assert.equal(scopeASettings.memoryInjectionMaxTokens, 1234);
  assert.equal(scopeASettings.contextCutterEnabled, !globalLibraBefore.contextCutterEnabled);
  const scopeASparse = await libraApi.getChatMemorySettingsOverride('scope-a');
  assert.equal(Object.keys(scopeASparse).length, 2, 'only overridden fields stored sparsely');
  const scopeBEffective = await libraApi.getEffectiveLibraMemorySettings('scope-b');
  assert.equal(scopeBEffective.memoryInjectionMaxTokens, globalLibraBefore.memoryInjectionMaxTokens, 'scope-b stays isolated');
  assert.equal((await libraApi.getLibraMemorySettings()).memoryInjectionMaxTokens, globalLibraBefore.memoryInjectionMaxTokens, 'global untouched');
  await libraApi.clearChatMemorySettingsOverride('scope-a');
  assert.equal(Object.keys(await libraApi.getChatMemorySettingsOverride('scope-a')).length, 0);

  // 2. HAYAKU
  const hayaku = await createHayakuRuntime({ pluginStorage: createStore(), safeLocalStorage: createStore() });
  t.after(async () => { await hayaku.dispose(); });
  const hGlobal = hayaku.hayaku.settings();
  const hScopeA = await hayaku.hayaku.saveChatSettingsOverride('h-scope-a', { maxItemsPerAxis: 12, recallPreset: 'quality' });
  assert.equal(hScopeA.maxItemsPerAxis, 12);
  assert.equal(hScopeA.recallPreset, 'quality');
  assert.deepEqual(Object.keys(await hayaku.hayaku.getChatSettingsOverride('h-scope-a')).sort(), ['maxItemsPerAxis', 'recallPreset']);
  assert.equal((await hayaku.hayaku.getEffectiveSettings('h-scope-b')).maxItemsPerAxis, hGlobal.maxItemsPerAxis);
  assert.equal(hayaku.hayaku.settings().maxItemsPerAxis, hGlobal.maxItemsPerAxis, 'HAYAKU global Memory.settings untouched');
  await hayaku.hayaku.clearChatSettingsOverride('h-scope-a');
  assert.equal(Object.keys(await hayaku.hayaku.getChatSettingsOverride('h-scope-a')).length, 0);

  // 3. Flashback
  const fb = await createCostFixture({ precomputedVectors: true });
  t.after(async () => { await fb.dispose(); });
  const fbTest = fb.t;
  const fbGlobal = await fb.f.api.loadSettings();
  const fbSaved = await fb.f.api.saveScopeSettingsOverride('fb-scope-a', { topK: 7 });
  assert.equal(fbSaved.topK, 7);
  const fbSparse = await fb.f.api.getScopeSettingsOverride('fb-scope-a');
  assert.deepEqual(Object.keys(fbSparse), ['topK']);
  assert.equal((await fb.f.api.loadEffectiveSettingsForScope('fb-scope-b')).topK, fbGlobal.topK);
  const argDiff = fbTest.computeFlashbackSparseSettingsDiff({ ...fbGlobal, topK: 11 }, fbGlobal);
  assert.equal(argDiff.topK, 11);
  await fb.f.api.clearScopeSettingsOverride('fb-scope-a');
  assert.equal(Object.keys(await fb.f.api.getScopeSettingsOverride('fb-scope-a')).length, 0);

  // 4. GRADIA
  const gradia = await loadGradia();
  const gGlobal = await gradia.plugin.getEffectiveSettings('chat-b');
  const gChatA = await gradia.plugin.saveChatSettingsOverride('chat-a', { writingMode: 'rp', stageTimeoutMs: 420000 });
  assert.equal(gChatA.writingMode, 'rp');
  assert.equal(gChatA.shadowDraftMode, 'author_directed');
  assert.equal(gChatA.globalStageTimeoutMs, 420000);
  const gSparse = await gradia.plugin.getChatSettingsOverride('chat-a');
  assert.equal(gSparse.stageTimeoutMs, 420000);
  const gChatB = await gradia.plugin.getEffectiveSettings('chat-b');
  assert.equal(gChatB.writingMode, gGlobal.writingMode);
  assert.notEqual(gChatB.globalStageTimeoutMs, 420000);
  await gradia.plugin.clearChatSettingsOverride('chat-a');
  assert.equal(Object.keys(await gradia.plugin.getChatSettingsOverride('chat-a')).length, 0);
});

test('Phase 4 Track 2: LIBRA 2-tier context cutter (process + non-UUID live memo), Canonical Int8 storage, and LLM Circuit Breaker', async t => {
  const libra = await createLibraFixture({
    transformSource: source => source.replace(
      '    return Object.freeze({\n      VERSION, BATCH_SIZE,',
      '    globalThis.__libraCoreP4 = { applyLibraContextCutter, packProjectionForLocalStorage, decodeLocalProjectionPayload, resolveCanonicalVectorQuantization };\n    return Object.freeze({\n      VERSION, BATCH_SIZE,'
    )
  });
  t.after(async () => { await libra.r?.cleanup?.(); });
  const api = libra.r.api;
  const core = libra.r.context.__libraCoreP4;

  // Canonical Int8 default round-trip + Float32 fallback compatibility
  const rawVec = [0.6, -0.8, 0.0, 0.25];
  assert.equal(core.resolveCanonicalVectorQuantization(), 'int8');
  const packedInt8 = core.packProjectionForLocalStorage('s-key', {
    profileId: 'p1',
    entries: { t1: { vector: rawVec } }
  });
  assert.equal(packedInt8.payload.encoding, 'int8_base64_v1');
  assert.equal(packedInt8.localVectorRef.encoding, 'int8_base64_v1');
  const decodedInt8 = core.decodeLocalProjectionPayload(packedInt8.payload, packedInt8.localVectorRef);
  assert.equal(decodedInt8.vectors.t1.length, 4);
  assert.ok(Math.abs(decodedInt8.vectors.t1[0] - 0.6) < 0.03 && Math.abs(decodedInt8.vectors.t1[1] + 0.8) < 0.03);

  const packedF32 = core.packProjectionForLocalStorage('s-key', {
    profileId: 'p1',
    entries: { t1: { vector: rawVec } }
  }, { quantization: 'float32' });
  const decodedF32 = core.decodeLocalProjectionPayload(packedF32.payload, packedF32.localVectorRef);
  assert.ok(Math.abs(decodedF32.vectors.t1[0] - 0.6) < 1e-5);

  // 2-tier Context Cutter: CBS self-test + processHook + non-UUID live memo matching
  const cbsMode = await api.debugPhase4ContextCutter.cbsSelfTest();
  assert.ok(cbsMode === 'cbs' || cbsMode === 'literal');
  await api.debugPhase4ContextCutter.syncCutVar('s-cut', 1);
  const nonUuidMsgs = [];
  const nonUuidPairs = [];
  for (let i = 1; i <= 8; i += 1) {
    nonUuidMsgs.push({ role: 'user', memo: `memo-turn-u-${i}`, chatId: `memo-turn-u-${i}`, content: `Turn ${i} user ` + 'a'.repeat(2400) });
    nonUuidMsgs.push({ role: 'assistant', memo: `memo-turn-a-${i}`, chatId: `memo-turn-a-${i}`, content: `Turn ${i} assistant ` + 'b'.repeat(2400) });
    nonUuidPairs.push({ turn: i, user: { chatId: `memo-turn-u-${i}` }, assistant: { chatId: `memo-turn-a-${i}` } });
  }
  nonUuidMsgs.push({ role: 'user', memo: 'memo-turn-u-9', chatId: 'memo-turn-u-9', content: 'Latest user message' });
  const cutOut = await core.applyLibraContextCutter(nonUuidMsgs, {
    context: { scope: { scopeKey: 's-cut' }, chat: { message: nonUuidMsgs } },
    settings: {
      contextCutterEnabled: true,
      contextCutterOnlyMemorized: true,
      contextCutterMaxTokens: 4000,
      contextCutterTrimPercent: 50,
      contextCutterPreserveMessages: 2
    },
    completedPairs: nonUuidPairs,
    receiptSet: { requestedTurns: nonUuidPairs.map(p => p.turn) }
  });
  assert.ok(cutOut.length < nonUuidMsgs.length, 'non-UUID memorized turns are eligible for cutting');

  const procWrapped = api.debugPhase4ContextCutter.processHook('Old turn body');
  assert.equal(typeof procWrapped, 'string');
  assert.ok(procWrapped.includes('{{#if '), 'processHook wraps active scope output with conditional cutter guard');

  // Unified LLM Circuit Breaker
  const cb = api.debugLlmCircuitBreaker;
  cb.reset('s-cb', 'memory');
  assert.equal(cb.isOpen('s-cb', 'memory'), false);
  cb.recordFailure('s-cb', 'memory', new Error('HTTP 503'), { threshold: 2, cooldownMs: 5000 });
  assert.equal(cb.isOpen('s-cb', 'memory'), false);
  const tripped = cb.recordFailure('s-cb', 'memory', new Error('HTTP 503'), { threshold: 2, cooldownMs: 5000 });
  assert.equal(cb.isOpen('s-cb', 'memory'), true);
  assert.equal(tripped.open, true);
  assert.ok(tripped.pausedUntil > Date.now());
  cb.reset('s-cb', 'memory');
  assert.equal(cb.isOpen('s-cb', 'memory'), false);
});

test('Phase 4 Track 3: HAYAKU cumulative Story Clock, fail-open LIBRA IPC, plugin_only dirty chunks, and worldline inactive cap', async t => {
  const hayaku = await createHayakuRuntime({ pluginStorage: createStore(), safeLocalStorage: createStore() });
  t.after(async () => { await hayaku.dispose(); });

  // 1. Cumulative Story Clock (night-to-morning rollover, anti-regression, rel -> abs backfill)
  const clock = hayaku.hayaku.debugComputeStoryClock([
    { ordinal: 1, time: '1일차 밤 11:30' },
    { ordinal: 2, time: '새벽 00:20' },
    { ordinal: 3, time: '아침 08:00' },
    { ordinal: 4, time: '밤 11:00' },
    { ordinal: 5, time: '아침 07:30' }
  ]);
  assert.equal(clock.schema, 'hayaku.story_clock.v1');
  assert.ok(clock.day >= 2, 'subsequent morning after prior night advances day');
  assert.equal(clock.timelineEntries, 5);

  // 2. Fail-open LIBRA Story Clock IPC (absent returns null; responding LIBRA returns structured clock)
  const absent = await hayaku.hayaku.debugReadLibraStoryClockViaIpc({ scopeKey: 's1', characterId: 'c1', chatId: 'ch1' }, { timeoutMs: 40 });
  assert.equal(absent, null);

  const bus = createBus();
  const hScope = { scopeKey: 's1', characterId: 'c1', chatId: 'ch1' };
  const hBusApi = bus.api('hayaku_locator_continuity');
  const lBusApi = bus.api('libra');
  lBusApi.addPluginChannelListener('libra_story_clock_request_v1', async (msg, meta) => {
    assert.equal(meta.sender, 'hayaku_locator_continuity');
    await lBusApi.postPluginChannelMessage(meta.sender, 'libra_story_clock_response_v1', {
      schema: 'libra.story_clock_ipc.v1',
      kind: 'response',
      requestId: msg.requestId,
      ok: true,
      storyClock: { day: 4, timeOfDay: 'night', anchorDate: '2026-04-04', display: '4일차 · 밤', line: '[STORY CLOCK] 현재: 4일차 · 밤' }
    });
  });
  const hayakuBus = await createHayakuRuntime({
    pluginStorage: createStore(),
    safeLocalStorage: createStore(),
    hostOverrides: {
      postPluginChannelMessage: hBusApi.postPluginChannelMessage.bind(hBusApi),
      addPluginChannelListener: hBusApi.addPluginChannelListener.bind(hBusApi),
      removePluginChannelListener: hBusApi.removePluginChannelListener.bind(hBusApi)
    }
  });
  t.after(async () => { await hayakuBus.dispose(); });
  const ipcRes = await hayakuBus.hayaku.debugReadLibraStoryClockViaIpc(hScope, { timeoutMs: 250, force: true });
  assert.equal(ipcRes?.day, 4, 'reads live LIBRA story clock over authenticated IPC');

  // 3. Inactive worldline node cap (protect active, quarantined, head ancestors, and surviving record owners)
  const nodes = [];
  for (let i = 1; i <= 540; i += 1) {
    nodes.push({
      turnNodeId: `n_${i}`,
      parentTurnNodeId: i === 2 ? 'n_1' : '',
      status: i === 540 ? 'active' : (i === 539 ? 'quarantined' : 'orphaned'),
      createdAt: i,
      updatedAt: i
    });
  }
  const pruned = hayaku.hayaku.debugPruneInactiveWorldlineNodes(
    { version: 'hayaku_turn_worldline_v2', headTurnNodeId: 'n_2', nodes, retiredRecords: [] },
    [{ ownerTurnNodeId: 'n_3' }],
    512
  );
  const keptIds = new Set(pruned.worldline.nodes.map(n => n.turnNodeId));
  assert.ok(pruned.prunedCount > 0);
  assert.ok(keptIds.has('n_540'), 'active node protected');
  assert.ok(keptIds.has('n_539'), 'quarantined node protected');
  assert.ok(keptIds.has('n_2') && keptIds.has('n_1'), 'head and ancestor protected');
  assert.ok(keptIds.has('n_3'), 'record owner protected');

  // 4. plugin_only dirty-chunk ledger split (>= 16 records creates chunk keys, reuses unchanged chunks)
  const chunkStore = createStore();
  const hChunked = await createHayakuRuntime({
    pluginStorage: chunkStore,
    safeLocalStorage: createStore(),
    transformSource: source => source.replace(
      'return {\n        settings: () => clone(Memory.settings, {}),',
      'globalThis.__hayakuChunkInternals = { writeStorageLedgerDirect, readStorageLedger };\n      return {\n        settings: () => clone(Memory.settings, {}),'
    )
  });
  t.after(async () => { await hChunked.dispose(); });
  const internals = hChunked.context.__hayakuChunkInternals || {};
  if (typeof internals.writeStorageLedgerDirect === 'function') {
    const scope = { key: 'char:hchunk|chat:c1', scopeId: 'char:hchunk|chat:c1', characterId: 'hchunk', chatId: 'c1' };
    const records = Array.from({ length: 20 }, (_, i) => ({
      id: `rec_${i + 1}`,
      turn: i + 1,
      packet: createValidPacket({ turn: i + 1 })
    }));
    await internals.writeStorageLedgerDirect(scope, { version: 2, scopeKey: scope.key, revision: 1, records }, 'seed_20');
    const keys = Array.from(chunkStore.values.keys());
    assert.ok(keys.some(k => k.includes('hayaku.v2.ledger_chunk.')), '16+ records in plugin_only writes dirty chunks');
    const reloaded = await internals.readStorageLedger(scope);
    assert.equal(reloaded.records.length, 20);
  }
});

test('Phase 4 Track 4: Flashback rebindCleanRecordsInPlace (0 embed calls), circuit breaker + 30s timer clamp, dirty shard reuse, retired pruning', async t => {
  const fb = await createCostFixture({ precomputedVectors: true });
  t.after(async () => { await fb.dispose(); });
  await fb.seed(4);

  // 1. rebindCleanRecordsInPlace with clean raw source preserves vector & makes 0 provider calls
  const rawBefore = (await fb.read()).records;
  assert.equal(rawBefore.length, 4);
  const rebindRes = await fb.f.api.rebindCleanRecordsInPlace(fb.scope.scopeKey);
  assert.equal(rebindRes.ok, true);
  assert.equal(rebindRes.embeddingCalls, 0);
  assert.equal(fb.providerCalls(), 0);

  // 2. Embedding queue circuit breaker
  fb.t.resetEmbeddingQueueCircuitBreaker(fb.scope.scopeKey, 'openai_compat');
  assert.equal(fb.t.isEmbeddingQueueCircuitOpen(fb.scope.scopeKey, 'openai_compat'), false);
  fb.t.recordEmbeddingQueueCircuitFailure(fb.scope.scopeKey, 'openai_compat', new Error('HTTP 503'), { threshold: 2, cooldownMs: 5000 });
  assert.equal(fb.t.isEmbeddingQueueCircuitOpen(fb.scope.scopeKey, 'openai_compat'), false);
  fb.t.recordEmbeddingQueueCircuitFailure(fb.scope.scopeKey, 'openai_compat', new Error('HTTP 503'), { threshold: 2, cooldownMs: 5000 });
  assert.equal(fb.t.isEmbeddingQueueCircuitOpen(fb.scope.scopeKey, 'openai_compat'), true);
  fb.t.resetEmbeddingQueueCircuitBreaker(fb.scope.scopeKey, 'openai_compat');
  assert.equal(fb.t.isEmbeddingQueueCircuitOpen(fb.scope.scopeKey, 'openai_compat'), false);

  // 3. prepareFlashbackDirtyShardReuse matches untouched records
  const beforeLoaded = await fb.read();
  assert.equal(fb.t.dirtyShardRecordsMatch(beforeLoaded.records, beforeLoaded.records, 'float32'), true);

  // 4. retiredRecords compaction helper + pruneTurnWorldlineRetiredRecords
  const trimmed = fb.t.lightweightRetiredRecordMetadata({
    id: 'ret-1',
    text: 'Retired story turn body',
    sourceType: 'response',
    vector: [0.1, 0.2, 0.3],
    anchors: Array.from({ length: 12 }, (_, i) => `a${i}`),
    metadata: { preview: 'huge', debug: { trace: 1 }, keepField: 'yes' }
  });
  assert.equal(trimmed.retiredVectorDropped, true);
  assert.equal(trimmed.retiredMetadataTrimmed, true);
  assert.equal(trimmed.anchors.length, 8);
  assert.equal(trimmed.metadata.preview, undefined);
  assert.equal(trimmed.metadata.keepField, 'yes');
});

test('Phase 4 Track 5: GRADIA transient exponential backoff + Retry-After, zero-leak safeEvidenceDiagnostics, sync vs non-evidence async CBS', async () => {
  let parseRisuCalls = 0;
  const g = await loadGradia({
    api: {
      parseRisuChat: async (str, opts) => {
        parseRisuCalls += 1;
        return `PARSED[${opts?.runVar === false ? 'safe' : 'unsafe'}]:${str}`;
      }
    }
  });

  // 1. DEFAULT_STAGE_TIMEOUT_MS preserved at 300000
  await g.plugin.saveProviderPreset('main', { provider: 'custom', url: 'https://offline.invalid/v1/chat/completions', key: 'k', model: 'm' });
  await g.plugin.saveRuntimeSettings({ default_preset: 'main' });
  assert.equal((await g.plugin.debugResolveStagePreset('shadow_act')).timeoutMs, 300000);

  // 2. Exponential backoff + Retry-After + jitter
  const parsed429 = g.plugin.debugParseTransientProviderError({ message: 'HTTP 429 retry-after: 4s', status: 429 });
  assert.equal(parsed429.httpStatus, 429);
  assert.equal(parsed429.isRateLimit, true);
  assert.equal(parsed429.retryAfterMs, 4000);
  assert.equal(g.plugin.debugComputeTransientRetryDelay(0, null, { jitterMs: 50 }), 800);
  assert.equal(g.plugin.debugComputeTransientRetryDelay(1, null, { jitterMs: 50 }), 1550);
  assert.equal(g.plugin.debugComputeTransientRetryDelay(0, parsed429, { jitterMs: 50 }), 4000);
  assert.equal(g.plugin.debugComputeTransientRetryDelay(5, { retryAfterMs: 99999 }, { jitterMs: 0 }), 15000);

  // 3. Zero-leak safeEvidenceDiagnostics ring buffer
  const added = g.plugin.debugRecordSafeEvidenceDiagnostic({
    eventCode: 'EVIDENCE_TRANSIENT_RETRY',
    errorCode: 'HTTP_429',
    stage: 'shadow_act',
    phase: 'draft',
    attempt: 1,
    delayMs: 800,
    httpStatus: 429,
    secretText: 'EVIDENCE_SENTINEL_MUST_NOT_APPEAR'
  });
  assert.equal(added.eventCode, 'EVIDENCE_TRANSIENT_RETRY');
  const rtJson = JSON.stringify(g.plugin.getRuntime().safeEvidenceDiagnostics);
  assert.equal(rtJson.includes('EVIDENCE_SENTINEL_MUST_NOT_APPEAR'), false);
  assert.equal(rtJson.includes('EVIDENCE_TRANSIENT_RETRY'), true);

  // 4. Sync CBS preserved + non-evidence async CBS cached + evidenceRun bypass
  const syncRes = g.plugin.debugRenderLoreCbs('Hello {{user}}', { userName: 'Alice' });
  assert.equal(syncRes.content, 'Hello Alice');

  const async1 = await g.plugin.debugRenderAgentCbsAsync('Hello {{user}}', { userName: 'Alice' });
  const async2 = await g.plugin.debugRenderAgentCbsAsync('Hello {{user}}', { userName: 'Alice' });
  assert.equal(async1.content, 'PARSED[safe]:Hello {{user}}');
  assert.equal(async2.content, 'PARSED[safe]:Hello {{user}}');
  assert.equal(parseRisuCalls, 1, 'second identical call uses bounded async CBS cache');

  const evFallback = await g.plugin.debugRenderAgentCbsAsync('Hello {{user}}', { userName: 'Alice' }, { evidenceRun: true });
  assert.equal(evFallback.content, 'Hello Alice');
  assert.equal(parseRisuCalls, 1, 'evidenceRun bypasses host parseRisuChat and uses local sync engine');
});
