import { handleListWorkspaceMembers } from '../../../_core/workspaces/workspaceService.ts';
import { withApiGateway } from '../../../_core/security/gateway.ts';

export default withApiGateway(
  {
    methods: ['GET'],
    requireAuthIfConfigured: false,
    allowCredentials: true
  },
  (ctx, req, res) => handleListWorkspaceMembers(ctx, req, res)
);
