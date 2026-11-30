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

const canonicalEnvelope = ({ packetType = 'current_snapshot', summary, targetQuote, name = 'Alice', location = 'Hall', lineage = null } = {}) => {
  const pkt = createValidPacket({
    turn: 1,
    packetType,
    subject: name,
    summary,
    location,
    lineage
  });
  pkt.meta.summary_memory.recallAliases = {
    ko: ['앨리스가 홀에 들어감', '홀 입장'],
    en: ['Alice entered the hall']
  };
  pkt.meta.summary_memory.canonicalAnchors = [
    `person:${name}`,
    `place:${location}`,
    'event:입장'
  ];
  return JSON.stringify({
    schema: 'hayaku.native_repair_output.v1',
    packet: pkt,
    grounding: [
      { path: 'meta.summary_memory.summary', source: 'target', evidence: [targetQuote] },
      { path: 'entity.characters[0]', source: 'target', evidence: [targetQuote] },
      { path: 'world.active_events[0]', source: 'target', evidence: [targetQuote] },
      { path: 'narrative.scene_deltas[0]', source: 'target', evidence: [targetQuote] },
      { path: 'planner.continuity_locks[0]', source: 'target', evidence: [targetQuote] }
    ]
  });
};

(async () => {
  // 1. syncLiveChatHayaku advances worldline, binds ownerTurnNodeId & node slotId, and avoids futureDiscard audit hiding
  {
    const msgs = [
      user('wb-u1', 'Enter the gate.'),
      assistant('wb-a1', hiddenPacketMessage('Alice entered the stone gate.', createValidPacket({ turn: 1, subject: 'Alice', summary: 'Alice entered the stone gate.' }))),
      user('wb-u2', 'Check the altar.'),
      assistant('wb-a2', hiddenPacketMessage('Alice examined the marble altar.', createValidPacket({ turn: 2, subject: 'Alice', summary: 'Alice examined the marble altar.' })))
    ];
    const h = await createHayakuRuntime({ messages: msgs, afterRequestAutoRepair: false, backgroundAutoRepair: false });
    try {
      const t = h.hayaku._test;
      const scope = await t.currentChatScope();
      const s1 = await t.syncLiveChatHayaku(scope, { persist: true, reason: 'seed_2' });
      assert.equal(s1.readyCount, 2);
      assert.equal(s1.ledger.worldline.nodes.filter(n => n.status === 'active').length, 2);

      // Append Turn 3 with inline packet
      msgs.push(user('wb-u3', 'Open the chest.'));
      msgs.push(assistant('wb-a3', hiddenPacketMessage('Alice opened the bronze chest.', createValidPacket({ turn: 3, subject: 'Alice', summary: 'Alice opened the bronze chest.' }))));
      h.setMessages(msgs);
      const s2 = await t.syncLiveChatHayaku({ ...scope, chatMessages: msgs }, { persist: true, reason: 'append_3' });
      const headNode = s2.ledger.worldline.nodes.find(n => n.turnNodeId === s2.ledger.worldline.headTurnNodeId);
      assert.equal(headNode?.pairIndex, 3, 'worldline headTurnNodeId advances to Turn 3');
      const r3 = s2.ledger.records.find(r => Number(r.targetPairIndex) === 3 && r.recordState === 'active');
      assert.ok(r3?.ownerTurnNodeId, 'Turn 3 record has ownerTurnNodeId');
      assert.ok(String(r3?.slotId || '').startsWith('node\u0001'), `Turn 3 slotId must use node prefix, got ${r3?.slotId}`);
      assert.ok(Number(r3?.boundAt || 0) > 0, 'Turn 3 record has boundAt');

      const auditVis = t.viewerAuditCopyVisibility(s2.ledger.records, s2.ledger);
      assert.equal(auditVis.headPairIndex, 3);
      assert.equal(auditVis.hiddenIds.has(r3.recordId), false, 'latest Turn 3 record must not be hidden in audit');
    } finally {
      await h.dispose();
    }
  }

  // 2. runHayakuAutoSync binds recovered turns, emits recovery_snapshot for historical turns after the first memory, uses canonical JSON prompt, and admits full recallAliases/canonicalAnchors
  {
    const store = createStore();
    const msgs = [
      user('as-u1', 'Read the scroll.'),
      assistant('as-a1', hiddenPacketMessage('Alice read the wax-sealed scroll.', createValidPacket({ turn: 1, subject: 'Alice', summary: 'Alice read the wax-sealed scroll.' }))),
      user('as-u2', 'Enter the hall.'),
      assistant('as-a2', 'Alice stepped into the lantern hall.'),
      user('as-u3', 'Ring the bell.'),
      assistant('as-a3', 'Alice rang the silver bell in the tower.')
    ];
    const h = await createHayakuRuntime({
      pluginStorage: store,
      messages: msgs,
      afterRequestAutoRepair: true,
      backgroundAutoRepair: false,
      arguments: {
        hayaku_auto_sync: 'true',
        hayaku_auto_sync_max_turns: '3'
      }
    });
    try {
      const t = h.hayaku._test;
      const seenRequests = [];
      h.setLlmResponder(async req => {
        seenRequests.push(req);
        const userMsg = String(req?.messages?.[1]?.content || '');
        if (userMsg.includes('Alice rang the silver bell in the tower.')) {
          return {
            type: 'success',
            result: canonicalEnvelope({
              packetType: 'current_snapshot',
              summary: 'Alice rang the silver bell in the tower.',
              targetQuote: 'Alice rang the silver bell in the tower.',
              location: 'Tower',
              lineage: {}
            })
          };
        }
        return {
          type: 'success',
          result: canonicalEnvelope({
            packetType: 'recovery_snapshot',
            summary: 'Alice stepped into the lantern hall.',
            targetQuote: 'Alice stepped into the lantern hall.',
            location: 'Lantern Hall'
          })
        };
      });

      const syncRes = await h.hayaku.syncNow({ skipLiveRecheck: true });
      assert.equal(syncRes.ok, true);
      assert.equal(syncRes.readyCount, 3);
      assert.equal(syncRes.pendingCount, 0);
      assert.equal(seenRequests.length, 2, 'T2 (historical missing after the first memory T1) and T3 (latest missing) analyzed');
      for (const req of seenRequests) {
        assert.match(req.messages[0].content, /\[HAYAKU CANONICAL PACKET AUTHORING CONTRACT\]/);
        assert.match(req.messages[0].content, /recallAliases/);
      }

      const ledger = await t.loadStorageLedger(await t.currentChatScope(), { force: true });
      const rec1 = ledger.records.find(r => Number(r.targetPairIndex) === 2 && r.recordState === 'active');
      const rec3 = ledger.records.find(r => Number(r.targetPairIndex) === 3 && r.recordState === 'active');
      assert.ok(rec1 && rec3);
      assert.equal(rec1.packetType, 'recovery_snapshot', 'historical missing T2 must be recovery_snapshot, not current_snapshot');
      assert.equal(rec3.packetType, 'current_snapshot', 'latest T3 must be current_snapshot');
      assert.ok(rec1.ownerTurnNodeId && rec3.ownerTurnNodeId, 'both recovered records are bound to active worldline nodes');
      assert.ok(rec1.boundAt > 0 && rec3.boundAt > 0, 'both have boundAt');
      assert.ok(rec1.slotId.startsWith('node\u0001') && rec3.slotId.startsWith('node\u0001'), 'both use node slotId');

      const parsed1 = JSON.parse(rec1.raw);
      assert.ok(parsed1.meta?.summary_memory?.recallAliases?.ko?.length > 0, 'canonical recallAliases preserved');
      assert.ok(parsed1.meta?.summary_memory?.canonicalAnchors?.some(a => a.startsWith('place:')), 'typed canonicalAnchors preserved');
      assert.notEqual(parsed1.meta?.analysis_wire_format, 'hayaku_fast_flat_v1');

      const auditVis = t.viewerAuditCopyVisibility(ledger.records, ledger);
      assert.equal(auditVis.hiddenIds.has(rec1.recordId), false, 'T2 must not be hidden in audit');
      assert.equal(auditVis.hiddenIds.has(rec3.recordId), false, 'T3 must not be hidden in audit');

      const snapshot = t.authoritativeChatSnapshot(msgs, await t.currentChatScope());
      const reqPkts = t.storagePacketsForRequest(ledger.records, snapshot, null, ledger.scopeKey);
      const pkt1 = reqPkts.find(p => Number(p.targetPairIndex) === 2);
      assert.equal(pkt1?.recoveryTargetBound, true, 'pull_auto_sync recovery_snapshot is recognized as recoveryTargetBound');
    } finally {
      await h.dispose();
    }
  }

  // 3. Self-healing of pre-existing broken ledger (frozen worldline, unbound pull_auto_sync/pull_live_chat, tag-drifted active record, pending_raw placeholders)
  {
    const store = createStore();
    const msgs = [
      user('sh-u1', 'Step inside.'),
      assistant('sh-a1', 'Alice stepped into the dark archive.'),
      user('sh-u2', 'Light lantern.'),
      assistant('sh-a2', hiddenPacketMessage('Alice lit the brass lantern.', createValidPacket({ turn: 2, subject: 'Alice', summary: 'Alice lit the brass lantern.' }))),
      user('sh-u3', 'Open ledger.'),
      assistant('sh-a3', hiddenPacketMessage('Alice opened the dusty ledger.', createValidPacket({ turn: 3, subject: 'Alice', summary: 'Alice opened the dusty ledger.' })))
    ];
    const h = await createHayakuRuntime({
      pluginStorage: store,
      messages: msgs,
      afterRequestAutoRepair: false,
      backgroundAutoRepair: false
    });
    try {
      const t = h.hayaku._test;
      const scope = await t.currentChatScope();
      const snapshot = t.authoritativeChatSnapshot(msgs, scope);
      const p1 = snapshot.conversationPairs[0];
      const p2 = snapshot.conversationPairs[1];
      const p3 = snapshot.conversationPairs[2];

      // Build frozen 2-turn worldline while syncing first so we get real hashes and chatTopologyHash
      const seedSync = await t.syncLiveChatHayaku(scope, { persist: false, reason: 'get_real_hashes' });
      const wl2 = t.reconcileTurnWorldline(undefined, { ...snapshot, conversationPairs: [p1, p2], conversationPairCount: 2 }, scope);
      const n2 = wl2.nodes.find(n => n.pairIndex === 2);

      const rec1Raw = JSON.stringify(createValidPacket({ turn: 1, packetType: 'recovery_snapshot', subject: 'Alice', summary: 'Alice stepped into the dark archive.' }));
      const rec2Raw = JSON.stringify(createValidPacket({ turn: 2, subject: 'Alice', summary: 'Alice lit the brass lantern.' }));
      const rec3Raw = JSON.stringify(createValidPacket({ turn: 3, subject: 'Alice', summary: 'Alice opened the dusty ledger.' }));
      const s2Hash = seedSync.ledger.records.find(r => Number(r.targetPairIndex) === 2).hash;
      const s3Hash = seedSync.ledger.records.find(r => Number(r.targetPairIndex) === 3).hash;
      const c1 = seedSync.pairs[0].chainKey;
      const c3 = seedSync.pairs[2].chainKey;

      const brokenLedger = {
        version: 'hayaku_storage_ledger_v2',
        scopeKey: scope.key,
        updatedAt: Date.now(),
        ledgerRevision: 1,
        chatTopologyHash: seedSync.ledger.chatTopologyHash,
        worldline: wl2,
        records: [
          // T1: unbound pull_auto_sync
          {
            recordId: `pull_${c1}:recovery_snapshot`,
            raw: rec1Raw,
            hash: t.admitRegularPacket(JSON.parse(rec1Raw), 'Alice stepped into the dark archive.') ? undefined : '',
            analysisState: 'ready',
            recordState: 'active',
            origin: 'live',
            chainKey: c1,
            targetPairIndex: 1,
            userMessageIndex: 0,
            assistantMessageIndex: 1,
            userHash: p1.userHash,
            userMessageIdHash: p1.userMessageIdHash,
            assistantVisibleHash: p1.assistantVisibleHash,
            assistantMessageIdHash: p1.assistantMessageIdHash,
            captureSource: 'pull_auto_sync',
            packetType: 'recovery_snapshot',
            packetAuthor: 'after_request_repair',
            ownerTurnNodeId: '',
            slotId: `pair\u00011\u0001${p1.userHash}\u0001recovery_snapshot`,
            capturedAt: Date.now() - 2000
          },
          // T2: existing bound record whose assistantVisibleHash drifted under source tag filter
          {
            recordId: 'orig_t2:current_snapshot',
            raw: seedSync.ledger.records.find(r => Number(r.targetPairIndex) === 2).raw,
            hash: s2Hash,
            analysisState: 'ready',
            recordState: 'active',
            origin: 'live',
            targetPairIndex: 2,
            userMessageIndex: 2,
            assistantMessageIndex: 3,
            userHash: p2.userHash,
            userMessageIdHash: p2.userMessageIdHash,
            assistantVisibleHash: 'drifted_old_visible_hash',
            assistantMessageIdHash: p2.assistantMessageIdHash,
            sourceRawDigest: p2.sourceRawDigest,
            captureSource: 'afterRequest',
            packetType: 'current_snapshot',
            ownerTurnNodeId: n2.turnNodeId,
            logicalTurnId: n2.logicalTurnId,
            parentTurnNodeId: n2.parentTurnNodeId,
            boundAt: Date.now() - 1000,
            slotId: `node\u0001${n2.turnNodeId}\u0001current_snapshot`,
            capturedAt: Date.now() - 1000
          },
          // T3: unbound pull_live_chat beyond frozen headPairIndex(2)
          {
            recordId: `pull_${c3}:current_snapshot`,
            raw: seedSync.ledger.records.find(r => Number(r.targetPairIndex) === 3).raw,
            hash: s3Hash,
            analysisState: 'ready',
            recordState: 'active',
            origin: 'live',
            chainKey: c3,
            targetPairIndex: 3,
            userMessageIndex: 4,
            assistantMessageIndex: 5,
            userHash: p3.userHash,
            userMessageIdHash: p3.userMessageIdHash,
            assistantVisibleHash: p3.assistantVisibleHash,
            assistantMessageIdHash: p3.assistantMessageIdHash,
            captureSource: 'pull_live_chat',
            packetType: 'current_snapshot',
            ownerTurnNodeId: '',
            slotId: `pair\u00013\u0001${p3.userHash}\u0001current_snapshot`,
            capturedAt: Date.now() - 500
          },
          // Obsolete pending_raw placeholder for T1 (already covered)
          {
            recordId: `pull_${c1}`,
            raw: '',
            hash: '',
            analysisState: 'pending',
            packetType: 'pending_raw',
            recordState: 'active',
            origin: 'live',
            chainKey: c1,
            targetPairIndex: 1,
            userHash: p1.userHash,
            assistantVisibleHash: p1.assistantVisibleHash,
            captureSource: 'pull_live_chat',
            capturedAt: Date.now() - 3000
          }
        ],
        slotHeads: [],
        tombstones: []
      };
      // Compute real hash for rec1Raw via normalizeStorageRecord
      brokenLedger.records[0].hash = t.normalizeStorageRecord({ raw: rec1Raw, captureSource: 'pull_auto_sync', packetType: 'recovery_snapshot', targetPairIndex: 1 }).hash;

      // First verify viewerContinuityModel and viewerAuditCopyVisibility handle pending_raw safely even before healing
      const pendingOnlyCheck = t.viewerContinuityModel({
        enabled: true,
        records: [{ recordId: 'p_only', raw: '', hash: '', analysisState: 'pending', packetType: 'pending_raw', recordState: 'active', targetPairIndex: 1 }]
      });
      assert.equal(pendingOnlyCheck.rows.length, 0, 'pending_raw must not be presented as an active covered turn');

      // Run syncLiveChatHayaku to self-heal the broken ledger
      const healed = await t.syncLiveChatHayaku(scope, { persist: true, ledger: brokenLedger, reason: 'self_heal_test' });
      assert.equal(healed.changed, true);
      const hlHead = healed.ledger.worldline.nodes.find(n => n.turnNodeId === healed.ledger.worldline.headTurnNodeId);
      assert.equal(hlHead?.pairIndex, 3, 'frozen worldline healed to headPairIndex 3');

      const t1 = healed.ledger.records.find(r => Number(r.targetPairIndex) === 1 && r.analysisState !== 'pending');
      const t2 = healed.ledger.records.find(r => Number(r.targetPairIndex) === 2 && r.recordState === 'active');
      const t3 = healed.ledger.records.find(r => Number(r.targetPairIndex) === 3 && r.recordState === 'active');
      assert.ok(t1?.ownerTurnNodeId && t1.slotId.startsWith('node\u0001'), 'T1 healed to node slot');
      assert.equal(t2?.recordId, 'orig_t2:current_snapshot', 'T2 kept original bound record across tag drift');
      assert.equal(healed.ledger.records.filter(r => Number(r.targetPairIndex) === 2).length, 1, 'T2 did not create duplicate');
      assert.ok(t3?.ownerTurnNodeId && t3.slotId.startsWith('node\u0001'), 'T3 healed to node slot');
      assert.equal(healed.ledger.records.some(r => r.analysisState === 'pending'), false, 'obsolete T1 pending_raw cleaned up');

      const auditVis = t.viewerAuditCopyVisibility(healed.ledger.records, healed.ledger);
      assert.equal(auditVis.hiddenIds.size, 0, 'all healed records visible outside audit');
    } finally {
      await h.dispose();
    }
  }

  // --------------------------------------------------------------------------
  // 5. chat_switch untouched-chat guard: skip 0-record untouched chats; catch up initialized chats
  // --------------------------------------------------------------------------
  {
    let auxCalls = 0;
    const store = createStore();
    const msgs = [
      user('cs-u1', 'Step into the archive.'),
      assistant('cs-a1', 'Alice stepped into the silent archive.')
    ];
    const h = await createHayakuRuntime({
      pluginStorage: store,
      messages: msgs,
      afterRequestAutoRepair: true,
      arguments: {
        hayaku_auto_sync: 'true',
        hayaku_otherax_canonical_packet: 'true'
      },
      llmResponder: async () => {
        auxCalls += 1;
        return {
          type: 'success',
          result: canonicalEnvelope({
            packetType: 'current_snapshot',
            summary: 'Alice opened the brass ledger on the table.',
            targetQuote: 'Alice opened the brass ledger on the table.',
            name: 'Alice',
            location: 'Archive'
          })
        };
      }
    });
    try {
      const t = h.hayaku._test;
      const scopeUntouched = await t.currentChatScope();
      // Case A: Untouched chat (0 settled records, 0 inline packets) + chat_switch -> skip with 0 LLM calls and 0 pending_raw
      const untouchedRes = await t.runHayakuAutoSync(scopeUntouched, 'chat_switch');
      assert.equal(untouchedRes.skipped, true);
      assert.equal(untouchedRes.reason, 'untouched_chat_requires_manual_cold_start');
      assert.equal(auxCalls, 0, 'untouched chat_switch must not call auxiliary LLM');
      const untouchedLedger = await t.loadStorageLedger(scopeUntouched, { force: true });
      assert.equal((untouchedLedger?.records || []).length, 0, 'untouched chat_switch must not persist pending_raw');

      // Case B: Initialized chat (Turn 1 already settled in ledger, Turn 2 missing) + chat_switch -> bounded catch-up runs and binds T2
      const turn1Packet = createValidPacket({ turn: 1, subject: 'Alice', summary: 'Alice entered the archive.' });
      msgs[1] = assistant('cs-a1', hiddenPacketMessage('Alice stepped into the silent archive.', turn1Packet));
      h.setMessages(msgs);
      const seededScope = await t.currentChatScope();
      const seedSync = await t.syncLiveChatHayaku(seededScope, { persist: true, reason: 'seed_turn1' });
      assert.equal(seedSync.readyCount, 1);

      msgs.push(user('cs-u2', 'Open the brass ledger.'), assistant('cs-a2', 'Alice opened the brass ledger on the table.'));
      h.setMessages(msgs);
      const nextScope = await t.currentChatScope();
      const catchupRes = await t.runHayakuAutoSync(nextScope, 'chat_switch');
      assert.equal(catchupRes.ok, true);
      assert.equal(catchupRes.analyzedCount, 1, 'initialized chat_switch backfills missing T2');
      assert.equal(auxCalls, 1);
      const afterLedger = await t.loadStorageLedger(nextScope, { force: true });
      const activeReady = afterLedger.records.filter(r => r.recordState === 'active' && r.analysisState !== 'pending');
      assert.equal(activeReady.length, 2, 'T1 and caught-up T2 both settled');
      const t2Rec = activeReady.find(r => Number(r.targetPairIndex) === 2);
      assert.ok(t2Rec?.ownerTurnNodeId && t2Rec.slotId.startsWith('node\u0001'), 'caught-up T2 bound to active worldline node');
    } finally {
      await h.dispose();
    }
  }

  console.log('PASS hayaku_recovery_worldline_binding_and_schema_test');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
