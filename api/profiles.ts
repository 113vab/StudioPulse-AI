import type { VercelRequest, VercelResponse } from '@vercel/node';
import { queryClickHouseAnalytics } from './_clickhouse';
import { INITIAL_PROFILES } from '../src/data/mockData';

export default async function handler(_req: VercelRequest, res: VercelResponse) {
  try {
    const chData = await queryClickHouseAnalytics();
    return res.status(200).json({
      isLiveDatabase: chData.isLiveDatabase,
      message: chData.message,
      profiles: INITIAL_PROFILES
    });
  } catch (error: any) {
    return res.status(500).json({ error: error.message || 'Internal Server Error' });
  }
}
