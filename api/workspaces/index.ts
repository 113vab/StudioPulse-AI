import { handleCreateWorkspace, handleListWorkspaces } from '../_core/workspaces/workspaceService.ts';
import { withApiGateway } from '../_core/security/gateway.ts';

export default withApiGateway(
  {
    methods: ['GET', 'POST'],
    requireAuthIfConfigured: false,
    allowCredentials: true
  },
  (ctx, req, res) =>
    ctx.method === 'POST'
      ? handleCreateWorkspace(ctx, req, res)
      : handleListWorkspaces(ctx, req, res)
);
