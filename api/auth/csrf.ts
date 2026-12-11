import { handleGetCsrf } from '../_core/auth/httpService.ts';
import { withApiGateway } from '../_core/security/gateway.ts';

export default withApiGateway(
  {
    methods: ['GET'],
    requireAuthIfConfigured: false,
    allowCredentials: true
  },
  (ctx, req, res) => handleGetCsrf(ctx, req, res)
);
