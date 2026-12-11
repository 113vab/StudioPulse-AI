import {
  handleRemoveWorkspaceMember,
  handleUpdateWorkspaceMemberRole
} from '../../../_core/workspaces/workspaceService.ts';
import { withApiGateway } from '../../../_core/security/gateway.ts';

export default withApiGateway(
  {
    methods: ['PATCH', 'DELETE'],
    requireAuthIfConfigured: false,
    allowCredentials: true
  },
  (ctx, req, res) =>
    ctx.method === 'DELETE'
      ? handleRemoveWorkspaceMember(ctx, req, res)
      : handleUpdateWorkspaceMemberRole(ctx, req, res)
);
