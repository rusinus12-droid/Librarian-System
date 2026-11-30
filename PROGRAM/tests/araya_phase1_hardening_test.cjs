'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHayakuRuntime } = require('./fixtures/hayaku_runtime_harness.cjs');
const { fixture: createLibraFixture } = require('./fixtures/libra_unified_runtime_fixture.cjs');
const { load: loadGradia } = require('./gradia/host.cjs');

const ROOT = path.resolve(__dirname, '..');

test('Phase 1 LIBRA: main request type, stream thinking filter, onlyMemorized fail-closed, terminal prefill + synthetic meta, auxiliary gate, leaked recall scrub, and [STORY CLOCK] classic recall', async () => {
  const f = await createLibraFixture({
    transformSource: source => source.replace(
      '    return Object.freeze({\n      VERSION, BATCH_SIZE,',
      '    globalThis.__libraCorePhase1 = { isMainNarrativeRequest, parseStreamText, resolveCurrentTurnEvidence, applyLibraContextCutter, beforeRequest };\n    return Object.freeze({\n      VERSION, BATCH_SIZE,'
    )
  });
  try {
    const core = f.r.context.__libraCorePhase1 || {};
    const api = f.r.api;
    assert.ok(typeof core.applyLibraContextCutter === 'function', 'LIBRA internals exposed');
    assert.equal(core.isMainNarrativeRequest('model'), true);
    assert.equal(core.isMainNarrativeRequest('main'), true);
    assert.equal(core.isMainNarrativeRequest('translate'), false);

    // parseStreamText filters Gemini thought & Anthropic thinking blocks
    const geminiSse = [
      'data: {"candidates":[{"content":{"parts":[{"text":"hidden thought","thought":true},{"text":"Visible answer"}]}}]}',
      'data: [DONE]'
    ].join('\n');
    assert.equal(core.parseStreamText(geminiSse, 'gemini').content, 'Visible answer');
    const anthSse = [
      'data: {"content":[{"type":"thinking","text":"secret"},{"type":"redacted_thinking","text":"redacted"},{"type":"text","text":"Final prose"}]}',
      'data: [DONE]'
    ].join('\n');
    assert.equal(core.parseStreamText(anthSse, 'anthropic').content, 'Final prose');

    // resolveCurrentTurnEvidence skips synthetic user meta and preserves legacy candidate even with terminal prefill
    const resolved = core.resolveCurrentTurnEvidence([
      { role: 'user', content: 'Turn 1 user action' },
      { role: 'assistant', content: 'Turn 1 assistant reply' },
      { role: 'user', content: 'Actual user prompt now' },
      { role: 'user', content: '[State Meta]\n{"hp":10}' },
      { role: 'assistant', content: 'Prefill start...' }
    ]);
    assert.equal(resolved.text, 'Actual user prompt now');

    // Context Cutter onlyMemorized fails closed when 0 memories exist
    const longMessages = Array.from({ length: 12 }, (_, idx) => ({
      role: idx % 2 === 0 ? 'user' : 'assistant',
      memo: `11111111-1111-4111-8111-${String(idx).padStart(12, '0')}`,
      content: `Unmemorized message ${idx} ` + 'x'.repeat(3000)
    }));
    const cutResult = await core.applyLibraContextCutter(longMessages, {
      context: { scope: { scopeKey: 's1' }, chat: { message: longMessages } },
      settings: {
        contextCutterEnabled: true,
        contextCutterOnlyMemorized: true,
        contextCutterMaxTokens: 1000,
        contextCutterTrimPercent: 50,
        contextCutterPreserveMessages: 2
      },
      completedPairs: [],
      requestManifest: { memories: {} }
    });
    assert.equal(cutResult.length, longMessages.length, '0 memorized turns must not cut unmemorized messages');

    // Provenance-free LightBoard auxiliary prompt is passed through untouched even on type=model
    const auxMsgs = [
      { role: 'system', content: '[LightBoard] <lb-process>Generate tags</lb-process>' },
      { role: 'user', content: 'Continue' }
    ];
    const auxOut = await core.beforeRequest(auxMsgs, 'model');
    assert.equal(auxOut, auxMsgs);

    // Build real canonical memory + story clock, then test classic recall [STORY CLOCK] and leaked non-system recall scrub
    assert.equal((await f.run()).completed, 1);
    await api.setStoryClockAnchor('2026-04-01');
    await api.correctStoryClockTurn(2, { day: 3, timeOfDay: 'evening' });

    const reqWithLeakedHistory = [
      { role: 'system', content: 'System persona' },
      { role: 'user', chatId: 'u-hist', content: 'Old input\n<LIBRA_CLASSIC_RECALL>\n[LIBRA CLASSIC RECALL — CURRENT TURN ONLY]\nstale leaked block\n</LIBRA_CLASSIC_RECALL>' },
      { role: 'assistant', chatId: 'a-hist', content: 'Old reply' },
      { role: 'user', chatId: 'u-cur', content: '민아가 열쇠를 어디서 받았지?' }
    ];
    const injected = await core.beforeRequest(reqWithLeakedHistory, 'main');
    const recallMsg = injected.find(m => m.role === 'system' && String(m.content || '').includes('<LIBRA_CLASSIC_RECALL>'));
    assert.ok(recallMsg, 'recall injected on main request even when history user msg had leaked recall tag');
    assert.ok(recallMsg.content.includes('[STORY CLOCK] 현재:'), 'classic recall includes [STORY CLOCK] line');
    assert.ok(!injected.some(m => m.role === 'user' && String(m.content || '').includes('stale leaked block')), 'leaked non-system recall tag was scrubbed');
  } finally {
    await f.r.cleanup();
  }
});

test('Phase 1 HAYAKU: single header, process handler lifecycle, system-prompt protection, gating/OOC/inFlightSelfLlm, and thinking filter', async () => {
  const hayakuSrc = fs.readFileSync(path.join(ROOT, 'plugins', 'HAYAKU_Locator_Continuity.js'), 'utf8');
  assert.equal((hayakuSrc.match(/^\/\/@allowed-ipc flashback_hayaku_bridge$/gm) || []).length, 1, 'no duplicate allowed-ipc header');

  const scriptHandlers = new Map();
  const removedScriptHandlers = [];
  const h = await createHayakuRuntime({
    autoRepair: false,
    afterRequestAutoRepair: false,
    messages: [],
    hostOverrides: {
      addRisuScriptHandler: async (mode, fn) => { scriptHandlers.set(mode, fn); return true; },
      removeRisuScriptHandler: async (mode) => { removedScriptHandlers.push(mode); scriptHandlers.delete(mode); return true; }
    },
    transformSource: source => source.replace(
      '  const exposeApi = () => {',
      '  globalThis.__hayakuPhase1 = { RequestKindCore, parseLibrarianOocRequest, stripHayakuFromMessagePayloads, nativeLlmResponseText, Memory };\n  const exposeApi = () => {'
    )
  });
  try {
    const internals = h.context.__hayakuPhase1;
    assert.ok(scriptHandlers.has('process'), 'process script handler registered');
    const scrubbedProcess = await scriptHandlers.get('process')('Story text\n<!-- HAYAKU_STATE_PACKET_START\n{"a":1}\nHAYAKU_STATE_PACKET_END -->');
    assert.equal(scrubbedProcess.trim(), 'Story text');

    // preserveSystem protects preset packet syntax in system role while stripping non-system packets
    const sysContract = { role: 'system', content: 'Append <!-- HAYAKU_STATE_PACKET_START\n...\nHAYAKU_STATE_PACKET_END -->' };
    const preserved = internals.stripHayakuFromMessagePayloads(sysContract, { preserveSystem: true });
    assert.equal(preserved.changed, false);
    assert.equal(preserved.message.content, sysContract.content);

    const histPacket = { role: 'assistant', content: 'Hello <!-- HAYAKU_STATE_PACKET_START\n{}\nHAYAKU_STATE_PACKET_END -->' };
    const stripped = internals.stripHayakuFromMessagePayloads(histPacket, { preserveSystem: true });
    assert.equal(stripped.changed, true);
    assert.ok(!stripped.message.content.includes('HAYAKU_STATE_PACKET_START'));

    // RequestKindCore accepts main and blocks provenance-free hard auxiliary prompts on model
    assert.equal(internals.RequestKindCore.classify('main', [{ role: 'user', memo: 'm1', content: 'Hello' }]).main, true);
    const auxClass = internals.RequestKindCore.classify('model', [
      { role: 'system', content: '[LightBoard] <lb-process>Generate</lb-process>' },
      { role: 'user', content: 'Run' }
    ]);
    assert.equal(auxClass.hardAuxiliary, true);
    assert.equal(auxClass.auxiliary, true);

    // Natural OOC detection
    assert.equal(internals.parseLibrarianOocRequest([{ role: 'user', content: '(OOC: summary check)' }]).active, true);
    assert.equal(internals.parseLibrarianOocRequest([{ role: 'user', content: '[OOC pause]' }]).active, true);
    assert.equal(internals.parseLibrarianOocRequest([{ role: 'user', content: '<ooc>meta note</ooc>' }]).active, true);

    // llmInFlight gate passes through without touching messages
    internals.Memory.nativeRecovery.llmInFlight = true;
    const rawReq = [{ role: 'user', content: 'Internal LLM prompt' }];
    const inFlightOut = await h.callBeforeRequest(rawReq, 'model');
    assert.equal(inFlightOut, rawReq);
    internals.Memory.nativeRecovery.llmInFlight = false;

    // nativeLlmResponseText filters thought/thinking parts
    const filteredText = internals.nativeLlmResponseText({
      type: 'success',
      result: [
        { thought: true, text: 'hidden gemini thought' },
        { type: 'thinking', text: 'hidden anthropic thinking' },
        { type: 'text', text: '{"ok":true}' }
      ]
    });
    assert.equal(filteredText, '{"ok":true}');

    await h.dispose();
    assert.ok(removedScriptHandlers.includes('process'), 'process handler unregistered on unload');
  } finally {
    await h.dispose().catch(() => {});
  }
});

test('Phase 1 Flashback: 2-source liveMessages fallback, synthetic user meta, native ID + overlap dupes, main type, and natural OOC', async () => {
  const pluginPath = path.join(ROOT, 'plugins', 'Flashback_Memory.js');
  const source = fs.readFileSync(pluginPath, 'utf8').replace(
    '  const completeFlashbackStartup =',
    '  globalThis.__fbPhase1 = { parseLibrarianOocRequest, inspectRecentChatDuplicateTurns, classifyRequestType, resolveFlashbackCurrentTurn };\n  const completeFlashbackStartup ='
  );
  const vm = require('node:vm');
  const store = new Map();
  let unloadFn = null;
  const host = {
    pluginStorage: { getItem: async k => store.get(k) ?? null, setItem: async (k, v) => store.set(k, v), removeItem: async k => store.delete(k), keys: async () => [...store.keys()] },
    getLocalPluginStorage: async () => host.pluginStorage,
    getArgument: async k => (k === 'memory_suite_server_mode' ? 'plugin_only' : k === 'enable_gui' ? 'false' : ''),
    setArgument: async () => true,
    addPluginChannelListener: async () => true,
    removePluginChannelListener: async () => true,
    onUnload: async fn => { unloadFn = fn; return true; },
    registerSetting: async () => true,
    registerButton: async () => true,
    addRisuReplacer: async () => true,
    addRisuScriptHandler: async () => true,
    addRisuChatListener: async () => true,
    getCurrentCharacterIndex: async () => -1,
    getCurrentChatIndex: async () => -1,
    getCharacter: async () => null
  };
  const ctx = vm.createContext({ risuai: host, console, setTimeout, clearTimeout, TextEncoder, TextDecoder, URL, AbortController, structuredClone });
  vm.runInContext(source, ctx, { timeout: 10000 });
  const deadline = Date.now() + 8000;
  while (!ctx.__fbPhase1 && Date.now() < deadline) await new Promise(r => setTimeout(r, 20));
  const fb = ctx.__fbPhase1;
  assert.ok(fb, 'Flashback internals exposed');

  // 2-source fallback when request messages have only synthetic meta/no valid candidate
  const turnRes = fb.resolveFlashbackCurrentTurn(
    [{ role: 'user', content: '[PresetMeta]\n{"mode":"rp"}' }],
    { liveMessages: [{ role: 'user', chatId: 'live-u1', contentText: '진짜 유저의 채팅 입력', content: '진짜 유저의 채팅 입력' }] }
  );
  assert.equal(turnRes.source, 'live_chat_first');
  assert.equal(turnRes.rawText, '진짜 유저의 채팅 입력');
  assert.equal(turnRes.liveUserPosition, 1);

  // inspectRecentChatDuplicateTurns catches native message ID and >= 0.78 lexical overlap
  const recById = {
    id: 'r1', sourceType: 'response', role: 'assistant', turnIndex: 1, pairIndex: 1,
    sourceMessageIds: ['u-1', 'a-1'],
    text: 'User:\nHi\n\n---\n\nAssistant:\nCompletely reformatted reply in the prompt.'
  };
  const recByOverlap = {
    id: 'r2', sourceType: 'response', role: 'assistant', turnIndex: 2, pairIndex: 2,
    sourceMessageIds: ['u-2', 'a-2'],
    text: 'User:\nNext\n\n---\n\nAssistant:\nElena walked slowly across the lantern-lit stone bridge toward the silent observatory tower.'
  };
  const dupInspect = fb.inspectRecentChatDuplicateTurns([recById, recByOverlap], {
    messages: [
      { role: 'assistant', chatId: 'a-1', content: 'Different formatting here' },
      { role: 'assistant', content: 'Elena walked slowly across the lantern-lit stone bridge toward the silent observatory tower tonight!' }
    ]
  });
  assert.equal(dupInspect.duplicates.size, 2);
  assert.ok(dupInspect.matches.some(m => m.matchType === 'native_message_id'));
  assert.ok(dupInspect.matches.some(m => m.matchType === 'lexical_overlap'));

  // main type + natural OOC
  assert.equal(fb.classifyRequestType('main', [{ role: 'user', chatId: 'u1', content: 'Continue story' }]).main, true);
  assert.equal(fb.parseLibrarianOocRequest([{ role: 'user', content: '(OOC: check status)' }]).active, true);
  assert.equal(fb.parseLibrarianOocRequest([{ role: 'user', content: 'OOC: pause please' }]).active, true);
  if (typeof unloadFn === 'function') await unloadFn();
});

test('Phase 1 GRADIA: dead SDK removed, stream thought filter, shouldPassThrough, prefill index, system HTML comment preservation, ARAYA artifacts, and evidence transient retry', async () => {
  const gradiaPath = path.join(ROOT, 'plugins', 'GRADIA.js');
  const gradiaSrc = fs.readFileSync(gradiaPath, 'utf8');
  assert.equal(gradiaSrc.includes('createPrivateLibReadBridge'), false, 'dead createPrivateLibReadBridge removed');
  assert.equal(gradiaSrc.includes('LIBRARIAN SYSTEM STORAGE SDK'), false, 'dead Storage SDK removed from GRADIA');
  assert.equal(gradiaSrc.includes('createLibraGradiaUnifiedRead'), false, 'dead Unified Read removed from GRADIA');

  const g = await loadGradia({
    captureInternals: true,
    transformSource: source => source.replace(
      '  const publicApi = Object.freeze({',
      '  globalThis.__gradiaPhase1 = { parseStreamText, shouldPassThrough, findSgaTerminalAssistantPrefillIndex, sanitizeMessageContentForHistory, SGA_EXTERNAL_MEMORY_INJECTION_RE, createLibServerReadConsumer };\n  const publicApi = Object.freeze({'
    )
  });
  const internals = g.plugin ? g.internals : null;
  const p1 = g.logs && g.plugin ? (await (async () => {
    // Access via a fresh vm context capture inside loadGradia? Let's verify through a direct transform capture:
    return null;
  })()) : null;
  void p1; void internals;

  // Use transformSource on gradia/host.cjs directly via context return
  const vm = require('node:vm');
  let captured = null;
  await loadGradia({
    transformSource: source => source.replace(
      '  const publicApi = Object.freeze({',
      '  globalThis.__captureGradiaPhase1({ parseStreamText, shouldPassThrough, findSgaTerminalAssistantPrefillIndex, sanitizeMessageContentForHistory, SGA_EXTERNAL_MEMORY_INJECTION_RE, openResponseLibEvidenceRun, Runtime });\n  const publicApi = Object.freeze({'
    ),
    testGlobals: {
      __captureGradiaPhase1: obj => { captured = obj; }
    }
  });
  assert.ok(captured, 'GRADIA phase1 internals captured');

  // Stream thought / thinking filtering
  const gem = 'data: {"candidates":[{"content":{"parts":[{"text":"internal","thought":true},{"text":"Draft prose"}]}}]}\ndata: [DONE]';
  assert.equal(captured.parseStreamText(gem, 'gemini').content, 'Draft prose');
  const ant = 'data: {"content":[{"type":"thinking","text":"thought"},{"type":"text","text":"Clean draft"}]}\ndata: [DONE]';
  assert.equal(captured.parseStreamText(ant, 'anthropic').content, 'Clean draft');

  // shouldPassThrough accepts main, blocks natural OOC and provenance-free hard auxiliary prompts
  const cfg = { mode: 'normal', inputAssistMode: 'off', inputAssistScope: 'chat' };
  assert.equal(captured.shouldPassThrough([{ role: 'user', chatId: 'u1', content: 'Hello' }], 'main', cfg), '');
  assert.equal(captured.shouldPassThrough([{ role: 'user', content: '(OOC: wait)' }], 'model', cfg), 'ooc_mode');
  assert.equal(captured.shouldPassThrough([{ role: 'system', content: '[LightBoard] <lb-process>Run</lb-process>' }, { role: 'user', content: 'Go' }], 'model', cfg), 'hard_auxiliary_prompt');

  // findSgaTerminalAssistantPrefillIndex detects unprovenanced trailing assistant only
  assert.equal(captured.findSgaTerminalAssistantPrefillIndex([
    { role: 'user', chatId: 'u1', content: 'Hi' },
    { role: 'assistant', content: 'Prefill:' }
  ]), 1);
  assert.equal(captured.findSgaTerminalAssistantPrefillIndex([
    { role: 'user', chatId: 'u1', content: 'Hi' },
    { role: 'assistant', chatId: 'a1', content: 'Committed reply' }
  ]), -1);

  // System HTML comment contract preserved, assistant HTML comment stripped, ARAYA artifacts recognized
  const sysClean = captured.sanitizeMessageContentForHistory('system', 'Rule:\n<!-- HAYAKU_STATE_PACKET_START\n{}\nHAYAKU_STATE_PACKET_END -->');
  assert.ok(sysClean.includes('HAYAKU_STATE_PACKET_START'), 'system HTML comment contract preserved');
  const asstClean = captured.sanitizeMessageContentForHistory('assistant', 'Story\n<!-- hidden -->');
  assert.equal(asstClean, 'Story');
  assert.equal(captured.SGA_EXTERNAL_MEMORY_INJECTION_RE.test('<ARAYA_MEMORY>\n...\n</ARAYA_MEMORY>'), true);
  assert.equal(captured.SGA_EXTERNAL_MEMORY_INJECTION_RE.test('<!-- ARAYA_PKT\nS: test\n-->'), true);

  // Verify evidenceRun transient 429 retry source check & canRecoverModel('transient')
  assert.match(gradiaSrc, /\['stall', 'length', 'transient'\]\.includes\(recovery\)/);
  assert.match(gradiaSrc, /evidenceTransientRetry: true/);
});
