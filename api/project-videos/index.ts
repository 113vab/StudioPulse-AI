import { handleListProjectVideos } from '../_core/video/projectVideoService.ts';
import { withApiGateway } from '../_core/security/gateway.ts';

export default withApiGateway(
  {
    methods: ['GET'],
    requireAuthIfConfigured: false,
    allowCredentials: true
  },
  (ctx, req, res) => handleListProjectVideos(ctx, req, res)
);
