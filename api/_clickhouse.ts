import { createClient } from '@clickhouse/client';
import { INITIAL_PROFILES } from '../src/data/mockData.ts';

export function resolveClickHouseEndpoint(): string | null {
  const endpoint = (process.env.CLICKHOUSE_HOST || process.env.CLICKHOUSE_URL || '').trim();
  if (!endpoint || endpoint.includes('your-clickhouse-host')) {
    return null;
  }
  return endpoint;
}

export function isClickHouseConfigured(): boolean {
  return Boolean(resolveClickHouseEndpoint());
}

export async function getClickHouseClient() {
  const url = resolveClickHouseEndpoint();
  if (!url) return null;

  return createClient({
    url,
    username: process.env.CLICKHOUSE_USERNAME || 'default',
    password: process.env.CLICKHOUSE_PASSWORD || '',
    database: process.env.CLICKHOUSE_DATABASE || 'default'
  });
}

export async function queryClickHouseAnalytics() {
  const client = await getClickHouseClient();

  if (!client) {
    return {
      isLiveDatabase: false,
      message: 'Live analytics database is not configured (CLICKHOUSE_HOST missing). Running on verified dataset baseline.',
      queryEngine: 'In-Memory Dataset Fallback',
      overallStats: {
        totalProfiles: INITIAL_PROFILES.length,
        avgMOS: Number((INITIAL_PROFILES.reduce((a, b) => a + b.subjectiveMOS, 0) / INITIAL_PROFILES.length).toFixed(2)),
        minMOS: 1.62,
        maxMOS: 4.78,
        avgStallSec: Number((INITIAL_PROFILES.reduce((a, b) => a + b.stallDurationSec, 0) / INITIAL_PROFILES.length).toFixed(1)),
        maxStallSec: 22.8,
        avgQoE: Number((INITIAL_PROFILES.reduce((a, b) => a + b.integratedQoEO46, 0) / INITIAL_PROFILES.length).toFixed(2))
      },
      worstProfiles: INITIAL_PROFILES.filter((p) => p.subjectiveMOS < 2.5).map((p) => ({
        pvsId: p.pvsId,
        subjectiveMOS: p.subjectiveMOS,
        stallDurationSec: p.stallDurationSec,
        context: p.context
      })),
      contextComparison: [
        { context: 'Mobile', avgMOS: 2.73, avgStallSec: 9.92 },
        { context: 'PC', avgMOS: 3.70, avgStallSec: 6.03 }
      ]
    };
  }

  try {
    // 1. Ensure Table Exists in ClickHouse
    await client.command({
      query: `
        CREATE TABLE IF NOT EXISTS p1203_profiles (
          id String,
          pvs_id String,
          profile_name String,
          context String,
          codec String,
          resolution String,
          bitrate_kbps UInt32,
          fps UInt8,
          stall_count UInt8,
          stall_duration_sec Float32,
          initial_delay_sec Float32,
          subjective_mos Float32,
          video_quality_o22 Float32,
          integrated_qoe_o46 Float32,
          status String,
          risk_level String
        ) ENGINE = MergeTree() ORDER BY (context, pvs_id);
      `
    });

    // 2. Check if table has records, seed if empty
    const countResultSet = await client.query({
      query: 'SELECT count() as cnt FROM p1203_profiles',
      format: 'JSONEachRow'
    });
    const countRows: any = await countResultSet.json();
    const rowCount = countRows && countRows[0] ? Number(countRows[0].cnt) : 0;

    if (rowCount === 0) {
      await client.insert({
        table: 'p1203_profiles',
        values: INITIAL_PROFILES.map((p) => ({
          id: p.id,
          pvs_id: p.pvsId,
          profile_name: p.profileName,
          context: p.context,
          codec: p.codec,
          resolution: p.resolution,
          bitrate_kbps: p.bitrateKbps,
          fps: p.fps,
          stall_count: p.stallCount,
          stall_duration_sec: p.stallDurationSec,
          initial_delay_sec: p.initialDelaySec,
          subjective_mos: p.subjectiveMOS,
          video_quality_o22: p.videoQualityO22,
          integrated_qoe_o46: p.integratedQoEO46,
          status: p.status,
          risk_level: p.riskLevel
        })),
        format: 'JSONEachRow'
      });
    }

    // 3. Execute Real ClickHouse Analytical SQL Queries
    const statsResult = await client.query({
      query: `
        SELECT 
          count() as totalProfiles,
          round(avg(subjective_mos), 2) as avgMOS,
          round(min(subjective_mos), 2) as minMOS,
          round(max(subjective_mos), 2) as maxMOS,
          round(avg(stall_duration_sec), 1) as avgStallSec,
          round(max(stall_duration_sec), 1) as maxStallSec,
          round(avg(integrated_qoe_o46), 2) as avgQoE
        FROM p1203_profiles;
      `,
      format: 'JSONEachRow'
    });
    const overallStats: any = (await statsResult.json())[0];

    const worstResult = await client.query({
      query: `
        SELECT pvs_id as pvsId, subjective_mos as subjectiveMOS, stall_duration_sec as stallDurationSec, context 
        FROM p1203_profiles 
        ORDER BY subjective_mos ASC 
        LIMIT 3;
      `,
      format: 'JSONEachRow'
    });
    const worstProfiles = await worstResult.json();

    const contextResult = await client.query({
      query: `
        SELECT 
          context, 
          round(avg(subjective_mos), 2) as avgMOS, 
          round(avg(stall_duration_sec), 2) as avgStallSec 
        FROM p1203_profiles 
        GROUP BY context;
      `,
      format: 'JSONEachRow'
    });
    const contextComparison = await contextResult.json();

    await client.close();

    return {
      isLiveDatabase: true,
      message: 'ClickHouse Cloud database query executed successfully.',
      queryEngine: 'ClickHouse SQL Analytical Engine',
      overallStats,
      worstProfiles,
      contextComparison
    };
  } catch (error: any) {
    console.error('ClickHouse Execution Error:', error);
    return {
      isLiveDatabase: false,
      message: `ClickHouse Connection Error: ${error.message || error}. Running on verified fallback dataset.`,
      queryEngine: 'ClickHouse Error Fallback',
      overallStats: {
        totalProfiles: INITIAL_PROFILES.length,
        avgMOS: Number((INITIAL_PROFILES.reduce((a, b) => a + b.subjectiveMOS, 0) / INITIAL_PROFILES.length).toFixed(2)),
        minMOS: 1.62,
        maxMOS: 4.78,
        avgStallSec: Number((INITIAL_PROFILES.reduce((a, b) => a + b.stallDurationSec, 0) / INITIAL_PROFILES.length).toFixed(1)),
        maxStallSec: 22.8,
        avgQoE: Number((INITIAL_PROFILES.reduce((a, b) => a + b.integratedQoEO46, 0) / INITIAL_PROFILES.length).toFixed(2))
      },
      worstProfiles: INITIAL_PROFILES.filter((p) => p.subjectiveMOS < 2.5).map((p) => ({
        pvsId: p.pvsId,
        subjectiveMOS: p.subjectiveMOS,
        stallDurationSec: p.stallDurationSec,
        context: p.context
      })),
      contextComparison: [
        { context: 'Mobile', avgMOS: 2.73, avgStallSec: 9.92 },
        { context: 'PC', avgMOS: 3.70, avgStallSec: 6.03 }
      ]
    };
  }
}
