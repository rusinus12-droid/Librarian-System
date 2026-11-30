'use strict';
// Non-blocking otherAX canonical-packet mode lifecycle:
// 1. Even if the host skips afterRequest, chat_output AutoSync writes the canonical packet once.
// 2. Normal flow (afterRequest returns immediately, then chat_output fires) still makes 1 Other AX call.
// 3. A failed Other AX call during chat_output AutoSync leaves the turn pending with backoff recorded.
const assert = require('node:assert/strict');
const { createHayakuRuntime, createValidPacket, createStore } = require('./fixtures/hayaku_runtime_harness.cjs');

const user = (id, data) => ({ role: 'user', chatId: id, id, data, time: Date.now() });
const assistant = (id, data) => ({ role: 'assistant', chatId: id, id, data, time: Date.now() });

const envelopeFor = (assistantText, lineage) => {
  const packet = createValidPacket({ turn: 1, summary: assistantText });
  packet.meta.packet_type = 'current_snapshot';
  if (lineage) packet.meta.lineage = {
    parent_turn_node_id: lineage.parentTurnNodeId || '', logical_turn_id: lineage.logicalTurnId, request_nonce: lineage.requestNonce,
    identity_version: 2, lineage_schema: lineage.lineageSchema, turn_owner_key: lineage.turnOwnerKey, generation_attempt_id: lineage.generationAttemptId
  };
  packet.meta.turn_anchor = assistantText;
  packet.meta.summary_memory = {
    summary: assistantText, recallAnchors: [], recallAliases: {}, canonicalAnchors: [], mentionedEntityNames: [],
    directEvidenceSnippets: [assistantText], related_refs: [], confidence: 0.82
  };
  packet.entity = { characters: [], relations: [], pov_memories: [], secrets: [] };
  packet.world = { location: '', time: '', scene: '', weather: '', active_events: [], historical_events: [], world_rules: [], offscreen_threads: [], factions: [], regions: [] };
  packet.narrative = { scene_phase: '', current_arc: '', pacing: '', conflict_traces: [], scene_deltas: [], theme_motifs: [], critical_dialogue: [] };
  packet.planner = { continuity_locks: [], do_not_resolve_yet: [], consequence_ledger: [], payoff_tracker: [], open_invitations: [] };
  packet.importance = { overall: 0.72, reason: [assistantText] };
  return JSON.stringify({ schema: 'hayaku.native_repair_output.v1', packet, grounding: [{ path: 'meta.summary_memory.summary', source: 'target', evidence: [assistantText] }] });
};

const run = async ({ callAfterRequest, failLlm = false }) => {
  const assistantText = 'Alice turned the brass valve and steam began flowing through the blue pipe.';
  const rows = [user('mx-u1', 'I turn the brass valve.')];
  const pluginStorage = createStore();
  await pluginStorage.setItem('hayaku.v2.settings.source-tracking.v1', JSON.stringify({ mode: 'off', epoch: 0 }));
  const h = await createHayakuRuntime({
    pluginStorage, messages: rows, afterRequestAutoRepair: false, backgroundAutoRepair: false,
    arguments: { hayaku_otherax_canonical_packet: 'true' }
  });
  try {
    h.hayaku._test.stopWorldlineTopologyObserver();
    await h.callBeforeRequest([{ role: 'user', chatId: 'mx-u1', id: 'mx-u1', content: 'I turn the brass valve.' }], 'model');
    const scope = await h.hayaku._test.currentChatScope();
    const pending = h.hayaku._test.selectPendingCapture([], scope, 'model');
    assert.ok(pending?.otherAxCanonicalPacket, 'the turn is registered for an otherAX canonical packet');
    h.setLlmResponder(async () => failLlm
      ? ({ type: 'fail', result: 'provider down' })
      : ({ type: 'success', result: envelopeFor(assistantText, pending.lineage) }));
    let afterResponse = assistantText;
    if (callAfterRequest) {
      afterResponse = await h.callAfterRequest(assistantText, 'model');
      assert.equal(afterResponse, assistantText, 'otherAX afterRequest returns immediately without mutating response text');
    }
    rows.push(assistant('mx-a1', afterResponse));
    h.setMessages(rows);
    await h.hayaku._test.processRisuChatOutputEvent(
      { char: h.character, chat: h.chat, characterIndex: 0, chatIndex: 0, messageIndex: 1 },
      { awaitSync: true }
    );
    const callsAfterOutput = h.llmCalls.length;
    let callsAfterFollowupSync = callsAfterOutput;
    if (failLlm) {
      await h.hayaku.syncNow({ skipLiveRecheck: true });
      callsAfterFollowupSync = h.llmCalls.length;
    }
    const records = Array.from((await h.hayaku.ledger.inspect({ includeRecords: true })).records || []);
    const activeReady = records.find(r => r.recordState === 'active' && r.analysisState !== 'pending' && Number(r.targetPairIndex) === 1) || null;
    const pendingRow = records.find(r => r.recordState === 'active' && r.analysisState === 'pending' && Number(r.targetPairIndex) === 1) || null;
    return {
      afterResponse,
      activeReady,
      pendingRow,
      calls: callsAfterOutput,
      callsAfterFollowupSync,
      syncStatus: h.hayaku.syncStatus?.()?.[scope.key] || null
    };
  } finally { await h.dispose(); }
};

(async () => {
  const skippedAfter = await run({ callAfterRequest: false });
  assert.ok(skippedAfter.activeReady, 'chat_output AutoSync writes canonical packet when afterRequest was skipped');
  assert.equal(skippedAfter.activeReady.packetAuthor, 'otherax_canonical');
  assert.equal(skippedAfter.calls, 1, 'one otherAX call when afterRequest was skipped');

  const normal = await run({ callAfterRequest: true });
  assert.ok(normal.activeReady, 'normal flow writes canonical packet via chat_output AutoSync');
  assert.equal(normal.activeReady.packetAuthor, 'otherax_canonical');
  assert.equal(normal.calls, 1, 'normal flow makes exactly one otherAX call');

  const failed = await run({ callAfterRequest: true, failLlm: true });
  assert.equal(failed.activeReady, null, 'failed otherAX call leaves no ready record');
  assert.ok(failed.pendingRow, 'failed otherAX call preserves pending placeholder');
  assert.ok(failed.calls >= 1 && failed.calls <= 2, 'bounded calls before backoff activates: ' + failed.calls);
  assert.ok(Boolean(failed.syncStatus?.lastError), 'syncStatus records the failure');
  assert.ok(Number(failed.syncStatus?.pausedUntil || 0) > Date.now(), 'backoff pauses retries after consecutive failures');
  assert.equal(failed.callsAfterFollowupSync, failed.calls, 'backoff halts additional syncNow retries rather than looping');
  console.log('PASS hayaku_missed_after_request_canonical_packet_test');
})().catch(error => { console.error(error); process.exitCode = 1; });
