import { handleRecordProjectQoESession } from '../_core/video/projectVideoService.ts';
import { withApiGateway } from '../_core/security/gateway.ts';

export default withApiGateway(
  {
    methods: ['POST'],
    requireAuthIfConfigured: false,
    allowCredentials: true
  },
  (ctx, req, res) => handleRecordProjectQoESession(ctx, req, res)
);
