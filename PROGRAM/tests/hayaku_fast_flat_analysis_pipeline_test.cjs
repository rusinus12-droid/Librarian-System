'use strict';

const assert = require('node:assert/strict');
const {
  createHayakuRuntime,
  createValidPacket,
  createStore,
  hiddenPacketMessage
} = require('./fixtures/hayaku_runtime_harness.cjs');

const user = (id, data) => ({ role: 'user', chatId: id, id, data, time: Date.now() });
const assistant = (id, data) => ({ role: 'assistant', chatId: id, id, data, time: Date.now() });

(async () => {
  // 1. Canonical JSON authoring contract restored + compactNativeWireContext helper & lineage preservation
  {
    const runtime = await createHayakuRuntime({ messages: [] });
    try {
      const t = runtime.hayaku._test;
      for (const kind of ['cold_start', 'incremental_recovery', 'after_request_recovery']) {
        const prompt = t.nativePacketAuthoringPrompt(kind, { memoryLanguage: 'ko' });
        assert.match(prompt.primary, /\[HAYAKU CANONICAL PACKET AUTHORING CONTRACT\]/);
        assert.match(prompt.primary, /hayaku\.native_repair_output\.v1/);
        assert.match(prompt.primary, /meta\.summary_memory\.recallAliases/);
        assert.match(prompt.primary, /meta\.summary_memory\.canonicalAnchors/);
        assert.doesNotMatch(prompt.primary, /OUTPUT FORMAT — FLAT LINES ONLY/);
      }

      const longPrior = [
        'Turn 1: very old preamble ' + 'x'.repeat(800),
        'Turn 2: ' + 'y'.repeat(1200) + ' 아리스가 촛불을 켰다.'
      ].join('\n\n---\n\n');
      const compactCtx = t.compactNativeWireContext(longPrior, 700);
      assert.ok(compactCtx.length <= 700, `compact context <= 700 chars (got ${compactCtx.length})`);
      assert.ok(!compactCtx.includes('very old preamble'), 'only the most recent prior turn is retained');
      assert.ok(compactCtx.includes('아리스가 촛불을 켰다.'), 'tail of most recent turn is preserved');

      const userPrompt = t.nativeAnalysisUserPrompt({
        kind: 'completed_turn',
        text: '[Turn 3]\n아리스가 금고를 열었다.',
        nativeOutputSchema: 'hayaku.native_repair_output.v1',
        requiredLineage: { logical_turn_id: 'lt-1', request_nonce: 'rn-1' }
      }, longPrior);
      assert.ok(userPrompt.includes('[REQUIRED META.LINEAGE — copy exactly]'), 'user prompt preserves required lineage');
      assert.ok(userPrompt.includes('hayaku.native_repair_output.v1 envelope now'), 'user prompt requests canonical JSON envelope');
    } finally {
      await runtime.dispose();
    }
  }

  // 2. Korean & English flat-line single-turn parsing, local quote & name verification
  {
    const runtime = await createHayakuRuntime({ messages: [] });
    try {
      const t = runtime.hayaku._test;
      const chunk = {
        turn: 4,
        kind: 'completed_turn',
        text: 'User: 금고 안쪽을 살펴본다.\nAssistant: 아리스가 녹슨 쇠열쇠를 집어 들며 "절대 뒤를 돌아보지 마"라고 속삭였다. 밖에서는 비가 세차게 내렸다.',
        assistantText: '아리스가 녹슨 쇠열쇠를 집어 들며 "절대 뒤를 돌아보지 마"라고 속삭였다. 밖에서는 비가 세차게 내렸다.',
        requiredLineage: {
          parent_turn_node_id: 'p-3',
          logical_turn_id: 'lt-4',
          request_nonce: 'rn-4',
          identity_version: 2,
          lineage_schema: 'hayaku.lineage.v2',
          turn_owner_key: 'owner-4',
          generation_attempt_id: 'gen-4'
        }
      };
      const flatResponse = [
        'S: 아리스가 금고에서 쇠열쇠를 회수하고 뒤돌아보지 말라고 경고했다.',
        'LOC: 지하 금고 | TIME: 폭우 내리는 밤 | SCENE: 금고 탐색',
        'CHAR: 아리스 | 지하 금고 | 녹슨 쇠열쇠를 집어 들며 경고함',
        'CHAR: Bob | 지하 금고 | 컨텍스트에만 있는 인물은 걸러져야 함',
        'REL: 아리스 -> 플레이어 | 경계하며 지시를 내림',
        'EVENT: 아리스가 녹슨 쇠열쇠를 확보함',
        'RULE: 금고 밖은 밤사이 폭우가 쏟아지는 중임',
        'SECRET: 아리스 | 뒤를 돌아보면 안 되는 이유를 알고 있음',
        'LOCK: 절대 뒤를 돌아보지 말아야 함',
        'OPEN: 쇠열쇠로 열 수 있는 다음 문을 찾을지 결정 필요',
        'QUOTE: 아리스 | "절대 뒤를 돌아보지 마"',
        'QUOTE: 아리스 | "원문에 존재하지 않는 가짜 대사"',
        'IMP: 0.85 | 핵심 열쇠 획득 및 경고'
      ].join('\n');

      const pkt = t.parseHayakuFastFlatPacket(flatResponse, 'after_request_recovery', chunk);
      assert.ok(pkt, 'flat response must parse cleanly');
      assert.equal(pkt.meta.schema, 'hayaku_packet_v1');
      assert.equal(pkt.meta.packet_schema_rev, 2);
      assert.equal(pkt.meta.packet_type, 'current_snapshot');
      assert.equal(pkt.meta.analysis_wire_format, 'hayaku_fast_flat_v1');
      assert.deepEqual(JSON.parse(JSON.stringify(pkt.meta.lineage)), chunk.requiredLineage);
      assert.equal(pkt.entity.characters.length, 1, 'Korean particle-inflected 아리스가 matches 아리스, CONTEXT-only Bob dropped');
      assert.equal(pkt.entity.characters[0].name, '아리스');
      assert.equal(pkt.entity.relations.length, 1);
      assert.equal(pkt.world.location, '지하 금고');
      assert.equal(pkt.world.time, '폭우 내리는 밤');
      assert.equal(pkt.world.active_events.length, 1);
      assert.equal(pkt.world.world_rules.length, 1);
      assert.equal(pkt.entity.secrets.length, 1);
      assert.equal(pkt.planner.continuity_locks.length, 1);
      assert.equal(pkt.planner.open_invitations.length, 1);
      assert.equal(pkt.narrative.critical_dialogue.length, 1, 'ungrounded fake quote dropped, exact quote kept');
      assert.equal(pkt.narrative.critical_dialogue[0].text, '절대 뒤를 돌아보지 마');
      assert.equal(pkt.importance.overall, 0.85);

      // Quiet turn (only S + LOC) still receives a scene_delta so stateAuthority stays true
      const quietPkt = t.parseHayakuFastFlatPacket('S: Quiet walk down the corridor.\nLOC: Stone Hall', 'after_request_recovery', {
        turn: 5,
        text: 'Alice walked quietly down the stone hall.',
        assistantText: 'Alice walked quietly down the stone hall.',
        requiredLineage: chunk.requiredLineage
      });
      const admitted = t.admitHayakuPacketRecords(quietPkt, 'after_request_recovery', { text: 'Alice walked quietly down the stone hall.' }, {}, null);
      assert.equal(admitted.meta.record_admission.status, 'complete');
      assert.equal(admitted.meta.stateAuthority, true);
    } finally {
      await runtime.dispose();
    }
  }

  // 3. Full after_request_recovery (otherAX canonical mode) E2E with fast flat LLM output
  {
    const assistantText = 'Alice unlocked the cedar box and found a silver compass.';
    const rows = [user('ff-u1', 'I open the cedar box.')];
    const pluginStorage = createStore();
    await pluginStorage.setItem('hayaku.v2.settings.source-tracking.v1', JSON.stringify({ mode: 'off', epoch: 0 }));
    const h = await createHayakuRuntime({
      pluginStorage,
      messages: rows,
      afterRequestAutoRepair: false,
      backgroundAutoRepair: false,
      arguments: { hayaku_otherax_canonical_packet: 'true' }
    });
    try {
      h.hayaku._test.stopWorldlineTopologyObserver();
      await h.callBeforeRequest([{ role: 'user', chatId: 'ff-u1', id: 'ff-u1', content: 'I open the cedar box.' }], 'model');
      let capturedMessages = null;
      h.setLlmResponder(async req => {
        capturedMessages = req?.messages || [];
        return {
          type: 'success',
          result: [
            'S: Alice unlocked the cedar box and found a silver compass.',
            'LOC: Cedar Study | TIME: Evening | SCENE: study',
            'CHAR: Alice | Cedar Study | unlocked the cedar box and took the silver compass',
            'EVENT: Alice found a silver compass inside the cedar box'
          ].join('\n')
        };
      });
      const response = await h.callAfterRequest(assistantText, 'model');
      assert.equal(response, assistantText, 'otherAX mode returns immediately without mutating chat response');
      rows.push(assistant('ff-a1', response));
      h.setMessages(rows);
      await h.hayaku._test.processRisuChatOutputEvent({ char: h.character, chat: h.chat, characterIndex: 0, chatIndex: 0, messageIndex: 1 }, { awaitSync: true });
      assert.ok(capturedMessages && /\[HAYAKU CANONICAL PACKET AUTHORING CONTRACT\]/.test(capturedMessages[0].content), 'system prompt uses canonical authoring contract');
      let captured = null;
      for (const started = Date.now(); !captured && Date.now() - started < 10000; await new Promise(r => setTimeout(r, 40))) {
        captured = Array.from((await h.hayaku.ledger.inspect({ includeRecords: true })).records || [])
          .find(r => r.recordState === 'active' && r.analysisState !== 'pending' && Number(r.targetPairIndex) === 1) || null;
      }
      assert.ok(captured, 'V2 packet converted from fast flat fallback output is durably captured');
      assert.equal(captured.packetAuthor, 'otherax_canonical');
      assert.ok(captured.ownerTurnNodeId, 'captured record is bound to active worldline node');
    } finally {
      await h.dispose();
    }
  }

  // 4. Cold-start multi-unit flat batch parsing & execution + duplicate ordinal detection
  {
    const runtime = await createHayakuRuntime({
      autoRepair: false,
      messages: [
        user('b-u1', 'Enter the hall.'),
        assistant('b-a1', 'Alice stepped into the lantern hall.'),
        user('b-u2', 'Check the map.'),
        assistant('b-a2', 'Alice unrolled the sea chart on the oak table.')
      ]
    });
    try {
      const t = runtime.hayaku._test;
      const units = [
        { ordinal: 1, turn: 1, startTurn: 1, endTurn: 1, kind: 'completed_turn', messageIndexes: [0, 1], text: 'Alice stepped into the lantern hall.', chunkHash: 'ch-1' },
        { ordinal: 2, turn: 2, startTurn: 2, endTurn: 2, kind: 'completed_turn', messageIndexes: [2, 3], text: 'Alice unrolled the sea chart on the oak table.', chunkHash: 'ch-2' }
      ];
      runtime.setLlmResponder(async () => ({
        type: 'success',
        result: [
          '=== UNIT 2 ===',
          'S: Alice unrolled the sea chart on the oak table.',
          'LOC: Lantern Hall | TIME: Night',
          'CHAR: Alice | Lantern Hall | reading the sea chart',
          'EVENT: Sea chart laid out on the oak table',
          '',
          '=== UNIT 1 ===',
          'S: Alice entered the lantern hall.',
          'LOC: Lantern Hall',
          'CHAR: Alice | Lantern Hall | stepped inside'
        ].join('\n')
      }));
      const batchRes = await t.executeNativeColdStartBatchAttempt(units, { scopeKey: runtime.scopeKey || (await t.currentChatScope()).key });
      assert.equal(batchRes.ok, true, `flat batch must succeed: ${JSON.stringify(batchRes.failures)}`);
      assert.equal(batchRes.results.length, 2);
      const u1 = batchRes.results.find(r => r.unit.ordinal === 1);
      const u2 = batchRes.results.find(r => r.unit.ordinal === 2);
      assert.equal(u1.analyzed.packet.meta.packet_type, 'cold_start_snapshot');
      assert.equal(u1.analyzed.packet.entity.characters[0].name, 'Alice');
      assert.equal(u2.analyzed.packet.world.active_events.length, 1);

      const dupBatch = t.parseHayakuFastFlatBatch('=== UNIT 1 ===\nS: One\n=== UNIT 1 ===\nS: Dup');
      assert.ok(dupBatch && dupBatch.duplicateOrdinals.has(1), 'duplicate flat batch ordinal must be flagged');
    } finally {
      await runtime.dispose();
    }
  }

  // 5. Legacy JSON backward compatibility + <Thoughts>-only reasoning rejection
  {
    const legacyPacket = createValidPacket({ turn: 2, subject: 'Alice', summary: 'Alice opened the door.' });
    const legacyEnvelope = JSON.stringify({
      schema: 'hayaku.native_repair_output.v1',
      packet: legacyPacket,
      grounding: [
        { path: 'meta.summary_memory.summary', source: 'target', evidence: ['Alice opened the door.'] },
        { path: 'entity.characters[0]', source: 'target', evidence: ['Alice opened the door.'] }
      ]
    });
    const rtLegacy = await createHayakuRuntime({
      autoRepair: false,
      messages: [
        user('l-u1', 'Step in.'),
        assistant('l-a1', hiddenPacketMessage('Alice stepped in.', createValidPacket({ turn: 1 }))),
        user('l-u2', 'Open door.'),
        assistant('l-a2', 'Alice opened the door.')
      ],
      llmResponder: async () => ({ type: 'success', result: legacyEnvelope })
    });
    try {
      const scope = await rtLegacy.hayaku._test.currentChatScope();
      const analyzed = await rtLegacy.hayaku._test.executeNativeAnalysisAttempt('incremental_recovery', {
        turn: 2,
        startTurn: 2,
        endTurn: 2,
        targetPairIndex: 2,
        kind: 'completed_turn',
        text: 'Alice opened the door.',
        assistantText: 'Alice opened the door.',
        chunkHash: 'legacy-fallback-chunk'
      }, { scopeKey: scope.key, preserveFailure: false });
      assert.equal(analyzed.ok, true);
      assert.equal(analyzed.packet.meta.packet_type, 'recovery_snapshot');
    } finally {
      await rtLegacy.dispose();
    }

    const rtReason = await createHayakuRuntime({
      autoRepair: false,
      messages: [
        user('r-u1', 'Enter.'),
        assistant('r-a1', hiddenPacketMessage('Entered.', createValidPacket({ turn: 1 }))),
        user('r-u2', 'Look.'),
        assistant('r-a2', 'Alice looked around.')
      ],
      llmResponder: async () => ({ type: 'success', result: '<Thoughts>Only thinking prose here, no visible output.</Thoughts>' })
    });
    try {
      const res = await rtReason.hayaku.recovery.repairNow();
      assert.equal(res.repaired, false);
    } finally {
      await rtReason.dispose();
    }
  }

  console.log('PASS hayaku_fast_flat_analysis_pipeline_test');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
