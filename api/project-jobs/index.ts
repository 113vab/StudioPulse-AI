import { handleProjectJobs } from '../_core/jobs/postgresWorker.ts';
import { withApiGateway } from '../_core/security/gateway.ts';

export default withApiGateway(
  {
    methods: ['GET', 'POST'],
    requireAuthIfConfigured: false,
    allowCredentials: true
  },
  (ctx, req, res) => handleProjectJobs(ctx, req, res)
);
