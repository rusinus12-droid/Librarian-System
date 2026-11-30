'use strict';

// Automatic AutoSync leaves a chat HAYAKU never analyzed alone: no placeholders, no LLM call.
// A forced pull (and builds before that guard) record a pending placeholder for every turn.
// Those placeholders hold no memory: manual Cold Start must still run, and once it has covered
// the turns the pull sync must drop the placeholders instead of analyzing the same turns again.

const assert = require('node:assert/strict');
const { createHayakuRuntime, createStore, createValidPacket } = require('./fixtures/hayaku_runtime_harness.cjs');

const user = (id, data) => ({ role: 'user', chatId: id, id, data, time: Date.now() });
const assistant = (id, data) => ({ role: 'assistant', chatId: id, id, data, time: Date.now() });
const plain = value => JSON.parse(JSON.stringify(value));
const assistantText = turn => `Alice entered room ${turn} and found a key.`;

const coldStartEnvelope = quote => {
  const packet = createValidPacket({ packetType: 'cold_start_snapshot', subject: 'Alice', scene: 'room', summary: quote });
  packet.entity = { characters: [], relations: [], pov_memories: [], secrets: [] };
  packet.world = { ...packet.world, active_events: [], historical_events: [], world_rules: [], offscreen_threads: [], factions: [], regions: [] };
  packet.narrative = { ...packet.narrative, conflict_traces: [], scene_deltas: [], theme_motifs: [], critical_dialogue: [] };
  packet.planner = { continuity_locks: [], do_not_resolve_yet: [], consequence_ledger: [], payoff_tracker: [], open_invitations: [] };
  packet.meta.summary_memory = { ...(packet.meta.summary_memory || {}), summary: quote, directEvidenceSnippets: [quote] };
  return JSON.stringify({ schema: 'hayaku.native_repair_output.v1', packet, grounding: [{ path: 'meta.summary_memory.summary', source: 'target', evidence: [quote] }] });
};

(async () => {
  const messages = [];
  for (let turn = 1; turn <= 3; turn += 1) {
    messages.push(user(`u${turn}`, `Turn ${turn}: Alice walks to room ${turn}.`));
    messages.push(assistant(`a${turn}`, assistantText(turn)));
  }
  const h = await createHayakuRuntime({
    pluginStorage: createStore(),
    messages,
    llmResponder: async () => ({ type: 'fail', result: 'provider offline' })
  });
  try {
    const t = h.hayaku._test;
    const scope = await t.currentChatScope();

    for (const trigger of ['chat_output', 'after_request', 'silent_failover', 'chat_switch', 'manual_api']) {
      const skipped = await t.runHayakuAutoSync(scope, trigger, { waitForCompletion: true });
      assert.equal(skipped.reason, 'untouched_chat_requires_manual_cold_start', `${trigger} leaves an untouched chat alone`);
    }
    assert.equal(((await t.loadStorageLedger(scope, { force: true })).records || []).length, 0, 'no placeholder is written for an untouched chat');
    assert.equal(h.llmCalls.length, 0, 'no automatic LLM call for an untouched chat');

    await t.runHayakuAutoSync(scope, 'manual_api', { waitForCompletion: true, force: true });
    const placeholders = (await t.loadStorageLedger(scope, { force: true })).records || [];
    assert.deepEqual(plain(placeholders.map(r => [Number(r.targetPairIndex), r.analysisState]).sort((a, b) => a[0] - b[0])), [[1, 'pending'], [2, 'pending'], [3, 'pending']],
      'the pull sync recorded one pending placeholder per unanalyzed turn');

    let call = 0;
    h.setLlmResponder(async () => { call += 1; return { type: 'success', result: coldStartEnvelope(assistantText(call)) }; });
    const callsBeforeColdStart = h.llmCalls.length;
    const cold = await h.hayaku.recovery.coldStart({ resume: true });
    assert.equal(cold.ok, true, 'pending placeholders must not make Cold Start refuse: ' + JSON.stringify(cold));
    assert.notEqual(cold.reason, 'cold_start_existing_hayaku_memory');
    assert.ok(h.llmCalls.length > callsBeforeColdStart, 'Cold Start analyzed the chat');

    const callsAfterColdStart = h.llmCalls.length;
    const synced = await t.runHayakuAutoSync(scope, 'chat_output', { waitForCompletion: true, bypassBackoff: true });
    assert.equal(synced.pendingCount, 0, 'turns covered by Cold Start are no longer pending: ' + JSON.stringify(synced));
    assert.equal(h.llmCalls.length, callsAfterColdStart, 'turns covered by Cold Start are not analyzed again');
    const records = (await t.loadStorageLedger(scope, { force: true })).records || [];
    assert.equal(records.filter(r => r.analysisState === 'pending').length, 0, 'placeholders for covered turns are removed');
    assert.deepEqual(plain(records.map(r => t.storageRecordTurnRange(r).turnStart).sort()), [1, 2, 3], 'one Cold Start record per turn remains');
  } finally {
    await h.dispose?.();
  }
  console.log('PASS hayaku_cold_start_after_pull_placeholders_test');
  process.exit(0);
})().catch(error => { console.error(error); process.exit(1); });
