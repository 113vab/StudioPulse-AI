import { handleRevokeWorkspaceInvitation } from '../../../_core/workspaces/workspaceService.ts';
import { withApiGateway } from '../../../_core/security/gateway.ts';

export default withApiGateway(
  {
    methods: ['DELETE', 'POST'],
    requireAuthIfConfigured: false,
    allowCredentials: true
  },
  (ctx, req, res) => handleRevokeWorkspaceInvitation(ctx, req, res)
);
