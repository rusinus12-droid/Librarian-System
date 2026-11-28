'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createFixture: createFlashbackFixture } = require('./fixtures/flashback_native_runtime_fixture.cjs');
const { configure: configureFlashback, syntheticFetch } = require('./helpers/unload_recall_contract_fixture.cjs');
const { serverFixture: createLibraServerFixture } = require('./fixtures/libra_server_runtime_fixture.cjs');
const { retryCurrentMicro } = require('./fixtures/libra_explicit_micro_retry.cjs');
const { waitFor: waitForLibra } = require('./fixtures/libra_vm_harness.cjs');
const { fixture: createGradiaFixture } = require('./fixtures/gradia_input_writer_unified_fixture.cjs');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(predicate, attempts = 200, intervalMs = 20) {
  for (let i = 0; i < attempts; i += 1) {
    const value = await predicate();
    if (value) return value;
    await sleep(intervalMs);
  }
  throw new Error('Timed out waiting for condition');
}
async function idle(operation, label, attempts = 40) {
  let last = null;
  for (let i = 0; i < attempts; i += 1) {
    try { return await operation(); } catch (error) {
      if (!/BUSY/.test(String(error?.code || error?.message || ''))) throw error;
      last = error;
      await sleep(250);
    }
  }
  throw new Error(`Stayed busy for ${label}: ${last?.code || last}`);
}

const buildMicro = (receipt, turn) => {
  const quote = receipt.assistant.text;
  return {
    schema: 'libra.micro_memory.v1',
    scopeKey: receipt.scopeKey,
    worldlineId: receipt.worldlineId,
    sessionEpoch: receipt.sessionEpoch,
    turn,
    sourceRevisionId: receipt.revisionId,
    sourceDigest: receipt.sourceDigest,
    claims: [{
      changeKind: 'event',
      text: quote,
      actor: '',
      target: '',
      temporalRole: 'current',
      certainty: 'confirmed',
      epistemicStatus: 'observed',
      stateChangeType: 'none',
      evidence: {
        role: 'assistant',
        messageId: receipt.assistant.chatId,
        startOffset: 0,
        endOffset: quote.length,
        exactQuote: quote
      }
    }]
  };
};

test('1) Flashback ①: trailing preset continuation ack (Alright. Go ahead.) does not break live turn auto-capture', async () => {
  const f = await createFlashbackFixture({
    chat: {
      message: [
        { role: 'user', chatId: 'u1', data: '체육관에 도착했다.' },
        { role: 'assistant', chatId: 'a1', data: '최나리가 코트 위에서 리시브 연습을 하고 있었다.' },
        { role: 'user', chatId: 'u2', data: '(OOC: 계속 작성해주세요)' }
      ]
    }
  });
  try {
    await configureFlashback(f, 'hash');
    await until(() => f.api.getCaptureBackendState().registered);

    await f.api._selectionTest.beforeRequest([
      { role: 'user', chatId: 'u1', content: '체육관에 도착했다.' },
      { role: 'assistant', chatId: 'a1', content: '최나리가 코트 위에서 리시브 연습을 하고 있었다.' },
      { role: 'user', chatId: 'u2', content: '(OOC: 계속 작성해주세요)' },
      { role: 'assistant', content: 'Understood. Continuing the scene accurately.' },
      { role: 'user', content: 'Alright. Go ahead.' }
    ], 'model');

    const pending = f.api._test.Runtime.pendingTurns.at(-1);
    assert.ok(pending, 'pendingTurn created');
    assert.equal(pending.latestUser, '(OOC: 계속 작성해주세요)', 'resolved user ignores trailing preset ack');
    assert.equal(Number(pending.pairIndex), 2);

    const reply2 = '최나리가 땀을 닦으며 벤치 쪽으로 걸어왔다.';
    f.currentChat.message.push({ role: 'assistant', chatId: 'a2', data: reply2 });
    f.currentChat.messages = f.currentChat.message;
    await f.dispatchRisuChatEvent('output', {
      char: f.character,
      chat: f.currentChat,
      characterIndex: 0,
      chatIndex: 0,
      messageIndex: f.currentChat.message.length - 1
    });

    const scope = await f.api.resolveCurrentScope(false);
    const confirmed = await until(async () => (
      (await f.api._test.loadScopeRecords(scope.scopeKey)).records
        .find(r => Number(r.pairIndex || r.turnIndex) === 2 && r.metadata?.captureAuthority?.liveConfirmed === true)
    ));
    assert.ok(confirmed.text.includes(reply2), 'Turn 2 auto-captured with liveConfirmed=true');
  } finally {
    await f.dispose();
  }
});

test('2) Flashback ②: updated-bot portable restore preserves episode index freshness (episodeStale === false)', async () => {
  const mkTranscript = prefix => [
    { role: 'user', chatId: `${prefix}-u1`, data: '도서관 2층 열람실에서 오래된 일기를 발견했다.' },
    { role: 'assistant', chatId: `${prefix}-a1`, data: '일기에는 1998년 겨울의 기록과 서명이 남아 있었다.' },
    { role: 'user', chatId: `${prefix}-u2`, data: '다음 장을 넘겨서 비밀 금고의 위치를 확인했다.' },
    { role: 'assistant', chatId: `${prefix}-a2`, data: '지하 서고 북쪽 벽면 뒤에 작은 철제 금고가 숨겨져 있었다.' },
    { role: 'user', chatId: `${prefix}-u3`, data: '지하 서고로 내려가 자물쇠를 열었다.' },
    { role: 'assistant', chatId: `${prefix}-a3`, data: '금고 안에는 오래된 사진과 청동 열쇠가 들어 있었다.' },
    { role: 'user', chatId: `${prefix}-u4`, data: '청동 열쇠를 챙기고 서고를 나왔다.' },
    { role: 'assistant', chatId: `${prefix}-a4`, data: '복도 끝에서 당직 사서와 마주쳤다.' }
  ];
  const f = await createFlashbackFixture({
    exposeStorageBridge: true,
    characterId: 'bot-v1',
    chat: { id: 'chat-v1', chatId: 'chat-v1', name: 'Session', message: mkTranscript('v1') },
    nativeFetch: syntheticFetch
  });
  try {
    await configureFlashback(f, 'configured');
    await f.api.ingestLiveChatColdStart({ scope: 'current', canonical: true });
    await f.api.processPendingEmbeddingQueue({ maxSources: 16, maxRequests: 16 });
    await f.api.saveSettings({ ...await f.api.loadSettings(), episodeIndexEnabled: true });
    const sourceScope = await f.api.resolveCurrentScope(true);
    const rebuilt = await f.api.rebuildEpisodeIndex(sourceScope);
    assert.equal(rebuilt.rebuilt, true, JSON.stringify(rebuilt));

    const sourcePlan = await f.api.inspectMemoryMaintenance();
    assert.equal(sourcePlan.episodeStale, false, 'source scope starts with fresh episode index');
    assert.ok(sourcePlan.episodeRecords > 0, 'source scope has episode records');

    const portable = await until(() => f.context.__FlashbackPortableMemoryBackup);
    const envelope = await portable.exportCurrentScope();

    // Move identical transcript to updated bot.
    f.character.id = 'bot-v2';
    f.character.chaId = 'bot-v2';
    f.character.name = 'Bot v2';
    Object.assign(f.currentChat, { id: 'chat-v2', chatId: 'chat-v2', name: 'Updated session' });
    const moved = mkTranscript('v2');
    f.currentChat.message = moved;
    f.currentChat.messages = moved;

    const rebound = await portable.rebindToUpdatedBot(envelope);
    assert.equal(rebound.ok, true, JSON.stringify(rebound));

    const targetPlan = await f.api.inspectMemoryMaintenance();
    assert.equal(targetPlan.episodeStale, false, 'restored updated bot scope keeps episodeStale === false');
    const targetLoaded = await f.api._test.loadScopeRecords(targetPlan.scopeKey);
    assert.ok(targetLoaded.manifest.episodeSourceDigest, 'episodeSourceDigest populated on restored manifest');
    assert.ok(targetLoaded.records.some(r => r.autoEpisode || r.sourceType === 'episode_index'), 'episode records copied to restored scope');
  } finally {
    await f.dispose();
  }
});

test('3) Libra ①: updated-bot rebind accepts historical person_span_inventory matching work.priorResults (no LIBRA_MICRO_HANDOFF_INVENTORY_INVALID)', async () => {
  let listener;
  const fx = await createLibraServerFixture({
    mode: 'plugin_only',
    host: {
      addRisuChatListener: async (_kind, handler) => {
        listener = handler;
        return true;
      }
    }
  });
  try {
    const { f } = fx;
    const api = f.r.api;
    f.chat.message = f.chat.message.slice(0, 2);
    f.chat.messages = f.chat.message;

    // Attempt 1 & 2 on live Turn 1: return valid personCandidates ('민아') + invalid micro claim so
    // minimum_source_bound is published alongside person_span_inventory(workResultDigest = D1).
    f.control.onCall = async () => {
      const { receipt } = await api.debugReadActiveCompletedTurnReceipt(1);
      return {
        type: 'success',
        result: JSON.stringify({
          schema: 'libra.micro_producer_envelope.v1',
          personCandidates: {
            spans: [{ role: 'user', startOffset: 0, endOffset: 2, exactQuote: '민아', name: '민아', personType: 'person' }],
            relations: []
          },
          micro: {
            schema: 'libra.micro_memory.v1',
            scopeKey: receipt.scopeKey,
            worldlineId: receipt.worldlineId,
            sessionEpoch: receipt.sessionEpoch,
            turn: 1,
            sourceRevisionId: receipt.revisionId,
            sourceDigest: receipt.sourceDigest,
            claims: [{
              changeKind: 'event',
              text: '없는 사실',
              actor: '',
              target: '',
              temporalRole: 'current',
              certainty: 'confirmed',
              epistemicStatus: 'observed',
              stateChangeType: 'none',
              evidence: {
                role: 'assistant',
                messageId: receipt.assistant.chatId,
                startOffset: 0,
                endOffset: 5,
                exactQuote: '존재하지않음'
              }
            }]
          }
        })
      };
    };

    listener({ char: f.character, chat: f.chat, characterIndex: 0, chatIndex: 0, messageIndex: 1 });
    await waitForLibra(() => api.getCaptureBackendState().lastMicroPublication?.turn === 1, 15000);
    assert.equal(api.getCaptureBackendState().lastMicroPublication?.analysisStatus, 'minimum_source_bound');

    // Now manual retry returns valid micro claims (with empty personCandidates -> prior D1 inventory stays active, while micro_work moves D1 into priorResults).
    f.control.onCall = async () => {
      const { receipt } = await api.debugReadActiveCompletedTurnReceipt(1);
      return {
        type: 'success',
        result: JSON.stringify({
          schema: 'libra.micro_producer_envelope.v1',
          personCandidates: { spans: [], relations: [] },
          micro: buildMicro(receipt, 1),
          timeAdvance: { kind: 'none' }
        })
      };
    };
    await retryCurrentMicro(f, 1);
    await f.r.api.runManualColdStart({});

    const workEntry = [...fx.local.entries()]
      .filter(([k]) => k.includes(':micro-work:'))
      .map(([, v]) => JSON.parse(v))[0];
    assert.ok(Array.isArray(workEntry?.priorResults) && workEntry.priorResults.length >= 1, 'micro_work keeps priorResults entry D1');

    const portable = await until(() => f.r.context.__LIBRAPortableMemoryBackup);
    const envelope = await idle(() => portable.exportCurrentScope(), 'libra export');

    // Move to updated bot (new charId, chatId, message chatIds, identical text).
    f.character.id = 'unified-char-v2';
    f.character.chaId = 'unified-char-v2';
    f.character.name = '민아 (업데이트)';
    f.chat.id = 'unified-chat-v2';
    f.chat.chatId = 'unified-chat-v2';
    f.chat.message.forEach((m, i) => { m.chatId = `moved-${i}`; });

    const result = await idle(() => portable.rebindToUpdatedBot(envelope), 'libra rebind');
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.notEqual(result.code, 'LIBRA_MICRO_HANDOFF_INVENTORY_INVALID');
  } finally {
    await fx.cleanup();
  }
});

test('4) Libra ②: micro clerical normalization + retry on candidate rejection and reasoning exhaustion', async () => {
  let listener;
  const fx = await createLibraServerFixture({
    mode: 'plugin_only',
    host: {
      addRisuChatListener: async (_kind, handler) => {
        listener = handler;
        return true;
      }
    }
  });
  try {
    const { f } = fx;
    const api = f.r.api;
    assert.equal((await f.run()).completed, 1);

    // (a) Turn 6: extra keys + null actor/target + empty bindings normalize cleanly on Attempt 1 -> status verified in 1 call.
    let turn6Calls = 0;
    f.control.onCall = async () => {
      turn6Calls += 1;
      const { receipt } = await api.debugReadActiveCompletedTurnReceipt(6);
      const quote = receipt.assistant.text;
      return {
        type: 'success',
        result: JSON.stringify({
          schema: 'libra.micro_producer_envelope.v1',
          personCandidates: { spans: [], relations: [] },
          micro: {
            schema: 'libra.micro_memory.v1',
            scopeKey: '',
            worldlineId: '',
            sessionEpoch: receipt.sessionEpoch,
            turn: 6,
            sourceRevisionId: '',
            sourceDigest: '',
            unexpectedTopKey: 'strip-me',
            claims: [{
              changeKind: 'event',
              text: quote,
              actor: null,
              target: null,
              confidence: 0.99,
              temporalRole: 'current',
              certainty: 'confirmed',
              epistemicStatus: 'observed',
              stateChangeType: 'none',
              evidence: {
                role: 'assistant',
                messageId: '',
                startOffset: 0,
                endOffset: quote.length,
                exactQuote: quote,
                unexpectedEvKey: true
              }
            }]
          },
          timeAdvance: { kind: 'none' }
        })
      };
    };
    f.chat.message.push(
      { role: 'user', chatId: 't6-u', data: '계속' },
      { role: 'assistant', chatId: 't6-a', data: '민아가 촛불을 켰다.' }
    );
    listener({ char: f.character, chat: f.chat, characterIndex: 0, chatIndex: 0, messageIndex: f.chat.message.length - 1 });
    await waitForLibra(() => api.getCaptureBackendState().lastMicroPublication?.turn === 6, 15000);
    assert.equal(api.getCaptureBackendState().lastMicroPublication?.status, 'verified');
    assert.equal(turn6Calls, 1, 'clerical cleanup avoids wasteful retry on Turn 6');

    // (b) Turn 7: Attempt 1 returns invalid exactQuote (micro_candidate_rejected), Attempt 2 returns valid envelope -> verified in 2 calls.
    let turn7Calls = 0;
    f.control.onCall = async () => {
      turn7Calls += 1;
      const { receipt } = await api.debugReadActiveCompletedTurnReceipt(7);
      if (turn7Calls === 1) {
        return {
          type: 'success',
          result: JSON.stringify({
            schema: 'libra.micro_producer_envelope.v1',
            personCandidates: { spans: [], relations: [] },
            micro: {
              schema: 'libra.micro_memory.v1',
              scopeKey: receipt.scopeKey,
              worldlineId: receipt.worldlineId,
              sessionEpoch: receipt.sessionEpoch,
              turn: 7,
              sourceRevisionId: receipt.revisionId,
              sourceDigest: receipt.sourceDigest,
              claims: [{
                changeKind: 'event',
                text: '잘못된 인용',
                actor: '',
                target: '',
                temporalRole: 'current',
                certainty: 'confirmed',
                epistemicStatus: 'observed',
                stateChangeType: 'none',
                evidence: {
                  role: 'assistant',
                  messageId: receipt.assistant.chatId,
                  startOffset: 0,
                  endOffset: 5,
                  exactQuote: '원문에없는구절'
                }
              }]
            },
            timeAdvance: { kind: 'none' }
          })
        };
      }
      return {
        type: 'success',
        result: JSON.stringify({
          schema: 'libra.micro_producer_envelope.v1',
          personCandidates: { spans: [], relations: [] },
          micro: buildMicro(receipt, 7),
          timeAdvance: { kind: 'none' }
        })
      };
    };
    f.chat.message.push(
      { role: 'user', chatId: 't7-u', data: '계속' },
      { role: 'assistant', chatId: 't7-a', data: '민아가 창문을 열었다.' }
    );
    listener({ char: f.character, chat: f.chat, characterIndex: 0, chatIndex: 0, messageIndex: f.chat.message.length - 1 });
    await waitForLibra(() => api.getCaptureBackendState().lastMicroPublication?.turn === 7, 15000);
    assert.equal(api.getCaptureBackendState().lastMicroPublication?.status, 'verified');
    assert.equal(turn7Calls, 2, 'micro_candidate_rejected retries once and verifies on Attempt 2');

    // (c) Turn 8: Attempt 1 exhausts reasoning (output_limit_before_final via length + empty content + reasoning_content),
    //     Attempt 2 disables reasoning when allowed and succeeds -> verified in 2 calls.
    let turn8Calls = 0;
    f.control.onCall = async () => {
      turn8Calls += 1;
      if (turn8Calls === 1) {
        return {
          type: 'success',
          result: '',
          choices: [{ message: { content: '', reasoning_content: 'excessive thinking...' }, finish_reason: 'length' }]
        };
      }
      const { receipt } = await api.debugReadActiveCompletedTurnReceipt(8);
      return {
        type: 'success',
        result: JSON.stringify({
          schema: 'libra.micro_producer_envelope.v1',
          personCandidates: { spans: [], relations: [] },
          micro: buildMicro(receipt, 8),
          timeAdvance: { kind: 'none' }
        })
      };
    };
    f.chat.message.push(
      { role: 'user', chatId: 't8-u', data: '계속' },
      { role: 'assistant', chatId: 't8-a', data: '민아가 서랍에서 열쇠를 꺼냈다.' }
    );
    listener({ char: f.character, chat: f.chat, characterIndex: 0, chatIndex: 0, messageIndex: f.chat.message.length - 1 });
    await waitForLibra(() => api.getCaptureBackendState().lastMicroPublication?.turn === 8, 15000);
    assert.equal(api.getCaptureBackendState().lastMicroPublication?.status, 'verified');
    assert.equal(turn8Calls, 2, 'reasoning exhaustion (output_limit_before_final) triggers Attempt 2 recovery');
  } finally {
    await fx.cleanup();
  }
});

test('5) Gradia ①: Turn 2 with missing chatId on U1 and preset ack/example messages binds cleanly without LIB_READ_NATIVE_ID_UNAVAILABLE', async t => {
  const f = await createGradiaFixture(t, { writingMode: 'rp', unified: true });
  f.controls.onModel = () => { f.controls.output = '최나리가 코트로 발걸음을 옮겼다.'; };
  await f.host.plugin.saveRuntimeSettings({
    ...await f.host.plugin.getRuntimeSettings(),
    mode: 'normal',
    default_preset: 'writer',
    input_assist_mode: 'off',
    multi_pipeline_mode: 'lightweight',
    enable_shadow_act: true,
    enable_character_aide: false,
    enable_world_aide: false,
    enable_plot_aide: false,
    lore_activation_mode: 'unified',
    writing_mode: 'rp'
  });

  // RisuAI Turn 2 where U1 has NO chatId (common host shape on first user message),
  // plus preset example [assistant, user] before U1 AND trailing [assistant, user('Alright. Go ahead.')].
  f.chat.message = [
    { role: 'user', data: '안녕, 오늘 연습 시작하자.' },
    { role: 'char', chatId: 'a1-id', data: '최나리가 운동화 끈을 묶으며 고개를 끄덕였다.' },
    { role: 'user', chatId: 'u2-id', data: '이번 세트 포지션은 어떻게 할까?' }
  ];
  const reqMessages = [
    { role: 'system', content: 'Follow RP rules.' },
    { role: 'assistant', content: 'Preset confirmation block.' },
    { role: 'user', content: 'Preset instruction block.' },
    { role: 'user', content: '안녕, 오늘 연습 시작하자.' },
    { role: 'assistant', chatId: 'a1-id', content: '최나리가 운동화 끈을 묶으며 고개를 끄덕였다.' },
    { role: 'user', chatId: 'u2-id', content: '이번 세트 포지션은 어떻게 할까?' },
    { role: 'assistant', content: 'Understood. Ready to write.' },
    { role: 'user', content: 'Alright. Go ahead.' }
  ];

  const captured = await f.host.plugin.debugCaptureLibNativeReadSetFromHost({
    messages: reqMessages,
    settings: { mode: 'normal', writingMode: 'rp', enableCharacterAide: false, enableWorldAide: false, enablePlotAide: false },
    baseRecent: { latestUser: '이번 세트 포지션은 어떻게 할까?' },
    scope: { characterId: f.character.chaId, chatId: f.chat.id }
  });
  assert.equal(captured.messages[1].turnMeta?.blocked, 'preset_non_host_message');
  assert.equal(captured.messages[2].turnMeta?.blocked, 'preset_non_host_message');
  assert.ok(captured.messages[3].chatId && captured.messages[3].chatId.startsWith('host_row:'), `U1 receives deterministic host_row ID, got ${captured.messages[3].chatId}`);
  assert.equal(captured.messages[4].chatId, 'a1-id');
  assert.equal(captured.messages[5].chatId, 'u2-id');

  // Also ensure full beforeRequest executes without throwing LIB_READ_NATIVE_ID_UNAVAILABLE
  await f.host.hooks.beforeRequest(reqMessages, 'model');
  assert.ok(f.prompts.length >= 1, 'beforeRequest completed stage generation cleanly');
});

test('6) Gradia ②: unrendered CBS+HTML firstMessage does not crush lore budget, preserves OH/Speech Style across shadow_act & aide_character, and keeps Turn 1 lead-in', async t => {
  const nariSheet = [
    '## [Character: 최나리 (Choi Nari)]',
    '',
    '### 1. Basic Information',
    'Name: 최나리 (Choi Nari). Position: Outside Hitter (OH). Number: 4. Affiliation: 성남여고 배구부 주전.',
    '',
    '### 2. Overall Impression & Appearance',
    '단발머리에 붉은 머리끈을 묶고 코트 위에서는 누구보다 날카로운 스파이크를 꽂아 넣는다. '.repeat(20),
    '',
    '### 3. Background & Locker Details',
    '초등학교 4학년 때부터 배구를 시작했고 락커에는 여분 손목 테이프와 이온음료가 항상 들어 있다. '.repeat(25),
    '',
    '### 10. Speech Style',
    'Speech Style: 기본적으로 누구에게나 반말을 쓰며 짧고 직설적인 말투를 유지한다. 존댓말은 감독에게만 가끔 쓴다. 대표 대사: "공 띄워. 내가 끝낸다."'
  ].join('\n');

  const unrenderedSelector = [
    '{{#if {{equal::{{getvar::school}}::seongnam}}}}성남여고 체육관 오프닝{{/if}}',
    '{{#if {{equal::{{getvar::school}}::other}}}}강해린 선수가 있는 다른 학교 체육관{{/if}}',
    '<button risu-trigger="select_school_seongnam">성남여고 선택</button>',
    '선택지 설명 더미 텍스트. '.repeat(2600)
  ].join('\n');
  assert.ok(unrenderedSelector.length > 30000);

  const fillerLore = Array.from({ length: 4 }, (_, idx) => ({
    key: `성남여고, 체육관, 배구부, 코트, 연습 ${idx}`,
    comment: `학교 배경 설명 ${idx}`,
    content: `성남여고 체육관 시설과 연습 일과에 관한 참고 문서 ${idx}. `.repeat(90),
    mode: 'normal',
    insertorder: 90 - idx,
    alwaysActive: true,
    secondkey: '',
    selective: false
  }));

  const turn1Opening = '최나리는 바깥에서 조깅과 스트레칭으로 워밍업을 끝내고 들어왔다. 땀에 젖은 손목을 테이프로 감고 코트로 걸어 나왔다. ';
  const turn1Body = turn1Opening + '네트 너머 수비 대형을 살피며 가볍게 스파이크 폼을 점검했다. '.repeat(180) + '마지막 공을 바닥에 내리꽂고 숨을 골랐다.';
  assert.ok(turn1Body.length > 6000);

  const chat = {
    id: 'vb-chat',
    message: [
      { role: 'user', chatId: 'u1', data: '오늘 연습 경기 포지션 확인하자.' },
      { role: 'assistant', chatId: 'a1', data: turn1Body },
      { role: 'user', chatId: 'u2', data: '최나리, 다음 공격 로테이션 들어가.' }
    ]
  };
  const character = {
    chaId: 'vb-char',
    name: '배구 시뮬레이터',
    chats: [chat],
    chatPage: 0,
    desc: '배구부 매니저 시뮬레이션 설정. '.repeat(700),
    firstMessage: unrenderedSelector,
    lorebook: [
      {
        key: '최나리, 나리, Choi Nari, Nari',
        comment: '최나리',
        content: nariSheet,
        mode: 'normal',
        insertorder: 100,
        alwaysActive: false,
        secondkey: '',
        selective: false
      },
      ...fillerLore
    ]
  };

  const f = await createGradiaFixture(t, { writingMode: 'rp', unified: false, chat, character });
  f.controls.onModel = (_idx, body) => {
    const userMsg = (body.messages || []).filter(m => m.role === 'user').map(m => m.content).join('\n');
    if (userMsg.includes('[SAME-TURN SERIAL HANDOFF]')) {
      f.controls.output = JSON.stringify({
        schema: 'gradia.serial_draft_patch.v1',
        stage: 'aide_character',
        ok: true,
        analysis: { focus: '최나리 OH 포지션 및 반말 유지 확인' },
        domain: {},
        edits: []
      });
      return;
    }
    f.controls.output = '최나리가 가볍게 고개를 끄덕였다. "공 띄워. 내가 끝낸다."';
  };

  await f.host.plugin.saveRuntimeSettings({
    ...await f.host.plugin.getRuntimeSettings(),
    mode: 'normal',
    default_preset: 'writer',
    quick_profile: 'balanced',
    turn_window: 8,
    input_assist_mode: 'off',
    multi_pipeline_mode: 'lightweight',
    enable_shadow_act: true,
    enable_character_aide: true,
    enable_world_aide: false,
    enable_plot_aide: false,
    failure_mode: 'soft',
    lore_activation_mode: 'unified',
    writing_mode: 'rp'
  });

  await f.host.hooks.beforeRequest(chat.message.map(r => ({ role: r.role, content: r.data, chatId: r.chatId, messageId: r.chatId })), 'model');

  const promptText = body => (body.messages || []).map(m => m.content).join('\n');
  const shadowPromptBody = f.prompts.find(b => !promptText(b).includes('[SAME-TURN SERIAL HANDOFF]'));
  const aideCharPromptBody = f.prompts.find(b => promptText(b).includes('[SAME-TURN SERIAL HANDOFF]'));
  assert.ok(shadowPromptBody, 'shadow_act prompt recorded');
  assert.ok(aideCharPromptBody, 'aide_character prompt recorded');

  const shadowText = promptText(shadowPromptBody);
  const aideCharText = promptText(aideCharPromptBody);

  for (const [label, txt] of [['shadow_act', shadowText], ['aide_character', aideCharText]]) {
    assert.match(txt, /Outside Hitter \(OH\)/, `${label}: retains 1. Basic Information Position: Outside Hitter (OH)`);
    assert.match(txt, /기본적으로 누구에게나 반말/, `${label}: retains 10. Speech Style`);
    assert.match(txt, /바깥에서 조깅과 스트레칭으로 워밍업을 끝내고 들어왔다/, `${label}: retains Turn 1 opening text via previousTurnLeadIn`);
    assert.doesNotMatch(txt, /강해린 선수가 있는 다른 학교/, `${label}: does not leak unrendered multi-branch CBS firstMessage`);
  }
});
