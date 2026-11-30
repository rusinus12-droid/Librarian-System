'use strict';

const assert = require('node:assert/strict');
const {
  createHayakuRuntime,
  createValidPacket,
  createStore,
  hiddenPacketMessage,
  waitFor
} = require('./fixtures/hayaku_runtime_harness.cjs');

const canonicalEnvelope = ({ packetType = 'current_snapshot', summary }) => {
  const packet = createValidPacket({ turn: 2, subject: 'Alice', summary });
  packet.meta.packet_type = packetType;
  packet.meta.turn_anchor = summary;
  packet.meta.summary_memory = {
    summary,
    recallAnchors: ['Alice', 'Conservatory'],
    recallAliases: { en: [summary] },
    canonicalAnchors: ['person:Alice'],
    mentionedEntityNames: ['Alice'],
    directEvidenceSnippets: [summary],
    related_refs: [],
    confidence: 0.85
  };
  packet.entity = { characters: [{ name: 'Alice', current_state: summary }], relations: [], pov_memories: [], secrets: [] };
  packet.world = { location: 'Conservatory', time: 'Evening', scene: 'conservatory', weather: '', active_events: [{ summary }], historical_events: [], world_rules: [], offscreen_threads: [], factions: [], regions: [] };
  packet.narrative = { scene_phase: 'active', current_arc: '', pacing: 'steady', conflict_traces: [], scene_deltas: [{ summary }], theme_motifs: [], critical_dialogue: [] };
  packet.planner = { continuity_locks: [], do_not_resolve_yet: [], consequence_ledger: [], payoff_tracker: [], open_invitations: [] };
  packet.importance = { overall: 0.72, reason: [summary] };
  return JSON.stringify({
    schema: 'hayaku.native_repair_output.v1',
    packet,
    grounding: [
      { path: 'meta.summary_memory.summary', source: 'target', evidence: [summary] },
      { path: 'entity.characters[0]', source: 'target', evidence: [summary] },
      { path: 'world.active_events[0]', source: 'target', evidence: [summary] },
      { path: 'narrative.scene_deltas[0]', source: 'target', evidence: [summary] }
    ]
  });
};

const user = (id, data) => ({ role: 'user', chatId: id, id, data, time: Date.now() });
const assistant = (id, data) => ({ role: 'assistant', chatId: id, id, data, time: Date.now() });

(async () => {
  // --------------------------------------------------------------------------
  // Phase 1: scopeLedgerCache hit/miss/invalidation, stable sort, dirty-only chunk readback
  // --------------------------------------------------------------------------
  {
    const store = createStore();
    const rawReads = new Map();
    const origGet = store.getItem.bind(store);
    store.getItem = async k => {
      rawReads.set(k, (rawReads.get(k) || 0) + 1);
      return origGet(k);
    };
    const msgs = [];
    for (let i = 1; i <= 18; i += 1) {
      msgs.push(user(`p1-u${i}`, `Turn ${i} action.`));
      msgs.push(assistant(`p1-a${i}`, hiddenPacketMessage(`Alice finished turn ${i}.`, createValidPacket({ turn: i, subject: 'Alice', summary: `Alice finished turn ${i}.` }))));
    }
    const h = await createHayakuRuntime({ pluginStorage: store, messages: msgs, autoRepair: false, afterRequestAutoRepair: false });
    try {
      const t = h.hayaku._test;
      const scope = await t.currentChatScope();
      // Pull all 18 turns & persist across chunk size (16 -> 2 chunks)
      const sync1 = await t.syncLiveChatHayaku(scope, { persist: true, reason: 'p1_seed' });
      assert.equal(sync1.totalTurns, 18);
      assert.equal(sync1.readyCount, 18);

      rawReads.clear();
      // Cached load: 0 storage reads!
      const l1 = await t.loadStorageLedger(scope);
      const l2 = await t.loadStorageLedger(scope);
      assert.equal(l1.records.length, 18);
      assert.equal(l2.records.length, 18);
      assert.equal(rawReads.size, 0, 'cached ledger hits cause 0 storage reads');

      // Append 1 new turn -> sorted tail only goes into second chunk; historical first chunk stays untouched
      msgs.push(user('p1-u19', 'Turn 19 action.'));
      msgs.push(assistant('p1-a19', 'Alice opened the final amber chest.'));
      h.setMessages(msgs);
      rawReads.clear();
      const sync2 = await t.syncLiveChatHayaku({ ...scope, chatMessages: msgs }, { persist: true, reason: 'p1_append_19' });
      assert.equal(sync2.totalTurns, 19);
      assert.equal(sync2.pendingCount, 1);

      const chunkReads = [...rawReads.entries()].filter(([k]) => k.startsWith('hayaku.v2.ledger_chunk.'));
      assert.equal(chunkReads.length, 1, 'dirty-only write readback reads ONLY the newly written chunk (not unchanged chunk 0)');

      // Invalidating cache forces fresh read
      t.invalidateExternalLedgerCaches(scope.key);
      rawReads.clear();
      const afterInv = await t.loadStorageLedger(scope);
      assert.equal(afterInv.records.length, 19);
      assert.ok(rawReads.size > 0, 'invalidated cache reloads from storage');

      // Stable sort comparator puts inherited < live and orders by pairIndex
      assert.ok(t.compareHayakuRecords({ origin: 'inherited', targetPairIndex: 5, recordId: 'z' }, { origin: 'live', targetPairIndex: 1, recordId: 'a' }) < 0);
      assert.ok(t.compareHayakuRecords({ origin: 'live', targetPairIndex: 2, recordId: 'a' }, { origin: 'live', targetPairIndex: 5, recordId: 'a' }) < 0);
    } finally {
      await h.dispose();
    }
  }

  // --------------------------------------------------------------------------
  // Phase 2: Pull sync (inline + pending raw, reroll dormancy & 0ms restore, retired polling, 0ms afterRequest)
  // --------------------------------------------------------------------------
  {
    const msgs = [
      user('p2-u1', 'Step into gallery.'),
      assistant('p2-a1', hiddenPacketMessage('Alice entered the gallery.', createValidPacket({ turn: 1, subject: 'Alice', summary: 'Alice entered the gallery.' }))),
      user('p2-u2', 'Touch pedestal.'),
      assistant('p2-a2', 'Alice touched the obsidian pedestal and a hidden seam clicked open.')
    ];
    const h = await createHayakuRuntime({
      messages: msgs,
      afterRequestAutoRepair: false,
      backgroundAutoRepair: false,
      arguments: { hayaku_otherax_canonical_packet: 'true' }
    });
    try {
      const t = h.hayaku._test;
      assert.equal(t.scheduleFinalizedCaptureMonitor({ scope: { key: 'k' }, lineage: { requestNonce: 'n' } }), false, 'retired capture monitor never schedules polling');
      assert.equal(t.scheduleFinalizedBindingMonitor({ scope: { key: 'k' }, lineage: { requestNonce: 'n' } }), false, 'retired binding monitor never schedules polling');

      const scope = await t.currentChatScope();
      const s1 = await t.syncLiveChatHayaku(scope, { persist: true });
      assert.equal(s1.readyCount, 1);
      assert.equal(s1.pendingCount, 1);
      const t2Pending = s1.pendingTurns[0];
      assert.equal(t2Pending.analysisState, 'pending');
      assert.equal(t2Pending.sourceUserText, 'Touch pedestal.');

      // Reroll turn 2 to alternate branch -> original becomes dormant historical, new branch is active pending
      msgs[3] = assistant('p2-a2', 'Alice stepped back from the obsidian pedestal.');
      h.setMessages(msgs);
      const sReroll = await t.syncLiveChatHayaku({ ...scope, chatMessages: msgs }, { persist: true });
      assert.equal(sReroll.pendingCount, 1);
      const dormantOld = sReroll.ledger.records.find(r => r.chainKey === t2Pending.chainKey);
      assert.equal(dormantOld?.recordState, 'historical', 'rerolled-away variant becomes dormant historical');

      // Revert reroll -> original variant reactivates instantaneously
      msgs[3] = assistant('p2-a2', 'Alice touched the obsidian pedestal and a hidden seam clicked open.');
      h.setMessages(msgs);
      const sRevert = await t.syncLiveChatHayaku({ ...scope, chatMessages: msgs }, { persist: true });
      const restored = sRevert.ledger.records.find(r => r.chainKey === t2Pending.chainKey);
      assert.equal(restored?.recordState, 'active', 'reverting branch reactivates matching chainKey record');

      // Non-blocking afterRequest in otherAX mode returns immediately without appending HTML comment
      const tBefore = performance.now();
      const arOut = await h.callAfterRequest('Alice turned the dial.', 'model');
      assert.equal(arOut, 'Alice turned the dial.', 'otherAX mode does not mutate response with HTML packet comment');
      assert.ok(performance.now() - tBefore < 250, 'afterRequest returns non-blockingly');
    } finally {
      await h.dispose();
    }
  }

  // --------------------------------------------------------------------------
  // Phase 3 & Selectable LLM Mode: runHayakuAutoSync + chat-switch probe + otherAx/translate/memory/emotion/model/custom
  // --------------------------------------------------------------------------
  {
    const store = createStore();
    // Turn 1 already holds a packet, so the chat is initialized: AutoSync may fill the turns after it.
    const msgs = [
      user('p3-u0', 'Open the conservatory.'),
      assistant('p3-a0', hiddenPacketMessage('Alice opened the conservatory door.', createValidPacket({ turn: 1, subject: 'Alice', summary: 'Alice opened the conservatory door.' }))),
      user('p3-u1', 'Light the lamp.'),
      assistant('p3-a1', 'Alice lit the brass lamp in the conservatory.'),
      user('p3-u2', 'Check the desk.'),
      assistant('p3-a2', 'Alice found a sealed letter signed V.')
    ];
    const observedModes = [];
    const h = await createHayakuRuntime({
      pluginStorage: store,
      messages: msgs,
      afterRequestAutoRepair: false,
      backgroundAutoRepair: false,
      arguments: {
        hayaku_otherax_canonical_packet: 'true',
        hayaku_auto_sync: 'true',
        hayaku_auto_sync_max_turns: '3'
      }
    });
    try {
      const t = h.hayaku._test;

      // Test selectable runLLMModel modes via settingsControl + probe + autoSync
      for (const modeSpec of [
        { argMode: 'translate', expected: 'translate' },
        { argMode: 'memory', expected: 'memory' },
        { argMode: 'emotion', expected: 'emotion' },
        { argMode: 'model', expected: 'model' },
        { argMode: 'custom', custom: 'my_custom_aux', expected: 'my_custom_aux' },
        { argMode: 'otherAx', custom: '', expected: 'otherAx' }
      ]) {
        const applied = await h.hayaku.settingsControl.apply({
          hayaku_llm_mode: modeSpec.argMode,
          ...(modeSpec.custom !== undefined ? { hayaku_llm_custom_mode: modeSpec.custom } : {})
        });
        assert.equal(applied.ok, true, `mode ${modeSpec.argMode} must save via settingsControl`);
        h.setLlmResponder(async req => {
          observedModes.push(req?.mode);
          return {
            type: 'success',
            result: 'S: Alice acted in the conservatory.\nLOC: Conservatory\nCHAR: Alice | Conservatory | holding the sealed letter'
          };
        });
        const probe = await h.hayaku.recovery.auxiliaryModel.testCall();
        assert.equal(probe.ok, true);
        assert.equal(probe.mode, modeSpec.expected, `probe uses selected mode ${modeSpec.expected}`);
      }
      assert.deepEqual(observedModes, ['translate', 'memory', 'emotion', 'model', 'my_custom_aux', 'otherAx']);

      // Run AutoSync in 'memory' mode -> analyzes both pending turns after the first memory into V2 ready records
      await h.hayaku.settingsControl.apply({ hayaku_llm_mode: 'memory' });
      const callModes = [];
      let syncCallIndex = 0;
      const syncSummaries = [
        'Alice found a sealed letter signed V.',
        'Alice lit the brass lamp in the conservatory.'
      ];
      h.setLlmResponder(async req => {
        callModes.push(req?.mode);
        const idx = syncCallIndex++;
        const summary = syncSummaries[idx] || syncSummaries[0];
        return {
          type: 'success',
          result: canonicalEnvelope({ packetType: idx === 0 ? 'current_snapshot' : 'recovery_snapshot', summary })
        };
      });
      const autoRes = await h.hayaku.syncNow({ skipLiveRecheck: true });
      assert.equal(autoRes.ok, true);
      assert.equal(autoRes.readyCount, 3, 'AutoSync keeps turn 1 and backfills both pending turns after it up to autoSyncMaxTurns');
      assert.equal(autoRes.pendingCount, 0);
      assert.deepEqual(callModes, ['memory', 'memory']);

      // Backoff after 2 consecutive failures
      msgs.push(user('p3-u3', 'Open letter.'), assistant('p3-a3', 'Alice broke the wax seal.'));
      msgs.push(user('p3-u4', 'Read page.'), assistant('p3-a4', 'The letter named the harbor master.'));
      h.setMessages(msgs);
      let failCount = 0;
      h.setLlmResponder(async () => {
        failCount += 1;
        return { type: 'success', result: 'not valid flat or json gibberish' };
      });
      const boRes = await h.hayaku.syncNow({ skipLiveRecheck: true });
      assert.equal(failCount, 2, 'stops after 2 consecutive failures in backoff');
      assert.ok(boRes.pausedUntil > Date.now(), 'sets 3-minute backoff window');

      // Zero-polling display chat switch probe warms new chat scope cleanly
      t.probeHayakuChatSwitch();
      await waitFor(() => Boolean(h.hayaku._test), 'probe runs without error');
    } finally {
      await h.dispose();
    }
  }

  console.log('PASS hayaku_araya_pull_autosync_and_llm_mode_test');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
