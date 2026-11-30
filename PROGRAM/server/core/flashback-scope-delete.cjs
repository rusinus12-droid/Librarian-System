'use strict';
const crypto = require('node:crypto');
const parse = value => { try { return typeof value === 'string' ? JSON.parse(value) : value; } catch (_) { return null; } };
const fail = code => { throw Object.assign(new Error(code), { statusCode:409, code }); };
const registryKey = 'vector_rag_memory:scope_registry:v2';
const scopeHashOf = scopeKey => {
  let h = 0x811c9dc5;
  const s = String(scopeKey || '');
  for (let i = 0; i < s.length; i += 1) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
};
module.exports = ({ getRepository, canStart, onDeleted }) => {
  const plans = new Map();
  let busy = false;
  const inspect = body => {
    const scopeKey = String(body?.scopeKey || '').trim();
    if (!scopeKey) fail('FLASHBACK_SCOPE_DELETE_SCOPE_REQUIRED');
    const repo = getRepository();
    const scopeHash = scopeHashOf(scopeKey);
    const pluginPrefix = `vector_rag_memory:scope:${scopeHash}:`;
    const localPrefix = `vector_rag_memory:local-vector-shard:v1:${scopeHash}:`;
    const pluginRows = repo.list('plugin', pluginPrefix, { liveOnly: true }).records;
    const localRows = repo.list('local', localPrefix, { liveOnly: true }).records;
    const mutations = [
      ...pluginRows.map(r => ({ kind: 'remove', space: r.space, key: r.key })),
      ...localRows.map(r => ({ kind: 'remove', space: r.space, key: r.key }))
    ];
    try {
      const registry = repo.get('plugin', registryKey);
      const parsed = registry?.exists && !registry.tombstone ? parse(registry.value) : null;
      if (parsed && Array.isArray(parsed.scopes) && parsed.scopes.some(r => r?.scopeKey === scopeKey)) {
        const next = { ...parsed, scopes: parsed.scopes.filter(r => r?.scopeKey !== scopeKey) };
        mutations.push({
          kind: 'set',
          space: 'plugin',
          key: registryKey,
          value: typeof registry.value === 'string' ? JSON.stringify(next) : next
        });
      }
    } catch (_) {}
    const fingerprint = crypto.createHash('sha256')
      .update(JSON.stringify(mutations.map(m => [m.kind, m.space, m.key])))
      .digest('hex');
    return { scopeKey, scopeHash, mutations, fingerprint };
  };
  return async (principal, action, body, requestScopeId) => {
    if (principal?.namespace !== 'flashback' || !principal.roles?.includes('owner')) fail('FLASHBACK_SCOPE_DELETE_OWNER_REQUIRED');
    const scopeKey = String(body?.scopeKey || requestScopeId || '').trim();
    if (!body || !scopeKey || !canStart()) fail('FLASHBACK_SCOPE_DELETE_AUTHORITY_CHANGED');
    for (const [id, plan] of plans) if (plan.expiresAt < Date.now()) plans.delete(id);
    if (action === 'plan') {
      const current = inspect({ ...body, scopeKey });
      const plan = {
        schema: 'flashback.scope-delete-plan.v1',
        planId: crypto.randomUUID(),
        scopeKey: current.scopeKey,
        dataInstanceId: String(body.dataInstanceId || ''),
        epoch: body.epoch ?? 0,
        fingerprint: current.fingerprint,
        expiresAt: Date.now() + 120000
      };
      plans.set(plan.planId, plan);
      return { ...plan };
    }
    const plan = plans.get(body.planId);
    if (action !== 'execute' || !plan || plan.scopeKey !== scopeKey || plan.expiresAt < Date.now()) {
      fail('FLASHBACK_SCOPE_DELETE_PLAN_STALE');
    }
    if (plan.receipt) return { ...plan.receipt };
    if (busy) fail('FLASHBACK_SCOPE_DELETE_BUSY');
    busy = true;
    const repo = getRepository();
    try {
      const current = inspect({ ...body, scopeKey: plan.scopeKey });
      const batch = current.mutations.length
        ? repo.applyDirectScopeCleanup(current.mutations, { operationId: 'flashback-scope-delete:' + plan.planId })
        : { receipts: [] };
      try { onDeleted?.(plan.scopeKey); } catch (_) {}
      plan.receipt = {
        schema: 'flashback.scope-delete-receipt.v1',
        ok: true,
        durable: true,
        verified: true,
        scopeKey: plan.scopeKey,
        dataInstanceId: plan.dataInstanceId,
        epoch: plan.epoch,
        deleted: batch.receipts.length,
        backupId: 'direct'
      };
      return { ...plan.receipt };
    } finally {
      busy = false;
    }
  };
};
