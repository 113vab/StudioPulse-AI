import { handleAnalyzeDataset } from '../../_core/data/datasetService.ts';
import { withApiGateway } from '../../_core/security/gateway.ts';

export default withApiGateway(
  {
    methods: ['POST'],
    requireAuthIfConfigured: false,
    allowCredentials: true
  },
  (ctx, req, res) => handleAnalyzeDataset(ctx, req, res)
);
