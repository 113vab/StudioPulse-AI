import type { VercelRequest, VercelResponse } from '@vercel/node';
import { queryClickHouseAnalytics } from './_clickhouse';
import { runGeminiCopilotQuery } from './_gemini';

export default async function handler(req: VercelRequest, res: VercelResponse) {
  try {
    const { question } = req.body || req.query || {};

    if (!question || typeof question !== 'string') {
      return res.status(400).json({ error: 'Missing question parameter' });
    }

    // 1. Query ClickHouse through backend
    const clickhouseData = await queryClickHouseAnalytics();

    // 2. Pass relevant query results to Gemini AI
    const copilotResult = await runGeminiCopilotQuery(question, clickhouseData);

    return res.status(200).json({
      question,
      ...copilotResult,
      isLiveDatabase: clickhouseData.isLiveDatabase
    });
  } catch (error: any) {
    return res.status(500).json({ error: error.message || 'Internal Server Error' });
  }
}
