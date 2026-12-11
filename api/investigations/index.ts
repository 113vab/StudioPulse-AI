import {
  handleCreateInvestigation,
  handleListInvestigations
} from '../_core/investigator/investigatorService.ts';
import { withApiGateway } from '../_core/security/gateway.ts';

export default withApiGateway(
  {
    methods: ['GET', 'POST'],
    requireAuthIfConfigured: false,
    allowCredentials: true
  },
  (ctx, req, res) => {
    if (ctx.method === 'POST') return handleCreateInvestigation(ctx, req, res);
    return handleListInvestigations(ctx, req, res);
  }
);
