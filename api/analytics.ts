import type { VercelRequest, VercelResponse } from '@vercel/node';
import { queryClickHouseAnalytics } from './_clickhouse.ts';
import {
  applyLegacyRoutePrelude,
  recordLegacyRouteSuccess,
  sendSanitizedLegacyError
} from './_core/security/httpSecurity.ts';

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const prelude = applyLegacyRoutePrelude(req, res, ['GET']);
  if (prelude.handled) return;

  try {
    const result = await queryClickHouseAnalytics();
    recordLegacyRouteSuccess(req, prelude, 200);
    return res.status(200).json(result);
  } catch (error: unknown) {
    return sendSanitizedLegacyError(req, res, prelude, error);
  }
}
