import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { DatasetValidationError, ingestDatasetBuffer } from '../api/_core/data/datasetIngestor.ts';
import { PostgresDatabase, resetGlobalPostgresDbForTests } from '../api/_core/db/postgresDb.ts';
import { startProductionServer } from '../api/_server/productionServer.ts';
import {
  clearDevEmailOutbox,
  setAuthEmailProviderForTests
} from '../api/_core/email/emailProvider.ts';
import { startThreeRolePostgresCluster, type ThreeRolePgCluster } from './helpers/pgCluster.ts';

function buildCraftedZip(
  entries: Array<{ name: string; rawData: Buffer; declaredUncompressedOverride?: number }>
): Buffer {
  const localChunks: Buffer[] = [];
  const cdChunks: Buffer[] = [];
  let offset = 0;

  for (const e of entries) {
    const compressed = zlib.deflateRawSync(e.rawData);
    const nameBuf = Buffer.from(e.name, 'utf8');
    const declaredSize = e.declaredUncompressedOverride ?? e.rawData.length;

    const localHdr = Buffer.alloc(30);
    localHdr.writeUInt32LE(0x04034b50, 0);
    localHdr.writeUInt16LE(20, 4);
    localHdr.writeUInt16LE(8, 8);
    localHdr.writeUInt32LE(compressed.length, 18);
    localHdr.writeUInt32LE(declaredSize, 22);
    localHdr.writeUInt16LE(nameBuf.length, 26);
    localChunks.push(localHdr, nameBuf, compressed);

    const cdHdr = Buffer.alloc(46);
    cdHdr.writeUInt32LE(0x02014b50, 0);
    cdHdr.writeUInt16LE(20, 4);
    cdHdr.writeUInt16LE(20, 6);
    cdHdr.writeUInt16LE(8, 10);
    cdHdr.writeUInt32LE(compressed.length, 20);
    cdHdr.writeUInt32LE(declaredSize, 24);
    cdHdr.writeUInt16LE(nameBuf.length, 28);
    cdHdr.writeUInt32LE(offset, 42);
    cdChunks.push(cdHdr, nameBuf);

    offset += localHdr.length + nameBuf.length + compressed.length;
  }

  const cdBuf = Buffer.concat(cdChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localChunks, cdBuf, eocd]);
}

describe('P0 — Production Server, Fail-Closed Readiness & Bounded XLSX Decompression', () => {
  let cluster: ThreeRolePgCluster;
  let tempDistDir: string;
  let prevEnv: Record<string, string | undefined>;

  before(async () => {
    await resetGlobalPostgresDbForTests();
    cluster = await startThreeRolePostgresCluster('studiopulse-p0-');
    tempDistDir = fs.mkdtempSync(path.join(os.tmpdir(), 'studiopulse-dist-'));
    fs.mkdirSync(path.join(tempDistDir, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(tempDistDir, 'index.html'), '<!doctype html><html><body>StudioPulse</body></html>');
    fs.writeFileSync(path.join(tempDistDir, 'assets', 'app.js'), 'console.log("ok");');

    prevEnv = {
      DATABASE_URL: process.env.DATABASE_URL,
      PG_SSL: process.env.PG_SSL,
      NODE_ENV: process.env.NODE_ENV,
      CSRF_SECRET: process.env.CSRF_SECRET,
      AUTH_RATE_LIMIT_PEPPER: process.env.AUTH_RATE_LIMIT_PEPPER,
      CLICKHOUSE_HOST: process.env.CLICKHOUSE_HOST,
      CLICKHOUSE_URL: process.env.CLICKHOUSE_URL,
      REQUIRE_CLICKHOUSE_FOR_READINESS: process.env.REQUIRE_CLICKHOUSE_FOR_READINESS
    };
    process.env.DATABASE_URL = cluster.appUrl;
    process.env.PG_SSL = 'disable';
    process.env.NODE_ENV = 'test';
    process.env.CSRF_SECRET = `p0-csrf-${crypto.randomBytes(16).toString('hex')}`;
    process.env.AUTH_RATE_LIMIT_PEPPER = `p0-pepper-${crypto.randomBytes(16).toString('hex')}`;
    delete process.env.CLICKHOUSE_HOST;
    delete process.env.CLICKHOUSE_URL;
    delete process.env.REQUIRE_CLICKHOUSE_FOR_READINESS;
    setAuthEmailProviderForTests(null);
    clearDevEmailOutbox();
  });

  after(async () => {
    setAuthEmailProviderForTests(null);
    clearDevEmailOutbox();
    await resetGlobalPostgresDbForTests();
    Object.entries(prevEnv).forEach(([k, v]) => {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    });
    fs.rmSync(tempDistDir, { recursive: true, force: true });
    await cluster.stop();
  });

  it('[Local Real-PostgreSQL + Production Node Server] serves dist/, /api/health, /api/ready, legacy routes, and authenticated CSRF routes cleanly', async () => {
    const server = await startProductionServer({
      port: 0,
      host: '127.0.0.1',
      distDir: tempDistDir
    });
    const baseUrl = `http://127.0.0.1:${server.port}`;

    try {
      const htmlRes = await fetch(`${baseUrl}/`);
      assert.equal(htmlRes.status, 200);
      assert.equal(htmlRes.headers.get('x-content-type-options'), 'nosniff');
      const htmlText = await htmlRes.text();
      assert.ok(htmlText.includes('StudioPulse'));

      const jsRes = await fetch(`${baseUrl}/assets/app.js`);
      assert.equal(jsRes.status, 200);
      assert.ok((jsRes.headers.get('cache-control') || '').includes('immutable'));

      // Verify path traversal rejection
      const traversalRes = await fetch(`${baseUrl}/..%2fpackage.json`);
      assert.ok(traversalRes.status === 403 || traversalRes.status === 404);

      const healthRes = await fetch(`${baseUrl}/api/health`);
      assert.equal(healthRes.status, 200);

      const readyRes = await fetch(`${baseUrl}/api/ready`);
      assert.equal(readyRes.status, 200);
      const readyBody = (await readyRes.json()) as {
        ready: boolean;
        dependencies: { postgres: { migrationStatusVerified: boolean; pendingMigrations: number } };
      };
      assert.equal(readyBody.ready, true);
      assert.equal(readyBody.dependencies.postgres.migrationStatusVerified, true);
      assert.equal(readyBody.dependencies.postgres.pendingMigrations, 0);

      // Verify legacy routes with fixed .ts extensions execute natively in Node
      const profilesRes = await fetch(`${baseUrl}/api/profiles`);
      assert.equal(profilesRes.status, 200);

      // Verify authenticated API registration, cookie login, CSRF, and protected /api/workspaces flow
      const regRes = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'prodserver-test@example.com',
          password: 'ProdServerPassword!123',
          displayName: 'Prod Server User'
        })
      });
      assert.equal(regRes.status, 202);

      const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'prodserver-test@example.com',
          password: 'ProdServerPassword!123'
        })
      });
      assert.equal(loginRes.status, 200);
      const cookieHeader = (loginRes.headers.get('set-cookie') || '').split(';')[0];
      assert.ok(cookieHeader.includes('sp_session='));

      const csrfRes = await fetch(`${baseUrl}/api/auth/csrf`, {
        headers: { Cookie: cookieHeader }
      });
      assert.equal(csrfRes.status, 200);
      const csrfBody = (await csrfRes.json()) as { csrfToken: string };
      assert.ok(csrfBody.csrfToken.length > 20);

      const wsRes = await fetch(`${baseUrl}/api/workspaces`, {
        headers: { Cookie: cookieHeader }
      });
      assert.equal(wsRes.status, 200);
      const wsBody = (await wsRes.json()) as { workspaces: Array<{ id: string }> };
      assert.ok(wsBody.workspaces.length >= 1);
    } finally {
      await server.close();
    }
  });

  it('[Local Real-PostgreSQL + HTTP] /api/ready fails closed (503) when database unconfigured, migration status unavailable, or ClickHouse required but missing', async () => {
    const server = await startProductionServer({
      port: 0,
      host: '127.0.0.1',
      distDir: tempDistDir
    });
    const baseUrl = `http://127.0.0.1:${server.port}`;

    try {
      // 1. ClickHouse required without configuration -> 503
      process.env.REQUIRE_CLICKHOUSE_FOR_READINESS = 'true';
      const chFail = await fetch(`${baseUrl}/api/ready`);
      assert.equal(chFail.status, 503);
      const chJson = (await chFail.json()) as { ready: boolean; dependencies: { clickhouse: { required: boolean; healthy: boolean } } };
      assert.equal(chJson.ready, false);
      assert.equal(chJson.dependencies.clickhouse.required, true);
      assert.equal(chJson.dependencies.clickhouse.healthy, false);
      delete process.env.REQUIRE_CLICKHOUSE_FOR_READINESS;

      // 2. CLICKHOUSE_HOST reconciliation without REQUIRE_CLICKHOUSE_FOR_READINESS stays 200 optional
      process.env.CLICKHOUSE_HOST = 'https://ch.internal:8443';
      const chOpt = await fetch(`${baseUrl}/api/ready`);
      assert.equal(chOpt.status, 200);
      const chOptJson = (await chOpt.json()) as { dependencies: { clickhouse: { configured: boolean; optional: boolean } } };
      assert.equal(chOptJson.dependencies.clickhouse.configured, true);
      assert.equal(chOptJson.dependencies.clickhouse.optional, true);
      delete process.env.CLICKHOUSE_HOST;

      // 3. Revoke SELECT on pg_schema_migrations temporarily -> migrationStatusVerified = false -> 503 fail closed
      const migratorDb = new PostgresDatabase({ connectionString: cluster.migratorUrl });
      await migratorDb.query('REVOKE SELECT ON pg_schema_migrations FROM studiopulse_app');
      try {
        const permFail = await fetch(`${baseUrl}/api/ready`);
        assert.equal(permFail.status, 503);
        const permJson = (await permFail.json()) as {
          ready: boolean;
          dependencies: { postgres: { connected: boolean; migrationStatusVerified: boolean } };
        };
        assert.equal(permJson.ready, false);
        assert.equal(permJson.dependencies.postgres.connected, true);
        assert.equal(permJson.dependencies.postgres.migrationStatusVerified, false);
      } finally {
        await migratorDb.query('GRANT SELECT ON pg_schema_migrations TO studiopulse_app');
        await migratorDb.close();
      }

      // 4. Missing DATABASE_URL -> 503
      process.env.DATABASE_URL = '';
      await resetGlobalPostgresDbForTests();
      const noDbRes = await fetch(`${baseUrl}/api/ready`);
      assert.equal(noDbRes.status, 503);
    } finally {
      process.env.DATABASE_URL = cluster.appUrl;
      await resetGlobalPostgresDbForTests();
      await server.close();
    }
  });

  it('[Adversarial Security] rejects XLSX Zip bombs lying in headers, extreme compression ratios, and excessive ZIP entries', async () => {
    // 1. Header lies (declares 64 bytes) while deflated XML stream expands to 40 MB (> 32 MB single-entry budget)
    const fortyMbZeroes = Buffer.alloc(40 * 1024 * 1024, 0x41);
    const liedHeaderBomb = buildCraftedZip([
      {
        name: 'xl/worksheets/sheet1.xml',
        rawData: fortyMbZeroes,
        declaredUncompressedOverride: 64
      }
    ]);

    assert.throws(
      () => ingestDatasetBuffer(liedHeaderBomb, { sourceType: 'xlsx' }),
      (err: unknown) => err instanceof DatasetValidationError && err.code === 'XLSX_DECOMPRESSION_LIMIT'
    );

    // 2. Extreme compression ratio bomb inside 32 MB budget (2 MB zeroes compressed tiny -> ratio >> 100x)
    const twoMbZeroes = Buffer.alloc(2 * 1024 * 1024, 0);
    const highRatioBomb = buildCraftedZip([
      {
        name: 'xl/worksheets/sheet1.xml',
        rawData: twoMbZeroes,
        declaredUncompressedOverride: twoMbZeroes.length
      }
    ]);

    assert.throws(
      () => ingestDatasetBuffer(highRatioBomb, { sourceType: 'xlsx' }),
      (err: unknown) => err instanceof DatasetValidationError && err.code === 'XLSX_COMPRESSION_RATIO_LIMIT'
    );

    // 3. Entry-count bomb (> 256 ZIP entries)
    const manyEntries = Array.from({ length: 260 }, (_, idx) => ({
      name: `xl/entry-${idx}.xml`,
      rawData: Buffer.from('<a/>', 'utf8')
    }));
    const entryBomb = buildCraftedZip(manyEntries);

    assert.throws(
      () => ingestDatasetBuffer(entryBomb, { sourceType: 'xlsx' }),
      (err: unknown) => err instanceof DatasetValidationError && err.code === 'XLSX_ENTRY_LIMIT'
    );
  });
});
