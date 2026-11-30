'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHayakuRuntime } = require('./fixtures/hayaku_runtime_harness.cjs');
const { fixture: createLibraFixture } = require('./fixtures/libra_unified_runtime_fixture.cjs');
const { createFixture: createFlashbackFixture } = require('./fixtures/flashback_native_runtime_fixture.cjs');
const createLibraEngine = require('../tools/libra_state_memory_engine.cjs');

const libraEngine = createLibraEngine({
  fingerprint: value => String(value || '')
});

test('Phase 2 Step 1: Shared CBS & editprocess regex preprocessing across LIBRA, HAYAKU, and Flashback', async () => {
  const sampleScripts = [
    {
      comment: 'bottom-pass',
      type: 'editprocess',
      ableFlag: true,
      in: 'hero',
      out: 'HERO',
      flag: 'g<move_bottom><order -1>'
    },
    {
      comment: 'top-pass-cbs',
      type: 'editprocess',
      ableFlag: true,
      in: '{{user}}',
      out: 'the hero',
      flag: 'gi<move_top><cbs>'
    },
    {
      comment: 'skipped-prefix',
      type: 'editprocess',
      ableFlag: true,
      in: 'kept',
      out: '@@REPLACED',
      flag: 'g'
    },
    {
      comment: 'too-long',
      type: 'editprocess',
      ableFlag: true,
      in: 'a'.repeat(2005),
      out: 'b',
      flag: 'g'
    },
    {
      comment: 'invalid-regex',
      type: 'editprocess',
      ableFlag: true,
      in: '([unclosed',
      out: 'x',
      flag: 'g'
    }
  ];
  const rawInput = '{{char}} met Ari and {{specialcomment::keep me}} {{inlay::abc}} kept';
  const cbsCtx = { charName: 'Serin', userName: 'Ari' };

  // LIBRA
  const libra = await createLibraFixture();
  try {
    const api = libra.r.api;
    const cbsOut = api.debugEvalLightCbs(rawInput, cbsCtx);
    assert.ok(cbsOut.includes('Serin met Ari'), 'LIBRA evalLightCbs substitutes {{char}}');
    assert.ok(cbsOut.includes('{{specialcomment::keep me}}'), 'LIBRA evalLightCbs preserves specialcomment');
    assert.ok(cbsOut.includes('{{inlay::abc}}'), 'LIBRA evalLightCbs preserves inlay');

    const processed = api.debugPreprocessTextWithEditProcess('Ari met Serin and kept', sampleScripts, cbsCtx);
    assert.equal(processed, 'the HERO met Serin and kept', 'LIBRA applies move_top + <cbs>, skips @@/oversize/invalid, runs move_bottom');
    assert.equal(api.debugPreprocessTextWithEditProcess('Raw plain text', [], cbsCtx), 'Raw plain text', 'LIBRA no-op when scripts empty');
  } finally {
    await libra.r.cleanup();
  }

  // HAYAKU
  const hayaku = await createHayakuRuntime({ autoRepair: false, afterRequestAutoRepair: false, messages: [] });
  try {
    const ht = hayaku.hayaku._test;
    const hCbs = ht.evalLightCbs(rawInput, cbsCtx);
    assert.ok(hCbs.includes('Serin met Ari') && hCbs.includes('{{specialcomment::keep me}}') && hCbs.includes('{{inlay::abc}}'));
    const hProc = ht.preprocessHayakuProjectionText('Ari met Serin and kept', { editProcessScripts: sampleScripts, cbsCtx });
    assert.equal(hProc, 'the HERO met Serin and kept');
    assert.equal(ht.preprocessHayakuProjectionText('Raw text', { editProcessScripts: [], cbsCtx }), 'Raw text');
  } finally {
    await hayaku.dispose();
  }

  // Flashback
  const fb = await createFlashbackFixture({ arguments: { hook_recall_timeout_ms: '10000' } });
  try {
    const ft = fb.api._test;
    const fCbs = ft.evalLightCbs(rawInput, cbsCtx);
    assert.ok(fCbs.includes('Serin met Ari') && fCbs.includes('{{specialcomment::keep me}}') && fCbs.includes('{{inlay::abc}}'));
    const fProc = ft.preprocessFlashbackText('Ari met Serin and kept', sampleScripts, cbsCtx);
    assert.equal(fProc, 'the HERO met Serin and kept');
    assert.equal(ft.preprocessFlashbackText('Raw text', [], cbsCtx), 'Raw text');
  } finally {
    await fb.dispose();
  }
});

test('Phase 2 Step 2: LIBRA resolved-hook pruning, Story-Clock decay, and deterministic L1 [MACRO ARCS]', async () => {
  // 1. Resolved-hook & stale-transient pruning (storage narrative remains intact)
  const head = {
    throughTurn: 8,
    narrative: {
      primaryArcId: 'arc-main',
      momentum: '서고 침입 준비',
      arcs: [
        { id: 'arc-main', title: '왕실 서고 조사', summary: '왕실 서고의 봉인 열쇠를 추적 중', status: 'active', lastTurn: 8 },
        { id: 'arc-done', title: '아카데미 입학 시험', summary: '이미 끝난 여관 예약 사건', status: 'resolved', lastTurn: 2 }
      ],
      threads: [
        { id: 't-temp', title: '임시 경비 훅', summary: '잠시 대기하며 직후 선택지를 본다', status: 'open', lastTurn: 1 },
        { id: 't-closed', title: '종결된 여관 예약 건', summary: '완료된 예약 정리', status: 'closed', lifecycleId: 'lc-closed', resolvedTurn: 2 },
        { id: 't-durable', title: '영구 약속: 탑의 비밀 단서', summary: '봉인 열쇠 약속과 계약 단서를 밝힌다', status: 'open', lastTurn: 1 }
      ],
      closedThreads: [{ id: 't-closed', lifecycleId: 'lc-closed', title: '종결된 여관 예약 건' }],
      resolvedArcs: ['아카데미 입학 시험 아크'],
      locks: [
        { id: 'l-released', title: '구금 해제됨', summary: '이전 구금 해제', status: 'released' },
        { id: 'l-active', title: '에단 서고 출입 금지', summary: '에단 서고 출입 제한 유지', status: 'active' }
      ]
    }
  };
  const unpruned = libraEngine.stateRows(head, { includeClosed: true });
  const pruned = libraEngine.stateRows(head, { pruneResolvedHooks: true });
  const prunedTexts = pruned.map(r => r.text);
  assert.ok(unpruned.length > pruned.length, 'pruning removes closed/resolved/transient rows');
  assert.ok(prunedTexts.some(t => t.includes('봉인 열쇠')), 'active durable thread kept');
  assert.ok(prunedTexts.some(t => t.includes('출입 제한')), 'active lock kept');
  assert.ok(!prunedTexts.some(t => t.includes('종결된 여관 예약 건')), 'closed thread pruned');
  assert.ok(!prunedTexts.some(t => t.includes('아카데미 입학 시험 아크')), 'resolved arc pruned');
  assert.ok(!prunedTexts.some(t => t.includes('구금 해제됨')), 'released lock pruned');
  assert.ok(!prunedTexts.some(t => t.includes('임시 경비 훅')), 'stale transient hook pruned');
  assert.equal(head.narrative.closedThreads.length, 1, 'head.narrative remains intact in storage');

  // 2. Story-Clock decay only modulates items with base > 0
  const scCtx = { currentTurn: 10, currentStoryDay: 10, daysByTurn: { 1: 1, 9: 9 }, weight: 0.25 };
  const recentDecay = libraEngine.computeStoryClockDecay(9, scCtx);
  const distantDecay = libraEngine.computeStoryClockDecay(1, scCtx);
  assert.ok(recentDecay > distantDecay, 'more recent Story Clock day produces higher decay factor');

  const ranked = libraEngine.rankCatalog([
    { id: 'old', key: 'k-old', scopeKey: 's1', turnRange: { start: 1, end: 1 }, title: '열쇠 단서', searchText: '세린 열쇠 단서', searchTerms: ['세린', '열쇠'], recallTerms: ['열쇠'] },
    { id: 'new', key: 'k-new', scopeKey: 's1', turnRange: { start: 5, end: 5 }, title: '열쇠 단서', searchText: '세린 열쇠 단서', searchTerms: ['세린', '열쇠'], recallTerms: ['열쇠'] },
    { id: 'zero', key: 'k-zero', scopeKey: 's1', turnRange: { start: 6, end: 6 }, title: '무관', searchText: '완전히 다른 내용', searchTerms: ['무관'], recallTerms: ['무관'] }
  ], '세린 열쇠', [], 16, { storyClock: { currentTurn: 6, currentStoryDay: 10, daysByTurn: { 1: 1, 5: 10, 6: 10 }, weight: 0.25 } });
  assert.equal(ranked[0].id, 'new', 'Story Clock boosts equally relevant newer day ahead of older day');
  assert.equal(ranked[1].id, 'old', 'older relevant day stays ranked ahead of newer unrelated item (zero base score never boosted)');
  assert.equal(ranked[2].id, 'zero');

  // 3. L1 [MACRO ARCS] deterministic digest
  const libra = await createLibraFixture();
  try {
    const digest = libra.r.api.debugBuildMacroArcDigest(head, [], { maxChars: 720 });
    assert.ok(digest.startsWith('[MACRO ARCS]'), 'digest has [MACRO ARCS] header');
    assert.ok(digest.length <= 720, 'digest bounded <= 720 chars');
    assert.ok(digest.includes('봉인 열쇠'), 'active arc included');
    assert.ok(!digest.includes('이미 끝난 여관 예약 사건'), 'resolved arc excluded');
  } finally {
    await libra.r.cleanup();
  }
});

test('Phase 2 Step 3: HAYAKU compact packet profile, coalesced auto-catchup, and CAS ledger guard', async () => {
  const hayaku = await createHayakuRuntime({ autoRepair: false, afterRequestAutoRepair: false, messages: [] });
  try {
    const ht = hayaku.hayaku._test;
    const baseSettings = { promptMode: 'auto', memoryLanguage: 'ko', packetProfile: 'full' };

    // 1. Compact / critical packet profiles
    const fullSkel = ht.buildPacketRuntimeSkeletonInstruction(baseSettings, {});
    const compactSkel = ht.buildPacketRuntimeSkeletonInstruction(baseSettings, { compact: true });
    const criticalSkel = ht.buildPacketRuntimeSkeletonInstruction(baseSettings, { critical: true });
    assert.ok(compactSkel.length < fullSkel.length, 'compact skeleton is smaller than full skeleton');
    assert.ok(criticalSkel.length <= compactSkel.length, 'critical skeleton is <= compact skeleton');
    for (const skel of [compactSkel, criticalSkel]) {
      for (const marker of ['HAYAKU_STATE_PACKET_START', 'HAYAKU_STATE_PACKET_END', 'hayaku_packet_v1', 'current_snapshot']) {
        assert.ok(skel.includes(marker), `profile skeleton preserves ${marker}`);
      }
    }
    const fullSeal = ht.buildPacketTerminalCompletionSeal(baseSettings, {});
    const compactSeal = ht.buildPacketTerminalCompletionSeal(baseSettings, { compact: true });
    const criticalSeal = ht.buildPacketTerminalCompletionSeal(baseSettings, { critical: true });
    assert.ok(compactSeal.length < fullSeal.length && criticalSeal.length < compactSeal.length, 'compact/critical terminal seals are progressively leaner');
    assert.ok(compactSeal.includes('HAYAKU_STATE_PACKET_START') && criticalSeal.includes('HAYAKU_STATE_PACKET_END'), 'seals preserve delimiters');

    // 2. Coalesced auto-catchup + 2-failure 180s backoff + active model lease
    const scopeKey = 'cas_test_scope';
    ht.setModelReqLease(Date.now() + 60000);
    const leased = await ht.runCoalescedAutoCatchup(scopeKey, async () => ({ ok: true }));
    assert.equal(leased.skipped, true);
    assert.equal(leased.reason, 'model_request_lease_active', 'defers while active model request lease holds');
    ht.setModelReqLease(0);

    let releaseFirst;
    let runs = 0;
    const firstPromise = ht.runCoalescedAutoCatchup(scopeKey, () => new Promise(resolve => {
      runs += 1;
      releaseFirst = () => resolve({ ok: true });
    }));
    const coalesced = await ht.runCoalescedAutoCatchup(scopeKey, async () => {
      runs += 1;
      return { ok: true };
    });
    assert.equal(coalesced.coalesced, true, 'concurrent catchup call coalesces cleanly');
    releaseFirst();
    await firstPromise;
    await new Promise(r => setTimeout(r, 25));
    assert.equal(runs, 2, 'runs initial + one coalesced trailing pass');

    // 2 consecutive failures -> 180s backoff
    await ht.runCoalescedAutoCatchup('backoff_scope', async () => ({ ok: false, error: 'err1' }));
    await ht.runCoalescedAutoCatchup('backoff_scope', async () => ({ ok: false, error: 'err2' }));
    const blocked = await ht.runCoalescedAutoCatchup('backoff_scope', async () => ({ ok: true }));
    assert.equal(blocked.skipped, true);
    assert.equal(blocked.reason, 'catchup_backoff_active', '2 failures engage 180s backoff');

    // 3. Monotonic ledgerRevision + CAS merge + readback guard
    const t0 = Date.now();
    const persisted = {
      scopeKey,
      ledgerRevision: 3,
      updatedAt: t0 + 100,
      records: [
        { recordId: 'rec1', slotId: 'slot1', hash: 'h1', recordState: 'active' },
        { recordId: 'rec2', slotId: 'slot2', hash: 'h2', recordState: 'active' }
      ],
      slotHeads: [{ slotId: 'slot1', selectedRecordId: 'rec1', state: 'active', selectedAt: t0 }],
      tombstones: [{ slotId: 'slot9', active: true, createdAt: t0 }]
    };
    const incoming = {
      scopeKey,
      ledgerRevision: 2,
      updatedAt: t0 + 50,
      _loadedLedgerRevision: 2,
      _loadedTombstoneKeys: [],
      records: [
        { recordId: 'rec1', slotId: 'slot1', hash: 'h1', recordState: 'active' },
        { recordId: 'rec3', slotId: 'slot3', hash: 'h3', recordState: 'active' }
      ],
      slotHeads: [{ slotId: 'slot3', selectedRecordId: 'rec3', state: 'active', selectedAt: t0 + 50 }],
      tombstones: []
    };
    const merged = ht.mergeConcurrentLedgerCas(persisted, incoming);
    assert.equal(merged.ledgerRevision, 4, 'CAS merge increments monotonic ledgerRevision past latest');
    const mergedIds = new Set(merged.records.map(r => r.recordId));
    assert.ok(mergedIds.has('rec2') && mergedIds.has('rec3'), 'CAS merges concurrent non-conflicting records');
    assert.ok(merged.tombstones.some(t => t.slotId === 'slot9' && t.active), 'CAS preserves concurrent tombstone unseen at load');
    assert.ok(typeof ht.computeHayakuLedgerDigest(merged) === 'string' && ht.computeHayakuLedgerDigest(merged).length > 0);

    assert.equal(
      ht.storageLedgerReadbackSupersedesExpected(JSON.stringify({ scopeKey, ledgerRevision: 4, updatedAt: t0 }), { scopeKey, ledgerRevision: 3, updatedAt: t0 + 9999 }),
      true,
      'higher ledgerRevision supersedes stale expected revision'
    );
    assert.equal(
      ht.storageLedgerReadbackSupersedesExpected(JSON.stringify({ scopeKey, ledgerRevision: 2, updatedAt: t0 + 9999 }), { scopeKey, ledgerRevision: 3, updatedAt: t0 }),
      false,
      'lower ledgerRevision never supersedes newer expected revision'
    );
  } finally {
    await hayaku.dispose();
  }
});

test('Phase 2 Step 4: Flashback Int8 quantization/shards, Float32Array hydration, contextual scoring, and ★ pin', async () => {
  const f = await createFlashbackFixture({ arguments: { hook_recall_timeout_ms: '10000' } });
  try {
    const t = f.api._test;
    const sel = f.api._selectionTest;

    // 1. Int8 quantization accuracy (>= 0.995 cosine similarity on 768d normalized vectors)
    const dim = 768;
    const raw768 = Array.from({ length: dim }, (_, i) => Math.sin(i * 0.13) + Math.cos(i * 0.07) * 0.5);
    const norm = Math.sqrt(raw768.reduce((s, v) => s + v * v, 0));
    const unit768 = raw768.map(v => v / norm);
    const q = t.quantizeVectorInt8(unit768);
    assert.equal(q.encoding, 'int8_offset_v1');
    const dq = t.dequantizeVectorInt8(q);
    assert.ok(dq && dq.constructor?.name === 'Float32Array' && dq.length === dim);

    const cosine = (a, b) => {
      let sum = 0, na = 0, nb = 0;
      for (let i = 0; i < a.length; i += 1) { sum += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
      return sum / (Math.sqrt(na) * Math.sqrt(nb));
    };
    const qSim = cosine(unit768, dq);
    assert.ok(qSim >= 0.995, `Int8 roundtrip cosine ${qSim.toFixed(6)} >= 0.995`);
    const q8Bytes = Buffer.from(q.q8, 'base64');
    const directSim = t.cosineSimilarityInt8(unit768, q8Bytes, 0, dim, q.scale);
    assert.ok(Math.abs(directSim - qSim) < 1e-4, 'cosineSimilarityInt8 matches dequantized cosine');

    // 2. Opt-in v2 Int8 shard vs default v1 Float32 shard + Float32Array hydration
    const testRecords = [
      { id: 'vrm_q1', hash: 'h_q1', text: 'First vector record', vector: unit768 },
      { id: 'vrm_q2', hash: 'h_q2', text: 'Second vector record', vector: unit768.slice().reverse() }
    ];
    const v1Shard = t.buildFlashbackVectorShardPayload('scope_q', 'c1', 0, testRecords);
    const v2Shard = t.buildFlashbackVectorShardPayload('scope_q', 'c1', 0, testRecords, { quantization: 'int8' });
    assert.equal(v1Shard.schema, 'flashback_memory.local_vector_shard.v1', 'default stays v1 Float32');
    assert.equal(v2Shard.schema, 'flashback_memory.local_vector_shard.v2', 'opt-in emits v2 Int8');
    assert.equal(v2Shard.encoding, 'int8_offset_v1');
    assert.ok(v1Shard.byteLength >= v2Shard.byteLength * 3.5, `Int8 byteLength ${v2Shard.byteLength} is ~4x smaller than Float32 ${v1Shard.byteLength}`);

    const decodedV1 = t.decodedFlashbackVectorShard(v1Shard);
    const decodedV2 = t.decodedFlashbackVectorShard(v2Shard);
    assert.ok(decodedV1?.floats?.constructor?.name === 'Float32Array');
    assert.ok(decodedV2?.floats?.constructor?.name === 'Float32Array');
    assert.ok(t.isVectorArray(decodedV2.floats) && Array.isArray(t.toPlainVectorArray(decodedV2.floats)));

    // 3. End-to-end scope ingest, Int8 local sidecar + Float32Array hydration, contextual scoring, and ★ pin
    const cfg = t.normalizeSettings({
      ...await f.api.loadSettings(),
      embeddingProvider: 'openai_compat',
      embeddingModel: 'phase2-test',
      embeddingUrl: 'https://fixture.invalid/v1',
      embeddingDimensions: 4,
      embeddingMaxRetries: 0,
      embeddingBatchSize: 8,
      embeddingEnabled: true,
      contextualRecall: true,
      contextualRecencyWeight: 0.03,
      vectorQuantization: 'int8',
      episodeIndexEnabled: false,
      currentSceneTailEnabled: false,
      topK: 3,
      minScore: 0.45,
      mmrEnabled: true,
      mmrLambda: 0.7,
      recallContextMessages: 4
    });
    await t.saveEmbeddingKeyLocal('phase2-key');
    await f.api.saveSettings(cfg);

    let embedRequests = 0;
    const vecMap = txt => {
      const s = String(txt || '');
      if (s.includes('PINNED_SECRET')) return [0.05, 0.05, 0.05, 0.99];
      if (s.includes('OLDER_RELEVANT')) return [0.80, 0.60, 0, 0];
      if (s.includes('NEWER_RELEVANT')) return [0.80, 0.60, 0, 0];
      if (s.includes('LOW_DISTRACTOR')) return [0.2, 0.2, 0.95, 0];
      return [1, 0, 0, 0];
    };
    f.host.nativeFetch = async (_url, init) => {
      embedRequests += 1;
      const body = JSON.parse(init.body);
      const inputs = Array.isArray(body.input) ? body.input : [body.input];
      return new Response(JSON.stringify({ data: inputs.map((x, index) => ({ index, embedding: vecMap(x) })) }), { status: 200 });
    };

    f.currentChat.message = [
      { role: 'user', chatId: 'u1', data: '첫 번째 대화' },
      { role: 'assistant', chatId: 'a1', data: 'PINNED_SECRET: 탑 지하의 비밀 금고 암호는 7742이다.' },
      { role: 'user', chatId: 'u2', data: '두 번째 대화' },
      { role: 'assistant', chatId: 'a2', data: 'OLDER_RELEVANT: 세린과 에단이 서고 입구에서 촛불을 밝혔다.' },
      { role: 'user', chatId: 'u3', data: '세 번째 대화' },
      { role: 'assistant', chatId: 'a3', data: 'LOW_DISTRACTOR: 세린이라는 이름만 겹치는 무관한 메모.' },
      { role: 'user', chatId: 'u4', data: '네 번째 대화' },
      { role: 'assistant', chatId: 'a4', data: 'NEWER_RELEVANT: 세린과 에단이 서고 2층에서 촛불을 밝혔다.' }
    ];
    f.currentChat.messages = f.currentChat.message;
    await f.api.ingestLiveChatColdStart({ scope: 'current', canonical: true });

    const scope = await f.api.resolveCurrentScope();
    const loaded = await t.loadScopeRecords(scope.scopeKey);
    assert.equal(loaded.manifest.vectorStorageMode, 'local_int8_shard_v1', 'plugin_only + vectorQuantization=int8 persists local_int8_shard_v1');
    assert.ok(loaded.records.every(r => r.vector?.constructor?.name === 'Float32Array'), 'hydrated records hold Float32Array in RAM');

    // Pin the first record without triggering any embedding API call
    const pinTarget = loaded.records.find(r => r.text.includes('PINNED_SECRET'));
    assert.ok(pinTarget);
    const embedsBeforePin = embedRequests;
    const pinRes = await f.api.setRecordPinned(scope, pinTarget.id, true);
    assert.equal(pinRes.ok, true);
    assert.equal(pinRes.pinned, true);
    assert.equal(embedRequests, embedsBeforePin, 'toggling pin uses metadataOnly persistence with 0 embedding requests');

    const reloaded = await t.loadScopeRecords(scope.scopeKey);
    const reloadedPinned = reloaded.records.find(r => r.id === pinTarget.id);
    assert.equal(reloadedPinned.pinned, true, 'pinned flag persists cleanly across reload');

    // Run recall: query mentions Serin; older vs newer have identical cosine -> newer gets recency tie-breaker;
    // low distractor stays excluded (< minScore); orthogonal PINNED_SECRET bypasses gate/minScore/MMR and renders with ★
    const query = '세린이 촛불을 어디서 밝혔지?';
    const rawRecall = await sel.prepareFlashbackRecall(query, cfg, scope, { currentUser: query, liveMessages: [{ role: 'user', content: query }] });
    const olderItem = rawRecall.records.find(i => i.record.text.includes('OLDER_RELEVANT'));
    const newerItem = rawRecall.records.find(i => i.record.text.includes('NEWER_RELEVANT'));
    const distractorItem = rawRecall.records.find(i => i.record.text.includes('LOW_DISTRACTOR'));
    const pinnedItem = rawRecall.records.find(i => i.record.id === pinTarget.id);
    assert.ok(pinnedItem && pinnedItem.pinned === true, 'pinned record admitted despite orthogonal embedding');
    assert.ok(newerItem && olderItem && newerItem.score > olderItem.score, 'contextualRecencyWeight ranks newer turn ahead of identical-cosine older turn');
    assert.equal(distractorItem, undefined, 'below-minScore distractor stays filtered out even with matching name');

    const plan = sel.selectFlashbackEvidencePlan(rawRecall, cfg, 3000);
    assert.ok(plan.deliveredIds.includes(pinTarget.id), 'pinned record survives MMR & selection');
    assert.ok(/★\s*\[E\d+\]\s/.test(plan.text), 'rendered recall prefixes pinned line with ★');

    // UI manual editor listing + HTML displays ★ 고정 badge and toggle button
    const listed = await f.api.listManualEditorRecords({ scopeOverride: scope, sort: 'newest' });
    const html = t.renderManualEditorPanelHtml(listed);
    assert.ok(html.includes('data-manual-toggle-pin='), 'UI renders pin toggle button');
    assert.ok(html.includes('★ 고정됨'), 'UI renders active pinned button label');
  } finally {
    await f.dispose();
  }
});
