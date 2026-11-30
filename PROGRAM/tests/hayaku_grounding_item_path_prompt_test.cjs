'use strict';
// Regression test: the grounding-path rule must name the ITEM, not one of its fields.
//
// MEASURED (2026-09-20, real Gemma-4 recovery answer): the model wrote
//   {"path":"entity.characters[0].current_state", ...}
//   {"path":"world.active_events[0].summary", ...}
//   {"path":"narrative.critical_dialogue[0].text", ...}
// while the packet held items at entity.characters[0], world.active_events[0],
// narrative.critical_dialogue[0]. validateNativeRepairGrounding then reported
//   grounding_path_missing:entity.characters[0]
//   grounding_path_missing:world.active_events[0]
//   grounding_path_missing:world.regions[0]
// and rejected the answer — the rows existed but covered nothing.
//
// The prompt said "add one grounding row with its exact JSON path (example entity.characters[0])".
// One example is not a rule: the model generalised to "the path of the fact I quoted". The prompt now
// names the item and forbids a trailing field. This test pins that wording on every authoring prompt.
const assert = require('node:assert/strict');
const { createHayakuRuntime } = require('./fixtures/hayaku_runtime_harness.cjs');

(async () => {
  const runtime = await createHayakuRuntime({ messages: [] });
  try {
    const t = runtime.hayaku._test;
    for (const kind of ['incremental_recovery', 'after_request_recovery', 'cold_start']) {
      const system = String(t.nativePacketAuthoringPrompt(kind, { memoryLanguage: 'source' })?.primary || '');
      assert.ok(system.length > 0, `${kind}: prompt must not be empty`);

      // The rule must say the path names the ITEM.
      assert.ok(/grounding path names the ITEM/i.test(system),
        `${kind}: the prompt must state that a grounding path names the item, not a field`);
      // And it must specifically warn against appending a field like .current_state.
      assert.ok(/never append a field[\s\S]{0,80}\.current_state/i.test(system),
        `${kind}: the prompt must warn against trailing field names like .current_state`);
      // Summary row requirement and contiguous TARGET span rules must remain intact.
      assert.ok(/meta\.summary_memory\.summary/i.test(system),
        `${kind}: the prompt must require meta.summary_memory.summary grounding`);
      assert.ok(/contiguous TARGET span/i.test(system),
        `${kind}: the prompt must require contiguous TARGET spans`);
    }

    // The validator must still treat a field path as not covering its item.
    const { createValidPacket } = require('./fixtures/hayaku_runtime_harness.cjs');
    const packet = createValidPacket({ turn: 2, subject: 'Alice', summary: 'Alice checked the gauge.' });
    const target = 'Alice checked the gauge.';
    const fieldOnly = {
      schema: 'hayaku.native_repair_output.v1',
      packet,
      grounding: [{ path: 'entity.characters[0].current_state', source: 'target', evidence: [target] }]
    };
    const fieldResult = t.validateNativeRepairGrounding(fieldOnly, { targetText: target });
    assert.equal(fieldResult.ok, false, 'a field-level path must NOT satisfy the item requirement');
    assert.ok((fieldResult.errors || []).some(e => /grounding_path_missing:entity\.characters\[0\]$/.test(e)),
      `the failure must name the uncovered item, got: ${JSON.stringify((fieldResult.errors || []).slice(0, 4))}`);

    // Every item the validator asks about must get a row naming the ITEM. Build that list from the
    // validator's own complaint, so the test does not hardcode a fixture's shape.
    const firstPass = t.validateNativeRepairGrounding(
      { schema: 'hayaku.native_repair_output.v1', packet, grounding: [{ path: 'meta.summary_memory.summary', source: 'target', evidence: [target] }] },
      { targetText: target }
    );
    const missing = (firstPass.errors || [])
      .map(e => String(e).replace(/^grounding_path_missing:/, ''))
      .filter(Boolean);
    assert.ok(missing.length > 0, 'the fixture packet must have items needing rows');
    const itemLevel = {
      schema: 'hayaku.native_repair_output.v1',
      packet,
      grounding: [
        { path: 'meta.summary_memory.summary', source: 'target', evidence: [target] },
        ...missing.map(path => ({ path, source: 'target', evidence: [target] }))
      ]
    };
    const itemResult = t.validateNativeRepairGrounding(itemLevel, { targetText: target });
    assert.equal(itemResult.ok, true,
      `item-level paths must satisfy every collection item, got: ${JSON.stringify((itemResult.errors || []).slice(0, 4))}`);
  } finally {
    await runtime.dispose?.();
  }
  console.log('PASS hayaku grounding path rule: every prompt names the item and forbids a trailing field, the validator still rejects a field path, and an item path passes');
})().catch(error => { console.error(error); process.exitCode = 1; });
