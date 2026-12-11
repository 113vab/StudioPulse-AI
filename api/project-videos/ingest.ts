import { handleIngestProjectVideo } from '../_core/video/projectVideoService.ts';
import { withApiGateway } from '../_core/security/gateway.ts';

export default withApiGateway(
  {
    methods: ['POST'],
    requireAuthIfConfigured: false,
    allowCredentials: true,
    maxBodyBytes: 25 * 1024 * 1024
  },
  (ctx, req, res) => handleIngestProjectVideo(ctx, req, res)
);
