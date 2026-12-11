import type { VercelRequest, VercelResponse } from '@vercel/node';
import { queryClickHouseAnalytics } from './_clickhouse.ts';
import { INITIAL_PROFILES } from '../src/data/mockData.ts';
import {
  applyLegacyRoutePrelude,
  recordLegacyRouteSuccess,
  sendSanitizedLegacyError
} from './_core/security/httpSecurity.ts';

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const prelude = applyLegacyRoutePrelude(req, res, ['GET']);
  if (prelude.handled) return;

  try {
    const chData = await queryClickHouseAnalytics();
    recordLegacyRouteSuccess(req, prelude, 200);
    return res.status(200).json({
      isLiveDatabase: chData.isLiveDatabase,
      message: chData.message,
      profiles: INITIAL_PROFILES
    });
  } catch (error: unknown) {
    return sendSanitizedLegacyError(req, res, prelude, error);
  }
}
