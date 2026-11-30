'use strict';

// AutoSync fills gaps only after the first turn HAYAKU remembers (LIBRA's bounded catch-up rule).
// Turns before it are history that waits for a manual Cold Start, so no background call reaches them.

const assert = require('node:assert/strict');
const { createHayakuRuntime, createStore, createValidPacket, hiddenPacketMessage } = require('./fixtures/hayaku_runtime_harness.cjs');

const user = (id, data) => ({ role: 'user', chatId: id, id, data, time: Date.now() });
const assistant = (id, data) => ({ role: 'assistant', chatId: id, id, data, time: Date.now() });
const plain = value => JSON.parse(JSON.stringify(value));
const replies = {
  1: 'Alice lit the lantern by the gate.',
  2: 'Alice read the wax-sealed scroll.',
  3: 'Alice rang the silver bell in the tower.',
  4: 'Alice climbed down to the harbor.'
};

const canonicalEnvelope = (turn, summary) => {
  const packet = createValidPacket({ turn, subject: 'Alice', summary });
  packet.meta.packet_type = turn === 4 ? 'current_snapshot' : 'recovery_snapshot';
  packet.meta.turn_anchor = summary;
  packet.meta.summary_memory = {
    summary,
    recallAnchors: ['Alice', 'tower'],
    recallAliases: { en: [summary] },
    canonicalAnchors: ['person:Alice'],
    mentionedEntityNames: ['Alice'],
    directEvidenceSnippets: [summary],
    related_refs: [],
    confidence: 0.85
  };
  packet.entity = { characters: [{ name: 'Alice', current_state: summary }], relations: [], pov_memories: [], secrets: [] };
  packet.world = { location: 'tower', time: 'Night', scene: 'tower', weather: '', active_events: [{ summary }], historical_events: [], world_rules: [], offscreen_threads: [], factions: [], regions: [] };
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

(async () => {
  const messages = [
    user('r-u1', 'Light the lantern.'), assistant('r-a1', replies[1]),
    user('r-u2', 'Read the scroll.'),
    assistant('r-a2', hiddenPacketMessage(replies[2], createValidPacket({ turn: 1, subject: 'Alice', summary: replies[2] }))),
    user('r-u3', 'Ring the bell.'), assistant('r-a3', replies[3]),
    user('r-u4', 'Go to the harbor.'), assistant('r-a4', replies[4])
  ];
  const analyzedTexts = [];
  const h = await createHayakuRuntime({
    pluginStorage: createStore(),
    messages,
    afterRequestAutoRepair: true,
    backgroundAutoRepair: false,
    arguments: { hayaku_auto_sync: 'true', hayaku_auto_sync_max_turns: '10' },
    llmResponder: async request => {
      const target = String(request?.messages?.[1]?.content || '');
      const turn = Number((target.match(/\[Turn (\d+)\]\n\[User attempt\]/) || [])[1] || 0);
      analyzedTexts.push(turn);
      return { type: 'success', result: canonicalEnvelope(turn, replies[turn] || 'unknown') };
    }
  });
  try {
    const t = h.hayaku._test;
    const scope = await t.currentChatScope();
    const result = await t.runHayakuAutoSync(scope, 'chat_output', { waitForCompletion: true });
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.deepEqual(plain(analyzedTexts.sort()), [3, 4], 'only turns after the first remembered turn (2) are analyzed');
    const records = (await t.loadStorageLedger(scope, { force: true })).records || [];
    const stateOf = turn => records.filter(r => Number(r.targetPairIndex) === turn && r.recordState === 'active').map(r => r.analysisState);
    assert.deepEqual(plain(stateOf(1)), ['pending'], 'turn 1 stays pending for Cold Start');
    assert.deepEqual(plain(stateOf(2)), ['ready'], 'turn 2 keeps its packet');
    assert.deepEqual(plain(stateOf(3)), ['ready'], 'gap after the first memory is filled');
    assert.deepEqual(plain(stateOf(4)), ['ready'], 'latest turn is filled');
  } finally {
    await h.dispose?.();
  }
  console.log('PASS hayaku_autosync_memory_range_test');
  process.exit(0);
})().catch(error => { console.error(error); process.exit(1); });
