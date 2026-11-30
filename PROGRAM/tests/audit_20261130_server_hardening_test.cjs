'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const {
  createMemorySuiteServer,
  createRecoverySafeModeServer,
  listBackupsFromDisk,
  scrubBackupFromDisk,
  isDataDirLocked
} = require('../server/server.cjs');
const { importBackupArchive } = require('../server/portable/backup_archive.cjs');
const { validateOwnerRecord } = require('../server/portable/migration_policy.cjs');
const zipWriter = require('../tools/zip_writer.cjs');
const adminPath = path.resolve(__dirname, '..', 'server', 'admin.cjs');
const toolsConfigDir = path.resolve(__dirname, 'fixtures');
void toolsConfigDir;

function rawHttp({ hostname = '127.0.0.1', port, path: reqPath, method = 'GET', headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname, port, path: reqPath, method, headers }, res => {
      let raw = '';
      res.on('data', d => raw += d);
      res.on('end', () => {
        let parsed = null;
        try { parsed = raw ? JSON.parse(raw) : {}; } catch (_) {}
        resolve({ status: res.statusCode, headers: res.headers, raw, body: parsed });
      });
    });
    req.on('error', reject);
    if (body != null) req.write(body);
    req.end();
  });
}

function runAdmin(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [adminPath, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', d => out += d);
    child.stderr.on('data', d => err += d);
    child.on('error', reject);
    child.on('close', code => resolve({ code, out, err }));
  });
}

async function main() {
  const dirs = [];
  const mkTmp = prefix => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    dirs.push(d);
    return d;
  };

  try {
    // 1. Corrupt manager-control.json self-quarantines on startup + DATA lock + backup coalescing + chunked upload guards
    const d1 = mkTmp('ms-audit-srv-');
    fs.mkdirSync(path.join(d1, 'migrations'), { recursive: true });
    fs.writeFileSync(path.join(d1, 'migrations', 'manager-control.json'), '{broken-json', 'utf8');

    const app1 = createMemorySuiteServer({ host: '127.0.0.1', port: 0, dataDir: d1, autoBackup: false });
    const addr1 = await app1.listen();
    try {
      const quarantinedFiles = fs.readdirSync(path.join(d1, 'migrations')).filter(n => n.startsWith('manager-control.json.corrupt-'));
      assert.equal(quarantinedFiles.length, 1, 'corrupt manager-control.json should be quarantined');
      assert.equal(isDataDirLocked(d1).locked, true, 'DATA lock active while server listening');

      // Second server on same DATA refuses to listen
      const appDup = createMemorySuiteServer({ host: '127.0.0.1', port: 0, dataDir: d1, autoBackup: false });
      await assert.rejects(() => appDup.listen(), /DATA_DIRECTORY_LOCKED_BY_RUNNING_SERVER/);
      await appDup.close();

      // admin.cjs restore-offline blocked by live DATA lock & insecure non-loopback http --url rejected
      const offlineBlocked = await runAdmin(['restore-offline', 'nonexistent-id', 'all', '--yes', '--data-dir', d1]);
      assert.notEqual(offlineBlocked.code, 0);
      assert.match(offlineBlocked.err, /MEMORY_SUITE_SERVER_RUNNING_STOP_BEFORE_OFFLINE_RESTORE/);

      const insecureUrl = await runAdmin(['backup', '--url', 'http://evil.example:47630', '--data-dir', d1]);
      assert.notEqual(insecureUrl.code, 0);
      assert.match(insecureUrl.err, /loopback http:\/\/ or https:\/\//);

      // Rejected origin never receives PNA header
      const badOriginRes = await rawHttp({
        port: addr1.port,
        path: '/health',
        method: 'OPTIONS',
        headers: { Origin: 'https://untrusted.example', 'Access-Control-Request-Private-Network': 'true' }
      });
      assert.equal(badOriginRes.status, 204);
      assert.equal(badOriginRes.headers['access-control-allow-origin'], undefined);
      assert.equal(badOriginRes.headers['access-control-allow-private-network'], undefined);

      // Bootstrap libra token
      const boot = await rawHttp({
        port: addr1.port,
        path: '/bootstrap',
        headers: { 'X-Memory-Suite-Plugin': 'libra' }
      });
      assert.equal(boot.status, 200);
      const libraToken = boot.body.token;
      const epochs = JSON.stringify(boot.body.resetEpochs);

      // Malformed percent-encoding on /v1/operations/:ns/:id returns 400 (not 500)
      const badOp = await rawHttp({
        port: addr1.port,
        path: '/v1/operations/libra/%E0%A4%A',
        headers: {
          Authorization: `Bearer ${libraToken}`,
          'X-Memory-Suite-Plugin': 'libra'
        }
      });
      assert.equal(badOp.status, 400);
      assert.equal(badOp.body.error, 'invalid_operation_route');

      // Chunked upload reserved-capacity overcommit check (3 x 70 MiB = 210 MiB > 192 MiB)
      const partBytes = 70 * 1024 * 1024;
      const dummyHash = crypto.createHash('sha256').update('x').digest('hex');
      const initSess = async op => await rawHttp({
        port: addr1.port,
        path: '/v1/kv/transfer-set/init',
        method: 'POST',
        headers: {
          Authorization: `Bearer ${libraToken}`,
          'X-Memory-Suite-Plugin': 'libra',
          'Content-Type': 'application/json',
          'X-Memory-Suite-Reset-Epochs': epochs
        },
        body: JSON.stringify({
          namespace: 'libra',
          space: 'plugin',
          key: `libra:audit:${op}`,
          operationId: op,
          totalBytes: partBytes,
          sha256: dummyHash
        })
      });
      const s1 = await initSess('audit_upload_reserved_01');
      assert.equal(s1.status, 200);
      const s2 = await initSess('audit_upload_reserved_02');
      assert.equal(s2.status, 200);
      const s3 = await initSess('audit_upload_reserved_03');
      assert.equal(s3.status, 429);
      assert.equal(s3.body.error, 'transfer_upload_capacity_exceeded');

      // /v1/kv/transfer-set/chunk reset-epoch mismatch & oversized chunk (> 2 MiB)
      const uploadId = s1.body.result.uploadId;
      const staleEpochChunk = await rawHttp({
        port: addr1.port,
        path: '/v1/kv/transfer-set/chunk',
        method: 'POST',
        headers: {
          Authorization: `Bearer ${libraToken}`,
          'X-Memory-Suite-Plugin': 'libra',
          'Content-Type': 'application/json',
          'X-Memory-Suite-Reset-Epochs': JSON.stringify({ libra: 999 })
        },
        body: JSON.stringify({ namespace: 'libra', uploadId, index: 0, data: 'abc' })
      });
      assert.equal(staleEpochChunk.status, 409);
      assert.equal(staleEpochChunk.body.error, 'MEMORY_SUITE_RESET_RECONNECT_REQUIRED');

      const oversizedChunk = await rawHttp({
        port: addr1.port,
        path: '/v1/kv/transfer-set/chunk',
        method: 'POST',
        headers: {
          Authorization: `Bearer ${libraToken}`,
          'X-Memory-Suite-Plugin': 'libra',
          'Content-Type': 'application/json',
          'X-Memory-Suite-Reset-Epochs': epochs
        },
        body: JSON.stringify({ namespace: 'libra', uploadId, index: 0, data: 'A'.repeat((2 * 1024 * 1024) + 100) })
      });
      assert.equal(oversizedChunk.status, 400);
      assert.equal(oversizedChunk.body.error, 'transfer_upload_chunk_too_large');

      // Concurrent auto + manual backup does NOT coalesce into the auto backup
      const autoPromise = app1.createBackup('auto', 'scheduled');
      const manualPromise = app1.createBackup('manual', 'pre-restore-audit');
      const [autoRes, manualRes] = await Promise.all([autoPromise, manualPromise]);
      assert.equal(autoRes.result.kind, 'auto');
      assert.equal(manualRes.result.kind, 'manual');
      assert.notEqual(manualRes.result.id, autoRes.result.id, 'manual backup must not reuse in-flight auto backup');

      // Backup manifest path traversal rejection in scrubBackupFromDisk + id mismatch rejection in listBackupsFromDisk
      const traversedBackup = {
        ...manualRes.result,
        path: path.join(d1, 'backups', 'manual', manualRes.result.id),
        stores: {
          ...manualRes.result.stores,
          libra: { ...manualRes.result.stores.libra, file: '../../config/server-config.json' }
        }
      };
      const scrubTrav = scrubBackupFromDisk(traversedBackup, ['libra']);
      assert.equal(scrubTrav.ok, false);
      assert.equal(scrubTrav.stores.libra.error, 'backup_member_path_escape');

      const mismatchedDir = path.join(d1, 'backups', 'manual', 'tampered-dir-name');
      fs.cpSync(path.join(d1, 'backups', 'manual', manualRes.result.id), mismatchedDir, { recursive: true });
      const listed = listBackupsFromDisk(path.join(d1, 'backups'));
      assert.equal(listed.some(item => item.id === manualRes.result.id && item.path === mismatchedDir), false, 'directory/id mismatch must be ignored');

      // importBackupArchive skips unreferenced extra entries
      const exportZip = path.join(mkTmp('ms-audit-zip-'), 'archive.zip');
      const srcDir = path.join(d1, 'backups', 'manual', manualRes.result.id);
      const stagingRoot = mkTmp('ms-audit-zipsrc-');
      const folderName = manualRes.result.id;
      fs.cpSync(srcDir, path.join(stagingRoot, folderName), { recursive: true });
      fs.writeFileSync(path.join(stagingRoot, folderName, 'stray-extra.txt'), 'should-not-be-extracted', 'utf8');
      zipWriter.createZipFromDirectory(path.join(stagingRoot, folderName), exportZip, { rootName: folderName });
      const imported = importBackupArchive({
        archivePath: exportZip,
        backupRootManual: path.join(d1, 'backups', 'manual'),
        backupIdExists: () => false
      });
      assert.equal(fs.existsSync(path.join(imported.backupDir, 'stray-extra.txt')), false, 'unreferenced extra ZIP entry must not be extracted');

      // /v1/* auth rate limit (12 failures -> 429)
      for (let i = 0; i < 12; i += 1) {
        const res = await rawHttp({
          port: addr1.port,
          path: '/v1/clients',
          headers: { Authorization: `Bearer invalid-token-${i}` }
        });
        assert.equal(res.status, 403);
      }
      const rateLimited = await rawHttp({
        port: addr1.port,
        path: '/v1/clients',
        headers: {
          Authorization: `Bearer ${libraToken}`,
          'X-Memory-Suite-Plugin': 'libra'
        }
      });
      assert.equal(rateLimited.status, 429);
      assert.equal(rateLimited.body.error, 'auth_rate_limited');
    } finally {
      await app1.close();
      assert.equal(isDataDirLocked(d1).locked, false, 'DATA lock released after close');
    }

    // 2. Recovery Safe Mode hardening: Host check, OPTIONS 204, rate limiting, remote 500 redaction
    const d2 = mkTmp('ms-audit-safe-');
    const safeLocal = createRecoverySafeModeServer({ host: '127.0.0.1', port: 0, dataDir: d2 }, new Error('sqlite malformed'));
    const safeLocalAddr = await safeLocal.listen();
    try {
      const badHost = await rawHttp({
        port: safeLocalAddr.port,
        path: '/health',
        headers: { Host: 'evil.example:47630' }
      });
      assert.equal(badHost.status, 403);
      assert.equal(badHost.body.error, 'invalid_host_header');

      const opt = await rawHttp({ port: safeLocalAddr.port, path: '/health', method: 'OPTIONS' });
      assert.equal(opt.status, 204);

      for (let i = 0; i < 12; i += 1) {
        const fail = await rawHttp({
          port: safeLocalAddr.port,
          path: '/v1/admin/backups',
          headers: { Authorization: 'Bearer wrong', 'X-Memory-Suite-Admin': '1' }
        });
        assert.equal(fail.status, 403);
      }
      const limited = await rawHttp({
        port: safeLocalAddr.port,
        path: '/v1/admin/backups',
        headers: { Authorization: `Bearer ${safeLocal.token}`, 'X-Memory-Suite-Admin': '1' }
      });
      assert.equal(limited.status, 429);
      assert.equal(limited.body.error, 'auth_rate_limited');
    } finally {
      await safeLocal.close();
    }

    // 3. migration_policy allows live JSON 'null' value
    const nullRes = validateOwnerRecord('libra', { space: 'plugin', key: 'libra:test:null', revision: 1, deleted: 0, value_json: 'null' }, null);
    assert.equal(nullRes.ok, true);
    const missingRes = validateOwnerRecord('libra', { space: 'plugin', key: 'libra:test:undef', revision: 1, deleted: 0, value_json: null }, null);
    assert.equal(missingRes.ok, false);

    process.stdout.write('audit_20261130_server_hardening_test: PASS\n');
  } finally {
    for (const d of dirs) {
      try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) {}
    }
  }
}

main().catch(error => {
  process.stderr.write(`audit_20261130_server_hardening_test: FAIL\n${error?.stack || error}\n`);
  process.exitCode = 1;
});
