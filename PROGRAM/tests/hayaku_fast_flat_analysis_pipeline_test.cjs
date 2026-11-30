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

  // 2. Fast-flat parser & constants removed; flat non-JSON output is rejected
  {
    const runtime = await createHayakuRuntime({
      autoRepair: false,
      messages: [
        user('ff-u0', 'Step in.'),
        assistant('ff-a0', hiddenPacketMessage('Alice stepped in.', createValidPacket({ turn: 1 }))),
        user('ff-u0b', 'Look around.'),
        assistant('ff-a0b', 'Alice picked up a brass key.')
      ],
      llmResponder: async () => ({
        type: 'success',
        result: 'S: Alice picked up a brass key.\nLOC: Study\nCHAR: Alice | Study | holding brass key'
      })
    });
    try {
      const t = runtime.hayaku._test;
      assert.equal(t.parseHayakuFastFlatPacket, undefined, 'parseHayakuFastFlatPacket removed');
      assert.equal(t.parseHayakuFastFlatBatch, undefined, 'parseHayakuFastFlatBatch removed');
      const scope = await t.currentChatScope();
      let rejected = null;
      try {
        await t.executeNativeAnalysisAttempt('incremental_recovery', {
          turn: 2,
          startTurn: 2,
          endTurn: 2,
          targetPairIndex: 2,
          kind: 'completed_turn',
          text: 'Alice picked up a brass key.',
          assistantText: 'Alice picked up a brass key.',
          chunkHash: 'flat-rejected-chunk'
        }, { scopeKey: scope.key, preserveFailure: false });
      } catch (err) {
        rejected = err;
      }
      assert.ok(rejected, 'non-JSON flat output is rejected by executeNativeAnalysisAttempt');
    } finally {
      await runtime.dispose();
    }
  }

  // 3. Full after_request_recovery (otherAX canonical mode) E2E with canonical JSON envelope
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
      const scope = await h.hayaku._test.currentChatScope();
      const pending = h.hayaku._test.selectPendingCapture([], scope, 'model');
      const l = pending.lineage;
      const canonicalPkt = createValidPacket({ turn: 1, subject: 'Alice', summary: assistantText });
      canonicalPkt.meta.packet_type = 'current_snapshot';
      canonicalPkt.meta.turn_anchor = assistantText;
      canonicalPkt.meta.lineage = {
        parent_turn_node_id: l.parentTurnNodeId || '',
        logical_turn_id: l.logicalTurnId,
        request_nonce: l.requestNonce,
        identity_version: 2,
        lineage_schema: l.lineageSchema,
        turn_owner_key: l.turnOwnerKey,
        generation_attempt_id: l.generationAttemptId
      };
      canonicalPkt.meta.summary_memory = {
        summary: assistantText,
        recallAnchors: ['Alice', 'Cedar Study', 'silver compass'],
        recallAliases: { en: ['Alice found a silver compass.'] },
        canonicalAnchors: ['person:Alice'],
        mentionedEntityNames: ['Alice'],
        directEvidenceSnippets: [assistantText],
        related_refs: [],
        confidence: 0.9
      };
      canonicalPkt.entity = { characters: [{ name: 'Alice', current_state: 'unlocked the cedar box' }], relations: [], pov_memories: [], secrets: [] };
      canonicalPkt.world = { location: 'Cedar Study', time: 'Evening', scene: 'study', weather: '', active_events: [{ summary: assistantText }], historical_events: [], world_rules: [], offscreen_threads: [], factions: [], regions: [] };
      canonicalPkt.narrative = { scene_phase: 'active', current_arc: '', pacing: 'steady', conflict_traces: [], scene_deltas: [{ summary: assistantText }], theme_motifs: [], critical_dialogue: [] };
      canonicalPkt.planner = { continuity_locks: [], do_not_resolve_yet: [], consequence_ledger: [], payoff_tracker: [], open_invitations: [] };
      canonicalPkt.importance = { overall: 0.8, reason: [assistantText] };
      let capturedMessages = null;
      h.setLlmResponder(async req => {
        capturedMessages = req?.messages || [];
        return {
          type: 'success',
          result: JSON.stringify({
            schema: 'hayaku.native_repair_output.v1',
            packet: canonicalPkt,
            grounding: [
              { path: 'meta.summary_memory.summary', source: 'target', evidence: [assistantText] },
              { path: 'entity.characters[0]', source: 'target', evidence: [assistantText] },
              { path: 'world.active_events[0]', source: 'target', evidence: [assistantText] },
              { path: 'narrative.scene_deltas[0]', source: 'target', evidence: [assistantText] }
            ]
          })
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
      assert.ok(captured, 'V2 packet from canonical JSON envelope is durably captured');
      assert.equal(captured.packetAuthor, 'otherax_canonical');
      assert.ok(captured.ownerTurnNodeId, 'captured record is bound to active worldline node');
    } finally {
      await h.dispose();
    }
  }

  // 4. Cold-start multi-unit canonical JSON batch execution & duplicate ordinal detection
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
      const unitEntry = (unitOrdinal, turn, summary, eventText) => {
        const pkt = createValidPacket({ turn, subject: 'Alice', summary });
        pkt.meta.packet_type = 'cold_start_snapshot';
        pkt.meta.turn_anchor = summary;
        pkt.meta.summary_memory = {
          summary,
          recallAnchors: ['Alice', 'Lantern Hall'],
          recallAliases: {},
          canonicalAnchors: ['person:Alice'],
          mentionedEntityNames: ['Alice'],
          directEvidenceSnippets: [summary],
          related_refs: [],
          confidence: 0.88
        };
        pkt.entity = { characters: [{ name: 'Alice', current_state: summary }], relations: [], pov_memories: [], secrets: [] };
        pkt.world = { location: 'Lantern Hall', time: 'Night', scene: 'hall', weather: '', active_events: [{ summary: eventText }], historical_events: [], world_rules: [], offscreen_threads: [], factions: [], regions: [] };
        pkt.narrative = { scene_phase: 'active', current_arc: '', pacing: 'steady', conflict_traces: [], scene_deltas: [{ summary }], theme_motifs: [], critical_dialogue: [] };
        pkt.planner = { continuity_locks: [], do_not_resolve_yet: [], consequence_ledger: [], payoff_tracker: [], open_invitations: [] };
        pkt.importance = { overall: 0.7, reason: [summary] };
        return {
          unitOrdinal,
          packet: pkt,
          grounding: [
            { path: 'meta.summary_memory.summary', source: 'target', evidence: [summary] },
            { path: 'entity.characters[0]', source: 'target', evidence: [summary] },
            { path: 'world.active_events[0]', source: 'target', evidence: [summary] },
            { path: 'narrative.scene_deltas[0]', source: 'target', evidence: [summary] }
          ]
        };
      };
      runtime.setLlmResponder(async () => ({
        type: 'success',
        result: JSON.stringify({
          schema: 'hayaku.native_cold_start_batch.v1',
          units: [
            unitEntry(2, 2, 'Alice unrolled the sea chart on the oak table.', 'Alice unrolled the sea chart on the oak table.'),
            unitEntry(1, 1, 'Alice stepped into the lantern hall.', 'Alice stepped into the lantern hall.')
          ]
        })
      }));
      const batchRes = await t.executeNativeColdStartBatchAttempt(units, { scopeKey: runtime.scopeKey || (await t.currentChatScope()).key });
      assert.equal(batchRes.ok, true, `canonical batch must succeed: ${JSON.stringify(batchRes.failures)}`);
      assert.equal(batchRes.results.length, 2);
      const u1 = batchRes.results.find(r => r.unit.ordinal === 1);
      const u2 = batchRes.results.find(r => r.unit.ordinal === 2);
      assert.equal(u1.analyzed.packet.meta.packet_type, 'cold_start_snapshot');
      assert.equal(u1.analyzed.packet.entity.characters[0].name, 'Alice');
      assert.equal(u2.analyzed.packet.world.active_events.length, 1);

      runtime.setLlmResponder(async () => ({
        type: 'success',
        result: JSON.stringify({
          schema: 'hayaku.native_cold_start_batch.v1',
          units: [
            unitEntry(1, 1, 'Alice stepped into the lantern hall.', 'Alice stepped into the lantern hall.'),
            unitEntry(1, 1, 'Alice stepped into the lantern hall.', 'Alice stepped into the lantern hall.')
          ]
        })
      }));
      const dupRes = await t.executeNativeColdStartBatchAttempt(units, { scopeKey: runtime.scopeKey || (await t.currentChatScope()).key });
      assert.equal(dupRes.ok, false, 'duplicate JSON batch ordinal must fail');
      assert.ok(dupRes.failures.some(f => /duplicate_ordinal/i.test(f?.failure?.message || f?.failure?.code || f?.error?.message || f?.error?.code || '')), 'duplicate ordinal error recorded: ' + JSON.stringify(dupRes.failures));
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
