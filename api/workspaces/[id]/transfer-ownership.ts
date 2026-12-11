import { handleTransferWorkspaceOwnership } from '../../_core/workspaces/workspaceService.ts';
import { withApiGateway } from '../../_core/security/gateway.ts';

export default withApiGateway(
  {
    methods: ['POST'],
    requireAuthIfConfigured: false,
    allowCredentials: true
  },
  (ctx, req, res) => handleTransferWorkspaceOwnership(ctx, req, res)
);
