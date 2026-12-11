import type { VercelRequest, VercelResponse } from '@vercel/node';
import { queryClickHouseAnalytics } from './_clickhouse.ts';
import { runGeminiCopilotQuery } from './_gemini.ts';
import {
  applyLegacyRoutePrelude,
  recordLegacyRouteSuccess,
  sendSanitizedLegacyError
} from './_core/security/httpSecurity.ts';

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const prelude = applyLegacyRoutePrelude(req, res, ['GET', 'POST']);
  if (prelude.handled) return;

  try {
    const { question } = req.body || req.query || {};

    if (!question || typeof question !== 'string') {
      return res.status(400).json({ error: 'Missing question parameter', requestId: prelude.requestId });
    }

    // 1. Query ClickHouse through backend
    const clickhouseData = await queryClickHouseAnalytics();

    // 2. Pass relevant query results to Gemini AI
    const copilotResult = await runGeminiCopilotQuery(question, clickhouseData);

    recordLegacyRouteSuccess(req, prelude, 200);
    return res.status(200).json({
      question,
      ...copilotResult,
      isLiveDatabase: clickhouseData.isLiveDatabase
    });
  } catch (error: unknown) {
    return sendSanitizedLegacyError(req, res, prelude, error);
  }
}
