import {
  handleCreateWorkspaceInvitation,
  handleListWorkspaceInvitations
} from '../../../_core/workspaces/workspaceService.ts';
import { withApiGateway } from '../../../_core/security/gateway.ts';

export default withApiGateway(
  {
    methods: ['GET', 'POST'],
    requireAuthIfConfigured: false,
    allowCredentials: true
  },
  (ctx, req, res) =>
    ctx.method === 'POST'
      ? handleCreateWorkspaceInvitation(ctx, req, res)
      : handleListWorkspaceInvitations(ctx, req, res)
);
