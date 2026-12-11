import { handleGetInvestigation } from '../_core/investigator/investigatorService.ts';
import { withApiGateway } from '../_core/security/gateway.ts';

export default withApiGateway(
  {
    methods: ['GET'],
    requireAuthIfConfigured: false,
    allowCredentials: true
  },
  (ctx, req, res) => handleGetInvestigation(ctx, req, res)
);
