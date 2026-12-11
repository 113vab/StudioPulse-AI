import { handleCancelProjectJob } from '../../_core/jobs/postgresWorker.ts';
import { withApiGateway } from '../../_core/security/gateway.ts';

export default withApiGateway(
  {
    methods: ['POST'],
    requireAuthIfConfigured: false,
    allowCredentials: true
  },
  (ctx, req, res) => handleCancelProjectJob(ctx, req, res)
);
