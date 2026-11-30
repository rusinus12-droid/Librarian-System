'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createFixture } = require('./fixtures/flashback_native_runtime_fixture.cjs');
const { createCostFixture, turnMessages, fixedVectorForTurn } = require('./fixtures/flashback_append_cost_fixture.cjs');

test('Scenario 1: zero-touch chat-entry auto raw sync & O(1) idempotent second run', async () => {
  const turns = Array.from({ length: 4 }, (_, i) => turnMessages(i + 1)).flat();
  const f = await createFixture({ pauseScheduledTimers: true, chat: { message: turns, messages: turns } });
  try {
    const cfg = f.api._test.normalizeSettings({
      embeddingEnabled: true,
      embeddingAutoProcess: false,
      episodeIndexEnabled: false,
      autoEpisodeIndex: false
    });
    await f.api.saveSettings(cfg);
    const scope = await f.api.resolveCurrentScope(false);

    const beforeWrites = [];
    const origSet = f.pluginStorage.setItem.bind(f.pluginStorage);
    f.pluginStorage.setItem = async (k, v) => {
      beforeWrites.push(String(k));
      return origSet(k, v);
    };

    const firstSync = await f.api._test.runFlashbackAutoSync({ reason: 'display_chat_switch', skipEmbedding: true, skipEpisodeRebuild: true });
    assert.equal(firstSync.ok, true);
    assert.equal(firstSync.stages.rawSync.ok, true);
    assert.equal(firstSync.stages.rawSync.added, 4);

    const loaded = await f.api._test.loadScopeRecords(scope.scopeKey);
    assert.equal(loaded.records.length, 4);
    for (const r of loaded.records) {
      assert.equal(r.lifecycleStatus, 'active');
      assert.equal(r.metadata?.captureAuthority?.liveConfirmed, true);
      assert.notEqual(r.metadata?.captureAuthority?.provisional, true);
    }

    beforeWrites.length = 0;
    const secondSync = await f.api._test.syncLiveChatRaw(scope, null, cfg);
    assert.equal(secondSync.ok, true);
    assert.equal(secondSync.changed, false);
    assert.equal(secondSync.skipped, true);
    assert.equal(secondSync.reason, 'up_to_date');
    assert.equal(beforeWrites.length, 0, 'idempotent second sync must perform 0 storage writes');
  } finally {
    await f.dispose();
  }
});

test('Scenario 2: 128 -> 129 Pull sync dirty-shard write, dirtyOnlyReadback=true, and scopeMemoryCache hit', async () => {
  const x = await createCostFixture({ precomputedVectors: true });
  try {
    const before = await x.seed(128);
    await x.t.retireExternalRecordsForScope(x.scope, { settings: x.cfg });
    // Warm turnWorldlineLiveHash once so 128 turns are clean in worldline
    await x.t.syncLiveChatRaw(x.scope, null, x.cfg, { skipEpisodeRebuild: true });
    const head128 = (await x.f.context.__appendCost.loadScopeRecordsRaw(x.scope.scopeKey, { useCache: true }));
    assert.equal(head128.records.length, 128);

    // Append Turn 129 to live chat without calling ingestSources manually
    x.f.currentChat.message.push(...turnMessages(129, 'A'));
    x.f.currentChat.messages = x.f.currentChat.message;
    x.clearTrace();

    const syncResult = await x.t.syncLiveChatRaw(x.scope, null, x.cfg, { reason: 'risu_chat_output', captureSource: 'risu_chat_output' });
    assert.equal(syncResult.ok, true);
    assert.equal(syncResult.changed, true);
    assert.equal(syncResult.added, 1);
    assert.equal(syncResult.pureAppendOnly, true);
    assert.equal(syncResult.storagePerformance.dirtyOnlyReadback, true);
    assert.equal(syncResult.storagePerformance.verifiedShardCount, 1);

    const rawWrites = x.trace.filter(e => e.op === 'set' && e.family === 'rawShard');
    assert.equal(rawWrites.length, 1, 'only tail dirty shard is written on 128->129 Pull sync');

    // Verify warm memory cache hit with zero physical shard reads
    x.clearTrace();
    const cachedLoad = await x.f.context.__appendCost.loadScopeRecordsRaw(x.scope.scopeKey, { useCache: true });
    assert.equal(cachedLoad.records.length, 129);
    assert.equal(cachedLoad.cacheHit, true);
    assert.equal(cachedLoad.performance.cacheHit, true);
    assert.equal(cachedLoad.performance.storageReads, 0);
    assert.equal(x.trace.filter(e => e.op === 'get' && e.family === 'rawShard').length, 0);
    assert.equal(cachedLoad.manifest.rawPageReferences[0].payloadCommitId, head128.manifest.rawPageReferences?.[0]?.payloadCommitId || head128.manifest.commitId);
  } finally {
    await x.dispose();
  }
});

test('Scenario 3: episode_index tail-shard isolation preserves prefix raw response shards', async () => {
  const x = await createCostFixture({
    precomputedVectors: true,
    settings: { episodeIndexEnabled: true, autoEpisodeIndex: true, episodeMinRecords: 4, episodeMaxRecords: 16 }
  });
  try {
    const before = await x.seed(64);
    await x.t.retireExternalRecordsForScope(x.scope, { settings: x.cfg });
    const preManifest = await x.t.loadScopeManifest(x.scope);
    const prefixCommitId = preManifest.commitId;

    x.clearTrace();
    const ep = await x.f.context.__FlashbackMemory.rebuildEpisodeIndex(x.scope);
    assert.equal(ep.rebuilt, true);
    assert.ok(ep.episodes > 0, 'episode_index records built');

    const loaded = await x.f.context.__appendCost.loadScopeRecordsRaw(x.scope.scopeKey);
    const episodes = loaded.records.filter(r => r.sourceType === 'episode_index' || r.autoEpisode);
    const responses = loaded.records.filter(r => r.sourceType === 'response');
    assert.equal(responses.length, 64);
    assert.ok(episodes.length > 0);
    assert.equal(loaded.manifest.rawPageLayout, 'flashback.raw_pages.v1');
    assert.equal(loaded.manifest.rawPageReferences[0].payloadCommitId, prefixCommitId, 'shard 0 response records stay untouched and reused');
    assert.notEqual(loaded.manifest.rawPageReferences[1].payloadCommitId, prefixCommitId, 'episode_index records isolate to tail shard');
    const shardWrites = x.trace.filter(e => e.op === 'set' && e.family === 'rawShard');
    assert.equal(shardWrites.length, 1, 'rebuilding episode_index only writes tail shard 1');
  } finally {
    await x.dispose();
  }
});

test('Scenario 4: rollback/reroll retire & vector-preserving restore + inheritedSessionHistory preservation', async () => {
  const x = await createCostFixture({ precomputedVectors: true });
  try {
    await x.seed(3);
    const baseLoaded = await x.read();
    const inheritedRecord = {
      id: 'vrm_inherited_handoff_001',
      hash: 'inherited_handoff_hash_001',
      scopeKey: x.scope.scopeKey,
      inheritedFromScopeKey: 'character:prev-chat',
      clonedFromScopeKey: 'character:prev-chat',
      inheritedSessionHistory: true,
      sourceType: 'response',
      sourceId: 'inherited:1',
      sourceHash: 'inherited_source_hash_001',
      turnIndex: 1,
      pairIndex: 1,
      chunkIndex: 0,
      chunkCount: 1,
      lifecycleStatus: 'active',
      text: 'User:\nPrevious chat question\n\n---\n\nAssistant:\nPrevious chat answer.',
      vector: fixedVectorForTurn(99),
      dim: 32,
      embeddingProvider: x.cfg.embeddingProvider,
      embeddingModel: x.cfg.embeddingModel,
      embeddingDimensions: 32,
      embeddingProfileId: x.t.embeddingProfileId(x.cfg, 32),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    await x.t.saveAllRecords([...baseLoaded.records, inheritedRecord], x.cfg, x.scope);
    await x.t.syncLiveChatRaw(x.scope, null, x.cfg, { force: true });

    const turn3Original = (await x.read()).records.find(r => Number(r.pairIndex) === 3 && !r.inheritedSessionHistory);
    assert.ok(turn3Original && turn3Original.vector.length === 32);

    // Reroll Turn 3 assistant response (same user prompt, different assistant response) -> Turn 3 A retires immediately
    const fullChat = x.f.currentChat.message.slice();
    const rerolledTurn3Assistant = { ...fullChat[5], chatId: 'gold-a-000003-v2', data: 'Variant B assistant response for turn 3.' };
    x.f.currentChat.message = [...fullChat.slice(0, 5), rerolledTurn3Assistant];
    x.f.currentChat.messages = x.f.currentChat.message;
    await x.t.syncLiveChatRaw(x.scope, null, x.cfg, { force: true });

    const afterReroll = await x.read();
    assert.ok(afterReroll.records.some(r => r.id === inheritedRecord.id && r.inheritedSessionHistory === true), 'inheritedSessionHistory survives reroll');
    const wl = await x.t.loadTurnWorldline(x.scope.scopeKey);
    assert.ok(wl.retiredRecords.some(r => r.sourceHash === turn3Original.sourceHash), 'turn 3 A moved to retiredRecords');

    // Roll back / switch back to original Turn 3 A -> restored with original vector intact & 0 provider calls
    x.f.currentChat.message = fullChat;
    x.f.currentChat.messages = x.f.currentChat.message;
    const restoreSync = await x.t.syncLiveChatRaw(x.scope, null, x.cfg, { force: true });
    assert.equal(restoreSync.restored, 1);

    const afterRestore = await x.read();
    const restoredTurn3 = afterRestore.records.find(r => r.sourceHash === turn3Original.sourceHash);
    assert.ok(restoredTurn3);
    assert.deepEqual(x.clone(restoredTurn3.vector), x.clone(turn3Original.vector), 'restored turn keeps exact retained vector');
    assert.ok(afterRestore.records.some(r => r.id === inheritedRecord.id), 'inheritedSessionHistory remains active after restore');
    assert.equal(x.providerCalls(), 0);
  } finally {
    await x.dispose();
  }
});

test('Scenario 5: unified Stage 1-4 runFlashbackAutoSync, inBefore yield, and Attention clearing', async () => {
  const turns = Array.from({ length: 6 }, (_, i) => turnMessages(i + 1)).flat();
  const f = await createFixture({
    pauseScheduledTimers: true,
    chat: { message: turns, messages: turns },
    nativeFetch: async (_url, init) => {
      const body = JSON.parse(init.body);
      const inputs = Array.isArray(body.input) ? body.input : [body.input];
      return {
        ok: true,
        status: 200,
        async json() {
          return { data: inputs.map((_, index) => ({ index, embedding: [1, 0, 0, 0] })) };
        }
      };
    }
  });
  try {
    await f.api._test.saveEmbeddingKeyLocal('test-key');
    const cfg = f.api._test.normalizeSettings({
      embeddingEnabled: true,
      embeddingProvider: 'openai_compat',
      embeddingModel: 'auto-sync-test-v1',
      embeddingDimensions: 4,
      embeddingUrl: 'https://fixture.invalid/v1',
      embeddingAutoProcess: true,
      episodeIndexEnabled: true,
      autoEpisodeIndex: true,
      episodeMinRecords: 4
    });
    await f.api.saveSettings(cfg);
    f.api._test.startFlashbackAttention();

    // Initially Attention shows cold_start for 6 uncaptured turns
    const initialAtt = await f.api._test.refreshFlashbackAttention();
    assert.equal(initialAtt.kind, 'cold_start');
    assert.equal(initialAtt.count, 6);

    // Yield check while beforeRequest is active
    f.api._test.Runtime.inBefore = true;
    const yielded = await f.api._test.runFlashbackAutoSync({ reason: 'test_yield' });
    assert.equal(yielded.yielded, true);
    assert.equal(yielded.reason, 'yielded_to_before_request');
    f.api._test.Runtime.inBefore = false;

    // Unified Stage 1-4 run
    const synced = await f.api._test.runFlashbackAutoSync({
      reason: 'test_full_pipeline',
      maxEmbeddingBatches: 8,
      maxEmbeddingSources: 16
    });
    assert.equal(synced.ok, true);
    assert.equal(synced.stages.rawSync.added, 6);
    assert.equal(synced.stages.embedding.ready, 6);
    assert.equal(synced.stages.episodeIndex.rebuilt, true);

    const scope = await f.api.resolveCurrentScope(false);
    const loaded = await f.api._test.loadScopeRecords(scope.scopeKey);
    assert.equal(loaded.records.filter(r => r.sourceType === 'response').length, 6);
    assert.ok(loaded.records.some(r => r.sourceType === 'episode_index' || r.autoEpisode), 'Stage 4 built episode_index');
    assert.ok(loaded.records.filter(r => r.sourceType === 'response').every(r => r.vector.length === 4 && r.embeddingReceipt?.status === 'ready'));

    // Attention clears automatically after unified auto-sync completes
    const finalAtt = await f.api._test.refreshFlashbackAttention();
    assert.equal(finalAtt.kind, '');
    assert.equal(finalAtt.count, 0);
  } finally {
    await f.dispose();
  }
});
