'use strict';
// Dedicated read-only owner channel. No hook execution, global discovery, server
// principal, producer write API, or cross-plugin storage access is exposed.
module.exports = function createGradiaPluginRead(options) {
  const schema = 'memory-suite.gradia-plugin-read.v1';
  const requestChannel = 'gradia_memory_read_request_v1', responseChannel = 'gradia_memory_read_response_v1';
  const readerId = 'serial_gradation_agents_for_rp';
  const ids = { libra: 'libra', hayaku: 'hayaku_locator_continuity', flashback: 'flashback_memory' };
  const extraIds = options.extraIds && typeof options.extraIds === 'object'
    ? Object.fromEntries(Object.entries(options.extraIds).filter(([k, v]) => typeof k === 'string' && k && typeof v === 'string' && v && !Object.hasOwn(ids, k)))
    : {};
  const allIds = { ...ids, ...extraIds };
  const { fingerprint, byteLength } = options.primitives;
  const fail = code => { throw Object.assign(new Error(code), { code }); };
  const api = () => typeof options.api === 'function' ? options.api() : options.api;
  const copy = value => JSON.parse(JSON.stringify(value));
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const native = scope => ({ characterId: scope?.characterId, chatId: scope?.chatId });
  const validScope = scope => ['scopeKey', 'characterId', 'chatId'].every(key => typeof scope?.[key] === 'string'
    && scope[key].length > 0 && scope[key].length <= 512 && !/[\0\r\n]/.test(scope[key]));
  const validVisibleMessageIds = value => Array.isArray(value) && value.length <= 128
    && value.every(item => typeof item === 'string' && item.length > 0 && item.length <= 160 && !/[\0\r\n]/.test(item));
  const isValidStructuredMemoryV2 = value => {
    if (!value || typeof value !== 'object' || Array.isArray(value)
      || value.schema !== 'memory-suite.structured-memory.v2'
      || typeof value.owner !== 'string' || !value.owner) return false;
    try { return byteLength(JSON.stringify(value)) <= 262144; } catch (_) { return false; }
  };
  const budget = value => Number.isSafeInteger(value) && value >= 1 && value <= 33554432;
  let disposed = false, registered = false, sequence = 0;
  const instance = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
  const nextId = () => instance + ':' + (++sequence);
  const receipts = new Map(), pending = new Map(), issued = new Map();
  const closeRecord = record => {
    if (!record || record.closed) return;
    record.closed = true; clearTimeout(record.timer); record.read?.close?.(); record.read = null;
    receipts.delete(record.id);
  };
  const send = async (target, channel, body) => await api().postPluginChannelMessage(target, channel, body);
  const ownerBoundary = async request => {
    if (disposed) fail('LIB_READ_CANCELED');
    const value = await options.boundary();
    // Owners answer over plugin IPC in every storage mode; GRADIA only receives.
    if (!validScope(value?.scope)) fail('LIB_READ_SCOPE_UNAVAILABLE');
    if (value.transition || value.migrationRequired === true) fail('LIB_READ_BOUNDARY_CHANGED');
    if (request?.native && !same(native(value.scope), request.native)
      || request?.scope && !same(value.scope, request.scope)) fail('LIB_READ_NATIVE_SCOPE_CHANGED');
    return copy(value);
  };
  const assertRecord = async record => {
    if (!record || record.closed || !record.read) fail('LIB_READ_STALE');
    if (!same(await ownerBoundary({ scope: record.boundary.scope }), record.boundary)) fail('LIB_READ_BOUNDARY_CHANGED');
    if (await record.read.assertCurrent() !== true) fail('LIB_READ_STALE');
    if (record.closed || !same(await ownerBoundary({ scope: record.boundary.scope }), record.boundary)) fail('LIB_READ_BOUNDARY_CHANGED');
    return true;
  };
  const ownerHandler = async (message, metadata = {}) => {
    // The sender is host metadata, never a self-asserted body field.
    if (disposed || metadata.sender !== readerId || message?.schema !== schema || message.kind !== 'request'
      || typeof message.id !== 'string' || message.id.length > 160
      || !['describe', 'capture', 'current', 'release', 'select'].includes(message.action)) return;
    if (byteLength(JSON.stringify(message)) > 65536) return;
    const { id, action } = message;
    let result, record;
    try {
      if (action === 'release') { closeRecord(receipts.get(message.receipt || id)); result = { released: true }; }
      else if (action === 'describe') result = { owner: options.owner, source: 'plugin_ipc', readOnly: true, ...(await ownerBoundary(message)) };
      else if (action === 'select') {
        // Server storage is read through the server, but only the owner decides what is relevant.
        if (typeof options.select !== 'function' || typeof message.queryText !== 'string' || byteLength(message.queryText) > 16384) fail('LIB_READ_REQUEST_INVALID');
        if ((message.recentChatTurns !== undefined && !(Number.isSafeInteger(message.recentChatTurns) && message.recentChatTurns >= 0 && message.recentChatTurns <= 4096)) || (message.requestChars !== undefined && !(Number.isSafeInteger(message.requestChars) && message.requestChars >= 0)) || (message.recallBudgetChars !== undefined && !(Number.isSafeInteger(message.recallBudgetChars) && message.recallBudgetChars >= 1 && message.recallBudgetChars <= 160000)) || (message.protocolVersion !== undefined && message.protocolVersion !== 1 && message.protocolVersion !== 2) || (message.visibleMessageIds !== undefined && !validVisibleMessageIds(message.visibleMessageIds))) fail('LIB_READ_REQUEST_INVALID');
        const value = await options.boundary();
        if (!validScope(value?.scope) || value.transition || value.migrationRequired === true) fail('LIB_READ_BOUNDARY_CHANGED');
        if (!same(native(value.scope), message.native)) fail('LIB_READ_NATIVE_SCOPE_CHANGED');
        const selection = await options.select(message.queryText, () => { if (disposed) fail('LIB_READ_CANCELED'); }, { recentChatTurns: message.recentChatTurns || 0, requestChars: message.requestChars || 0, ...(message.recallBudgetChars ? { recallBudgetChars: message.recallBudgetChars } : {}), ...(message.protocolVersion ? { protocolVersion: message.protocolVersion } : {}), ...(Array.isArray(message.visibleMessageIds) ? { visibleMessageIds: message.visibleMessageIds } : {}) });
        result = { ...(selection && typeof selection === 'object' ? selection : {}), owner: options.owner, source: 'plugin_ipc', readOnly: true, scope: value.scope, engine: { source: 'owner_selection' } };
      }
      else if (action === 'current') {
        record = receipts.get(message.receipt);
        await assertRecord(record); result = { current: true, evidenceRevision: record.revision };
      } else {
        if (receipts.has(id) || receipts.size >= 16) fail('LIB_READ_BUSY');
        if (!validScope(message.scope) || !budget(message.maxCorpusBytes) || typeof message.queryText !== 'string'
          || byteLength(message.queryText) > 16384) fail('LIB_READ_REQUEST_INVALID');
        if ((message.recentChatTurns !== undefined && !(Number.isSafeInteger(message.recentChatTurns) && message.recentChatTurns >= 0 && message.recentChatTurns <= 4096)) || (message.requestChars !== undefined && !(Number.isSafeInteger(message.requestChars) && message.requestChars >= 0))) fail('LIB_READ_REQUEST_INVALID');
        const p = message.proposal;
        if (p !== undefined && (!p || p.schema !== 'gradia.input-writer-proposal.v1' || p.purpose !== 'input_writer_proposal'
          || p.factAdopted !== false || typeof p.operationId !== 'string' || !p.operationId || p.operationId.length > 160
          || !/^[a-f0-9]{64}$/.test(p.proposalDigest || '') || !/^[a-f0-9]{64}$/.test(p.nativeContextDigest || '')
          || typeof p.queryTruncated !== 'boolean' || Object.keys(p).length !== 7)) fail('LIB_READ_PROPOSAL_INVALID');
        // Reserve before the first await so timeout/release can cancel discovery
        // as well as an in-flight owner query.
        record = { id, boundary: null, read: null, closed: false };
        receipts.set(id, record);
        record.timer = setTimeout(() => closeRecord(record), options.receiptTtlMs || 1800000);
        record.timer?.unref?.();
        const boundary = await ownerBoundary(message);
        if (record.closed) fail('LIB_READ_CANCELED');
        record.boundary = boundary;
        const read = await options.capture(message, { check() { if (record.closed || disposed) fail('LIB_READ_CANCELED'); } });
        if (record.closed || disposed) { read?.close?.(); fail('LIB_READ_CANCELED'); }
        record.read = read;
        if (!Array.isArray(read?.items) || read.items.length > 4096) fail('LIB_READ_RESPONSE_INVALID');
        let bytes = 0, metadataBytes = 0;
        const seen = new Set();
        for (const item of read.items) {
          if (typeof item?.content !== 'string' || !item.id || !item.key || seen.has(JSON.stringify([item.id, item.key]))
            || item.source?.namespace !== options.owner) fail('LIB_READ_RESPONSE_INVALID');
          seen.add(JSON.stringify([item.id, item.key])); bytes += byteLength(item.content);
          const size = byteLength(JSON.stringify({ ...item, content: '' })); metadataBytes += size;
          if (size > 65536 || metadataBytes > 1048576 || bytes > message.maxCorpusBytes) fail('LIB_READ_BUDGET_EXCEEDED');
        }
        record.revision = fingerprint(JSON.stringify([instance, id, boundary, read.items]));
        await assertRecord(record);
        result = { owner: options.owner, source: 'plugin_ipc', readOnly: true, complete: true, scope: boundary.scope,
          receipt: id, evidenceRevision: record.revision, items: read.items, corpusBytes: bytes, engine: read.engine || null };
      }
      await send(readerId, responseChannel, { schema, kind: 'response', id, action, result });
    } catch (error) {
      if (record) closeRecord(record);
      await send(readerId, responseChannel, { schema, kind: 'response', id, action,
        error: /^LIB_READ_[A-Z_]+$/.test(error?.code || '') ? error.code : 'LIB_READ_OWNER_UNAVAILABLE' });
    }
  };
  const release = (owner, receipt) => {
    issued.delete(receipt);
    // A release uses the capture ID and also cancels an owner operation that is
    // still running; it never releases an unrelated request's receipt.
    return send(allIds[owner], requestChannel, { schema, kind: 'request', id: receipt, action: 'release', receipt }).catch(() => {});
  };
  const readerHandler = (message, metadata = {}) => {
    if (disposed || message?.schema !== schema || message.kind !== 'response') return;
    const record = pending.get(message.id);
    if (!record || metadata.sender !== allIds[record.owner] || message.action !== record.action) return;
    if (!message.error && record.action === 'capture' && message.result?.receipt !== message.id) {
      record.finish(Object.assign(new Error('LIB_READ_RESPONSE_INVALID'), { code: 'LIB_READ_RESPONSE_INVALID' })); return;
    }
    record.finish(message.error ? Object.assign(new Error(message.error), { code: message.error }) : null, message.result);
  };
  let starting = null;
  const register = async () => {
    if (disposed) fail('LIB_READ_CANCELED');
    if (registered) return true;
    const host = api();
    if (typeof host?.addPluginChannelListener !== 'function' || typeof host?.postPluginChannelMessage !== 'function') fail('LIB_READ_IPC_UNAVAILABLE');
    const channel = options.role === 'owner' ? requestChannel : responseChannel;
    const handler = options.role === 'owner' ? ownerHandler : readerHandler;
    if (await host.addPluginChannelListener(channel, handler) === false) fail('LIB_READ_IPC_UNAVAILABLE');
    if (disposed) { await host.removePluginChannelListener?.(channel, handler); fail('LIB_READ_CANCELED'); }
    registered = true; return true;
  };
  const start = async () => {
    if (!starting) starting = register().finally(() => { starting = null; });
    return await starting;
  };
  const rpc = async (owner, action, body = {}, signal) => {
    await start();
    if (signal?.aborted) fail('LIB_READ_CANCELED');
    const id = nextId();
    if (action === 'capture') issued.set(id, owner);
    return await new Promise((resolve, reject) => {
      const record = { owner, action, finish(error, result) {
        if (!pending.delete(id)) return;
        clearTimeout(record.timer); signal?.removeEventListener('abort', record.abort);
        if (error && action === 'capture') void release(owner, id);
        error ? reject(error) : resolve(result);
      } };
      record.abort = () => record.finish(Object.assign(new Error('LIB_READ_CANCELED'), { code: 'LIB_READ_CANCELED' }));
      record.timer = setTimeout(() => record.finish(Object.assign(new Error('LIB_READ_TIMEOUT'), { code: 'LIB_READ_TIMEOUT' })),
        action === 'describe' ? (options.describeTimeoutMs || 3000) : (options.timeoutMs || 25000));
      pending.set(id, record); signal?.addEventListener('abort', record.abort, { once: true });
      if (signal?.aborted) { record.abort(); return; }
      void send(allIds[owner], requestChannel, { schema, kind: 'request', id, action, ...body })
        .catch(() => record.finish(Object.assign(new Error('LIB_READ_IPC_UNAVAILABLE'), { code: 'LIB_READ_IPC_UNAVAILABLE' })));
    });
  };
  const describe = async (scope, owners = Object.keys(ids)) => {
    const scopes = {}, unavailable = {};
    await Promise.all(owners.map(async owner => {
      try {
        const result = await rpc(owner, 'describe', { native: native(scope) });
        if (result?.owner !== owner || result.source !== 'plugin_ipc' || result.readOnly !== true
          || !validScope(result.scope) || !same(native(result.scope), native(scope))) fail('LIB_READ_RESPONSE_INVALID');
        scopes[owner] = result.scope;
      } catch (error) { unavailable[owner] = error.code || 'LIB_READ_IPC_UNAVAILABLE'; }
    }));
    if (disposed) fail('LIB_READ_CANCELED');
    // Stable owner order is part of binding identity, independent of RPC order.
    const ordered = Object.fromEntries(Object.keys(allIds).filter(owner => scopes[owner]).map(owner => [owner, scopes[owner]]));
    // Keep each owner's refusal (scope unavailable, boundary changed, IPC unavailable)
    // so diagnostics can tell why an owner is missing. Storage mode is not a reason.
    if (!Object.keys(ordered).length) throw Object.assign(new Error('LIB_READ_PLUGIN_OWNERS_UNAVAILABLE'), { code: 'LIB_READ_PLUGIN_OWNERS_UNAVAILABLE', unavailable });
    return { scope: ordered[Object.keys(ordered)[0]], scopes: ordered, unavailable };
  };
  // Product rules: docs/gradia/LIB-COMPAT-CONTRACT-20261104.md
  // What the response request looks like, so an owner searches as if it had received that request itself.
  // Numbers only: a request must stay small, and the owner holds the chat itself.
  const runHints = owner => options.runHints?.(owner) || {};
  // Absent means nothing answered. A refusal (for example server-only storage) is still an installed owner.
  const select = async (owner, scope, queryText, signal, extraHints = {}) => {
    try {
      const result = await rpc(owner, 'select', { native: native(scope), queryText, ...runHints(owner), ...(extraHints && typeof extraHints === 'object' ? extraHints : {}) }, signal);
      if (result?.owner !== owner || result.source !== 'plugin_ipc' || result.readOnly !== true || typeof result.content !== 'string'
        || !result.scope || typeof result.scope !== 'object'
        || result.scope.characterId !== scope?.characterId || result.scope.chatId !== scope?.chatId) fail('LIB_READ_RESPONSE_INVALID');
      return {
        owner,
        content: result.content,
        scope: result.scope,
        engine: result.engine || null,
        ...(result.storyClock && typeof result.storyClock === 'object' ? { storyClock: result.storyClock } : {}),
        ...(isValidStructuredMemoryV2(result.structured) ? { structured: result.structured } : {})
      };
    } catch (error) {
      if (signal?.aborted || /CANCELED/.test(error?.code || '')) throw error;
      if (/IPC_UNAVAILABLE|TIMEOUT|SCOPE_UNAVAILABLE|BOUNDARY_CHANGED|NATIVE_SCOPE_CHANGED|OWNER_UNAVAILABLE|UNIFIED_UNAVAILABLE/.test(error?.code || '')) return { absent: true, code: error.code || 'LIB_READ_OWNER_UNAVAILABLE' };
      throw error;
    }
  };
  const createClient = scopes => Object.freeze({ schema: 'memory-suite.memory-read-client.v1', pluginId: readerId,
    async openReadSession(scope, input = {}) {
      const requestedOwners = Object.keys(scopes), captured = [];
      let closed = false, stale = false;
      const close = () => { if (closed) return; closed = true; for (const value of captured) void release(value.owner, value.receipt); };
      const assertCurrentSync = () => {
        options.check?.();
        if (input.signal?.aborted) fail('LIB_READ_CANCELED');
        if (closed || stale || disposed) fail('LIB_READ_STALE');
        return true;
      };
      try {
        options.check?.();
        if (!budget(input.maxCorpusBytes) || !same(scope, scopes[requestedOwners[0]])) fail('LIB_READ_REQUEST_INVALID');
        // Availability is checked before expensive capture. Missing optional
        // owners do not impose the capture timeout or suppress healthy peers.
        // A route that turned an owner off is not asked at all.
        const connStatus = typeof LibReadConnection !== 'undefined' && typeof LibReadConnection.status === 'function' ? LibReadConnection.status() : null;
        const routeOwners = input.proposal ? null : connStatus?.draftReadOwners;
        const allowedOwners = Array.isArray(routeOwners) ? requestedOwners.filter(owner => routeOwners.includes(owner)) : [];
        // An empty route means the user turned these owners off, never "ask everyone".
        if (Array.isArray(routeOwners) && !allowedOwners.length) fail('LIB_READ_OWNERS_DISABLED');
        const available = await describe(scope, allowedOwners.length ? allowedOwners : requestedOwners);
        assertCurrentSync();
        const owners = Object.keys(available.scopes);
        for (const owner of owners) if (!same(available.scopes[owner], scopes[owner])) fail('LIB_READ_NATIVE_SCOPE_CHANGED');
        let corpusBytes = 0;
        const items = [], unavailableOwners = { ...available.unavailable };
        let firstRefusal = null;
        for (const owner of owners) {
          assertCurrentSync();
          const remaining = input.maxCorpusBytes - corpusBytes;
          if (remaining < 1) fail('LIB_READ_BUDGET_EXCEEDED');
          let result;
          try {
            result = await rpc(owner, 'capture', { scope: scopes[owner], queryText: input.queryText || '', ...runHints(owner),
              maxCorpusBytes: remaining, ...(input.proposal ? { proposal: input.proposal } : {}) }, input.signal);
          } catch (error) {
            // One owner's refusal must not take its peers' memory with it. Cancellation and
            // changed sources still stop the whole read.
            if (/CANCELED|STALE|SUPERSEDED|CHANGED/.test(error?.code || '')) throw error;
            unavailableOwners[owner] = error?.code || 'LIB_READ_OWNER_UNAVAILABLE';
            firstRefusal ||= error;
            continue;
          }
          // Retain the receipt before validating the response or cancellation.
          if (typeof result?.receipt === 'string') captured.push({ ...result, owner });
          assertCurrentSync();
          if (result?.source !== 'plugin_ipc' || result.owner !== owner || !result.receipt
            || !same(result.scope, scopes[owner]) || result.readOnly !== true || result.complete !== true
            || !/^[a-f0-9]{64}$/.test(result.evidenceRevision || '') || !Array.isArray(result.items)) fail('LIB_READ_RESPONSE_INVALID');
          let actual = 0;
          for (const item of result.items) {
            if (typeof item?.content !== 'string' || item.source?.namespace !== owner) fail('LIB_READ_RESPONSE_INVALID');
            actual += byteLength(item.content); items.push({ ...item, owner });
          }
          if (actual !== result.corpusBytes || actual > remaining || items.length > 4096) fail('LIB_READ_BUDGET_EXCEEDED');
          corpusBytes += actual;
        }
        if (!captured.length && firstRefusal) throw firstRefusal;
        const answeringOwners = captured.map(value => value.owner);
        const evidenceRevision = fingerprint(JSON.stringify(captured.map(value => [value.owner, value.evidenceRevision])));
        const assertCurrent = async () => {
          try {
            assertCurrentSync();
            const found = await describe(scope, answeringOwners);
            assertCurrentSync();
            for (const owner of answeringOwners) if (!same(found.scopes[owner], scopes[owner])) fail('LIB_READ_OWNER_UNAVAILABLE');
            for (const value of captured) {
              const now = await rpc(value.owner, 'current', { receipt: value.receipt }, input.signal);
              if (now?.current !== true || now.evidenceRevision !== value.evidenceRevision) fail('LIB_READ_STALE');
            }
            return assertCurrentSync();
          } catch (error) { stale = true; close(); throw error; }
        };
        await assertCurrent();
        return Object.freeze({ source: 'plugin_ipc', engine: {
          purpose: input.proposal ? 'input_writer_proposal' : 'response_evidence',
          ...(input.proposal ? { proposal: copy(input.proposal) } : {}),
          sourceByOwner: Object.fromEntries(captured.map(value =>
          [value.owner, value.owner === 'libra' ? 'unified_engine' : 'published_owner_memory'])),
          ...(Object.keys(unavailableOwners).length ? { unavailableOwners } : {}) },
          snapshot: { schema: 'memory-suite.memory-read-session.v1', complete: true, readOnly: true, scope,
            owners: answeringOwners, items, evidenceRevision, corpusBytes, maxCorpusBytes: input.maxCorpusBytes },
          assertCurrent, assertCurrentSync, close });
      } catch (error) { close(); throw error; }
    }
  });
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    for (const record of [...pending.values()]) record.finish(Object.assign(new Error('LIB_READ_CANCELED'), { code: 'LIB_READ_CANCELED' }));
    for (const [receipt, owner] of [...issued]) await release(owner, receipt);
    for (const record of [...receipts.values()]) closeRecord(record);
    if (registered) try { await api()?.removePluginChannelListener?.(options.role === 'owner' ? requestChannel : responseChannel,
      options.role === 'owner' ? ownerHandler : readerHandler); } catch (_) { /* Host teardown can remove the channel API first. */ }
    registered = false;
  };
  return Object.freeze({ start, describe, select, createClient, dispose });
};
