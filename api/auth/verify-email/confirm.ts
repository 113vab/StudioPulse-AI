import { handleVerifyEmailConfirm } from '../../_core/auth/httpService.ts';
import { withApiGateway } from '../../_core/security/gateway.ts';

export default withApiGateway(
  {
    methods: ['POST'],
    requireAuthIfConfigured: false,
    allowCredentials: true
  },
  (ctx, req, res) => handleVerifyEmailConfirm(ctx, req, res)
);
