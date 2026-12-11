import { handleCreateReport, handleListReports } from '../_core/reporting/reportService.ts';
import { withApiGateway } from '../_core/security/gateway.ts';

export default withApiGateway(
  {
    methods: ['GET', 'POST'],
    requireAuthIfConfigured: false,
    allowCredentials: true
  },
  (ctx, req, res) => {
    if (ctx.method === 'POST') return handleCreateReport(ctx, req, res);
    return handleListReports(ctx, req, res);
  }
);
