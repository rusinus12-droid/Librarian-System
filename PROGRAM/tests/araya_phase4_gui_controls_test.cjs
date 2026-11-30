'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');

const ROOT = path.resolve(__dirname, '..');
const { create: createLibraHost, pause, until } = require('./fixtures/libra_gui_memory_dom_host.cjs');
const { goSettings } = require('./helpers/libra_approved_gui_navigation.cjs');
const { create: createFlashbackHost } = require('./fixtures/flashback_complete_gui_fixture.cjs');
const loadGradiaHost = require('./gradia/host.cjs').load;
const plain = v => JSON.parse(JSON.stringify(v));

async function testLibraGuiChatOverrides() {
  const s = await createLibraHost('LIBRA', 'Full');
  try {
    await s.open();
    await pause(300);
    await goSettings(s, 'memory');

    const card = await until(() => s.doc.querySelector('#libraChatOverrideCard'), 'LIBRA chat override card');
    const badge = card.querySelector('[data-libra-chat-override-badge]');
    assert.match(badge.textContent, /전역 설정 사용 중/);

    for (const ctrl of card.querySelectorAll('.field input, .field select')) {
      const lbl = ctrl.closest('.field')?.querySelector('label');
      assert.ok(lbl && lbl.getAttribute('for') === ctrl.id, `label linked to ${ctrl.id}`);
      const note = ctrl.closest('.field')?.querySelector('small');
      assert.ok(note && note.id && (ctrl.getAttribute('aria-describedby') || '').includes(note.id), `note aria-describedby linked for ${ctrl.id}`);
    }

    // Seed non-GUI API override key and verify GUI save preserves it while dropping inherited GUI fields.
    await s.api.saveLibraMemorySettings({ enabled: true, recallMaxChars: 12000, canonicalVectorQuantization: 'int8' });
    await s.api.saveChatMemorySettingsOverride('', { stateMaxItems: 19 });

    const setCtrl = (key, val) => {
      const el = card.querySelector(`[data-chat-override-key="${key}"]`);
      assert.ok(el, `control exists for ${key}`);
      el.value = String(val);
      el.dispatchEvent(new s.dom.window.Event('input', { bubbles: true }));
      el.dispatchEvent(new s.dom.window.Event('change', { bubbles: true }));
      return el;
    };

    setCtrl('enabled', 'false');
    setCtrl('recallMaxChars', '15000');
    setCtrl('canonicalVectorQuantization', 'float32');
    assert.equal(s.api.debugGuiSettingsState().dirty, false, 'chat override edits must not dirty global save bar');

    card.querySelector('[data-libra-chat-override-save]').click();
    await until(() => /오버라이드 [45]개 적용/.test(badge.textContent || ''), 'LIBRA override saved badge');

    const ov = await s.api.getChatMemorySettingsOverride();
    assert.equal(ov.enabled, false);
    assert.equal(ov.stateMaxItems, 19);
    assert.equal(ov.recallMaxChars, 15000);
    assert.equal(ov.canonicalVectorQuantization, 'float32');
    const globalMem = await s.api.getLibraMemorySettings();
    assert.equal(globalMem.enabled, true, 'global enabled stays untouched');
    assert.equal(globalMem.recallMaxChars, 12000, 'global recallMaxChars stays untouched');

    card.querySelector('[data-libra-chat-override-clear]').click();
    await until(() => /전역 설정 사용 중/.test(badge.textContent || ''), 'LIBRA override cleared badge');
    assert.deepEqual(plain(await s.api.getChatMemorySettingsOverride()), {});
    assert.equal(s.wire.length, 0);
    assert.deepEqual(s.errors, []);
  } finally {
    await s.close();
  }
}

async function testHayakuGuiChatOverrides() {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' });
  const win = dom.window;
  const doc = win.document;
  const store = new Map();
  const chat = { id: 'hayaku-chat-1', chatId: 'hayaku-chat-1', name: 'HAYAKU GUI Chat', message: [] };
  const charObj = { id: 'hayaku-char-1', chaId: 'hayaku-char-1', name: 'Hana', chats: [chat], chatPage: 0 };
  const unloads = [];
  const storage = {
    async getItem(k) { return store.has(String(k)) ? store.get(String(k)) : null; },
    async setItem(k, v) { store.set(String(k), String(v)); return true; },
    async removeItem(k) { store.delete(String(k)); return true; },
    async keys() { return Array.from(store.keys()); },
    async clear() { store.clear(); return true; },
    async length() { return store.size; },
    async key(i) { return Array.from(store.keys())[Number(i)] ?? null; }
  };
  const host = {
    pluginStorage: storage,
    safeLocalStorage: storage,
    getLocalPluginStorage: async () => storage,
    getArgument: async () => '',
    getArg: async () => '',
    setArgument: async () => true,
    registerSetting: async () => ({ id: 'h' }),
    registerButton: async () => ({ id: 'hb' }),
    unregisterUIPart: async () => true,
    onUnload: async cb => { unloads.push(cb); return true; },
    addRisuReplacer: async () => true,
    addRisuChatListener: async () => true,
    addPluginChannelListener: async () => true,
    postPluginChannelMessage: async () => true,
    getDatabase: async () => ({ characters: [charObj], personas: [] }),
    getCurrentCharacterIndex: async () => 0,
    getCurrentChatIndex: async () => 0,
    getCharacterFromIndex: async () => charObj,
    getChatFromIndex: async () => chat,
    getCharacter: async () => charObj,
    getChar: async () => charObj,
    getChat: async () => chat,
    getCurrentChat: async () => chat,
    getRuntimeInfo: async () => ({ apiVersion: '3.0' }),
    showContainer: async () => true,
    hideContainer: async () => true
  };
  const ctx = vm.createContext({
    risuai: host,
    Risuai: host,
    document: doc,
    window: win,
    navigator: win.navigator,
    Element: win.Element,
    HTMLElement: win.HTMLElement,
    HTMLInputElement: win.HTMLInputElement,
    HTMLSelectElement: win.HTMLSelectElement,
    Event: win.Event,
    CustomEvent: win.CustomEvent,
    DOMParser: win.DOMParser,
    localStorage: win.localStorage,
    sessionStorage: win.sessionStorage,
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    queueMicrotask,
    structuredClone,
    TextEncoder,
    TextDecoder,
    URL,
    AbortController,
    performance,
    crypto: globalThis.crypto,
    confirm: () => false,
    alert: () => {}
  });
  let source = fs.readFileSync(path.join(ROOT, 'plugins/HAYAKU_Locator_Continuity.js'), 'utf8');
  source = source.replace(
    '  const viewerRenderSettings = async (force = false) => {',
    '  globalThis.__hayakuGuiHook = { HAYAKU_MOCKUP_SETTINGS_PAGE, viewerMountChatOverrideCard, Memory };\n  const viewerRenderSettings = async (force = false) => {'
  );
  vm.runInContext(source, ctx, { filename: 'HAYAKU_Locator_Continuity.js', timeout: 10000 });
  try {
    const api = await until(() => ctx.HAYAKU, 'HAYAKU API');
    const hook = ctx.__hayakuGuiHook;
    const root = doc.createElement('div');
    root.innerHTML = hook.HAYAKU_MOCKUP_SETTINGS_PAGE;
    doc.body.appendChild(root);
    hook.Memory.ledgerViewer.root = root;

    await api.saveChatSettingsOverride('', { importantLimit: 32 });
    const card = hook.viewerMountChatOverrideCard(root);
    assert.ok(card, 'HAYAKU chat override card mounted');
    assert.equal(card.querySelectorAll('.setting').length, 0, 'HAYAKU card must not add .setting rows');
    assert.equal(card.querySelectorAll('[name]').length, 0, 'HAYAKU card must not add [name] fields');

    await until(() => /오버라이드 1개 적용/.test(card.querySelector('[data-hayaku-chat-override-badge]')?.textContent || ''), 'HAYAKU initial override badge');

    card.querySelector('#hayakuCoMode').value = 'deep';
    card.querySelector('#hayakuCoMode').dispatchEvent(new win.Event('change', { bubbles: true }));
    card.querySelector('#hayakuCoMaxItems').value = '12';
    card.querySelector('#hayakuCoMaxItems').dispatchEvent(new win.Event('input', { bubbles: true }));
    card.querySelector('#hayakuCoBm25').value = 'false';
    card.querySelector('#hayakuCoBm25').dispatchEvent(new win.Event('change', { bubbles: true }));
    card.querySelector('#hayakuCoPacketProfile').value = 'compact';
    card.querySelector('#hayakuCoPacketProfile').dispatchEvent(new win.Event('change', { bubbles: true }));

    assert.ok(!hook.Memory.ledgerViewer.settingsDirty, 'HAYAKU chat override edits must not mark global settingsDirty');

    card.querySelector('[data-hayaku-chat-override-save]').click();
    await until(() => /오버라이드 5개 적용/.test(card.querySelector('[data-hayaku-chat-override-badge]')?.textContent || ''), 'HAYAKU saved 5 overrides');

    const ov = plain(await api.getChatSettingsOverride());
    assert.deepEqual(ov, {
      importantLimit: 32,
      mode: 'deep',
      maxItemsPerAxis: 12,
      bm25Channel: false,
      packetProfile: 'compact'
    });
    const otherScope = await api.getEffectiveSettings('other-char:other-chat');
    assert.equal(otherScope.mode, 'auto', 'global/other scope mode remains untouched');

    card.querySelector('[data-hayaku-chat-override-clear]').click();
    await until(() => /전역 설정 사용 중/.test(card.querySelector('[data-hayaku-chat-override-badge]')?.textContent || ''), 'HAYAKU cleared badge');
    assert.deepEqual(plain(await api.getChatSettingsOverride()), {});
  } finally {
    for (const cb of unloads.reverse()) { try { await cb(); } catch (_) {} }
    win.close();
  }
}

async function testFlashbackGuiControls() {
  const s = await createFlashbackHost('Flashback', 'Source');
  try {
    await s.open();
    await pause(350);

    const card = s.doc.querySelector('#fbChatOverrideCard');
    const maintBox = s.doc.querySelector('#fbPhase4MaintenanceBox');
    assert.ok(card, 'Flashback chat override card present');
    assert.ok(maintBox, 'Flashback Phase 4 maintenance box present');

    for (const ctrl of [...card.querySelectorAll('.field input, .field select'), ...maintBox.querySelectorAll('.field input, .field select')]) {
      const lbl = ctrl.closest('.field')?.querySelector('label');
      assert.ok(lbl && lbl.getAttribute('for') === ctrl.id, `Flashback label linked to ${ctrl.id}`);
      const hint = ctrl.closest('.field')?.querySelector('.hint');
      assert.ok(hint && hint.id && (ctrl.getAttribute('aria-describedby') || '').includes(hint.id), `Flashback hint aria-describedby linked for ${ctrl.id}`);
    }

    await until(() => /전역 Flashback 설정을 그대로 사용 중/.test(s.doc.querySelector('#fbChatOverrideStatus')?.textContent || ''), 'Flashback card hydrated');

    s.doc.querySelector('#fbChatOverride_topK').value = '18';
    s.doc.querySelector('#fbChatOverride_evidenceGate').value = 'false';
    s.doc.querySelector('#fbChatOverrideSaveBtn').click();

    await until(() => /오버라이드 2개 적용/.test(s.doc.querySelector('#fbChatOverrideBadge')?.textContent || ''), 'Flashback override saved badge');
    const storedEntry = [...s.values.entries()].find(([k]) => String(k).includes('override') || String(k).includes('settings-override'));
    assert.ok(storedEntry, 'Flashback sparse override written to storage');
    const savedPayload = JSON.parse(storedEntry[1]);
    const scopeKey = savedPayload.scopeKey;
    assert.ok(scopeKey, 'Flashback scopeKey recorded');
    assert.deepEqual(savedPayload.overrides, { evidenceGate: false, topK: 18 });

    // Non-GUI API override key must be preserved when saving GUI card again.
    await s.api.saveScopeSettingsOverride(scopeKey, { recallStabilityBoost: 0.05 });
    s.doc.querySelector('#fbChatOverride_topK').value = '22';
    s.doc.querySelector('#fbChatOverrideSaveBtn').click();
    await until(() => /오버라이드 3개 적용/.test(s.doc.querySelector('#fbChatOverrideBadge')?.textContent || ''), 'Flashback override 3 saved');
    const ov = await s.api.getScopeSettingsOverride(scopeKey);
    assert.equal(ov.topK, 22);
    assert.equal(ov.evidenceGate, false);
    assert.equal(ov.recallStabilityBoost, 0.05, 'non-GUI override preserved');

    s.doc.querySelector('#fbChatOverrideClearBtn').click();
    await until(() => /전역 설정 사용 중/.test(s.doc.querySelector('#fbChatOverrideBadge')?.textContent || ''), 'Flashback override cleared badge');
    assert.deepEqual(plain(await s.api.getScopeSettingsOverride(scopeKey)), {});

    await s.click('[data-go="care"]');
    const maintDetails = s.doc.querySelector('#maintenanceManualCard');
    if (maintDetails) maintDetails.open = true;

    s.doc.querySelector('#rebindCleanRecordsBtn').click();
    const rebindDlg = await until(() => s.doc.querySelector('.overlay.is-open .dialog'), 'Flashback rebind confirm');
    rebindDlg.querySelector('.dialog__actions .btn--primary, .dialog__actions button:last-child').click();
    await until(() => /임베딩 0회/.test(s.doc.querySelector('#fbPhase4MaintenanceStatus')?.textContent || ''), 'Flashback rebind status updated');

    s.doc.querySelector('#fbPruneRetiredMaxKeep').value = '2';
    s.doc.querySelector('#pruneWorldlineRetiredBtn').click();
    const pruneDlg = await until(() => s.doc.querySelector('.overlay.is-open .dialog'), 'Flashback prune confirm');
    pruneDlg.querySelector('.dialog__actions .btn--primary, .dialog__actions button:last-child').click();
    await until(() => /세계선 퇴역 풀 정리 완료/.test(s.doc.querySelector('#fbPhase4MaintenanceStatus')?.textContent || ''), 'Flashback prune status updated');

    assert.equal(s.wire.length, 0);
    assert.deepEqual(s.errors, []);
  } finally {
    await s.close();
  }
}

async function testGradiaGuiControls() {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://fixture.invalid/', pretendToBeVisual: true });
  const w = dom.window;
  w.HTMLElement.prototype.scrollIntoView = function () {};
  const chat = { id: 'gradia-chat-1', chatId: 'gradia-chat-1', name: 'GRADIA Chat', message: [] };
  const character = { id: 'gradia-char-1', chaId: 'gradia-char-1', name: 'Rowan', chats: [chat], chatPage: 0 };
  const unloads = [];
  const f = await loadGradiaHost({
    sourceFile: path.join(ROOT, 'plugins/GRADIA.js'),
    transformSource: src => src.replace(
      '    debugRecordSafeEvidenceDiagnostic(entry = {}) {',
      '    __debugSetLastProviderError(msg) { Runtime.lastProviderError = String(msg || ""); }, debugRecordSafeEvidenceDiagnostic(entry = {}) {'
    ),
    api: {
      showContainer: async () => {},
      hideContainer: async () => {},
      onUnload: async cb => unloads.push(cb),
      getCurrentCharacterIndex: async () => 0,
      getCurrentChatIndex: async () => 0,
      getCharacter: async () => character,
      getCharacterFromIndex: async () => character,
      getChat: async () => chat,
      getChatFromIndex: async () => chat,
      getDatabase: async () => ({ characters: [character], personas: [] })
    },
    testGlobals: {
      window: w, document: w.document, HTMLElement: w.HTMLElement, Element: w.Element,
      Event: w.Event, KeyboardEvent: w.KeyboardEvent, MutationObserver: w.MutationObserver,
      requestAnimationFrame: w.requestAnimationFrame.bind(w), cancelAnimationFrame: w.cancelAnimationFrame.bind(w),
      getComputedStyle: w.getComputedStyle.bind(w), navigator: w.navigator,
      crypto: require('node:crypto').webcrypto, Response
    }
  });
  try {
    await f.plugin.openSettingsGui();
    const d = w.document;
    const ovCard = d.querySelector('section[data-page="chat"] [data-gradia-chat-override-card]');
    const diagCard = d.querySelector('section[data-page="manage"] [data-subpanel="dbg"] [data-safe-evidence-diagnostics-card]');
    assert.ok(ovCard, 'GRADIA chat override card mounted on Chat page');
    assert.ok(diagCard, 'GRADIA safe evidence diagnostics card mounted on Manage > Debug');

    await f.plugin.saveChatSettingsOverride('', { quickProfile: 'quality' });
    const modeSel = ovCard.querySelector('[data-chat-override-field="mode"]');
    const arayaSel = ovCard.querySelector('[data-chat-override-field="enableArayaMemoryRead"]');
    const timeoutInp = ovCard.querySelector('[data-chat-override-field="stageTimeoutMs"]');
    modeSel.value = 'lite';
    modeSel.dispatchEvent(new w.Event('change', { bubbles: true }));
    arayaSel.value = 'true';
    arayaSel.dispatchEvent(new w.Event('change', { bubbles: true }));
    timeoutInp.value = '45000';
    timeoutInp.dispatchEvent(new w.Event('input', { bubbles: true }));

    assert.equal(d.querySelector('[data-save]').disabled, true, 'GRADIA per-chat override edits must not mark global save bar dirty');
    assert.equal(f.plugin.debugGuiStateInfo().dirty, false);

    ovCard.querySelector('[data-gradia-chat-override-save]').click();
    await until(() => /오버라이드 4개 적용/.test(ovCard.querySelector('[data-gradia-chat-override-badge]')?.textContent || ''), 'GRADIA override saved badge');
    assert.deepEqual(plain(await f.plugin.getChatSettingsOverride()), {
      quickProfile: 'quality',
      mode: 'lite',
      stageTimeoutMs: 45000,
      enableArayaMemoryRead: true
    });

    ovCard.querySelector('[data-gradia-chat-override-clear]').click();
    await until(() => /전역 설정 사용 중/.test(ovCard.querySelector('[data-gradia-chat-override-badge]')?.textContent || ''), 'GRADIA override cleared badge');
    assert.deepEqual(plain(await f.plugin.getChatSettingsOverride()), {});

    f.plugin.__debugSetLastProviderError('LEAKY_PROVIDER_RAW_MSG_999');
    f.plugin.debugRecordSafeEvidenceDiagnostic({
      eventCode: 'BRIDGE_RETRY',
      errorCode: 'ETIMEDOUT',
      stage: 'shadow_act',
      phase: 'poll',
      attempt: 2,
      delayMs: 250,
      httpStatus: 503,
      rawBody: 'SECRET_TOKEN_MUST_NOT_APPEAR',
      prompt: 'USER_SECRET_TEXT'
    });

    diagCard.querySelector('[data-safe-evidence-diagnostics-refresh]').click();
    await until(() => diagCard.querySelector('[data-safe-evidence-diagnostics-count]')?.textContent === '1건', 'GRADIA diagnostics count 1건');
    const diagText = diagCard.textContent || '';
    assert.match(diagText, /event=BRIDGE_RETRY/);
    assert.match(diagText, /err=ETIMEDOUT/);
    assert.match(diagText, /attempt=2/);
    assert.match(diagText, /http=503/);
    assert.ok(!diagText.includes('SECRET_TOKEN_MUST_NOT_APPEAR'));
    assert.ok(!diagText.includes('USER_SECRET_TEXT'));
    assert.ok(!diagText.includes('LEAKY_PROVIDER_RAW_MSG_999'));

    diagCard.querySelector('[data-safe-evidence-diagnostics-clear]').click();
    await until(() => diagCard.querySelector('[data-safe-evidence-diagnostics-count]')?.textContent === '0건', 'GRADIA diagnostics cleared');
    assert.equal(f.plugin.getRuntime().safeEvidenceDiagnostics.length, 0);
  } finally {
    await f.plugin.closeSettingsGui();
    for (const cb of unloads) await cb();
    w.close();
  }
}

(async () => {
  await testLibraGuiChatOverrides();
  console.log('PASS: LIBRA GUI per-chat overrides');
  await testHayakuGuiChatOverrides();
  console.log('PASS: HAYAKU GUI per-chat overrides');
  await testFlashbackGuiControls();
  console.log('PASS: Flashback GUI per-chat overrides & Phase 4 maintenance');
  await testGradiaGuiControls();
  console.log('PASS: GRADIA GUI per-chat overrides & zero-leak diagnostics');
  console.log('araya_phase4_gui_controls_test: ALL PASS');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
