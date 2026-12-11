import { handleUploadDataset } from '../_core/data/datasetService.ts';
import { withApiGateway } from '../_core/security/gateway.ts';

export default withApiGateway(
  {
    methods: ['POST'],
    requireAuthIfConfigured: false,
    allowCredentials: true,
    maxBodyBytes: 25 * 1024 * 1024
  },
  (ctx, req, res) => handleUploadDataset(ctx, req, res)
);
