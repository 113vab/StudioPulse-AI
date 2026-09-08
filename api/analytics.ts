import type { VercelRequest, VercelResponse } from '@vercel/node';
import { queryClickHouseAnalytics } from './_clickhouse';

export default async function handler(_req: VercelRequest, res: VercelResponse) {
  try {
    const result = await queryClickHouseAnalytics();
    return res.status(200).json(result);
  } catch (error: any) {
    return res.status(500).json({ error: error.message || 'Internal Server Error' });
  }
}
