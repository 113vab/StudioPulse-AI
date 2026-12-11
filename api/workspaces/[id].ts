import {
  handleDeleteWorkspace,
  handleGetWorkspace,
  handleUpdateWorkspace
} from '../_core/workspaces/workspaceService.ts';
import { withApiGateway } from '../_core/security/gateway.ts';

export default withApiGateway(
  {
    methods: ['GET', 'PATCH', 'DELETE'],
    requireAuthIfConfigured: false,
    allowCredentials: true
  },
  (ctx, req, res) => {
    if (ctx.method === 'PATCH') return handleUpdateWorkspace(ctx, req, res);
    if (ctx.method === 'DELETE') return handleDeleteWorkspace(ctx, req, res);
    return handleGetWorkspace(ctx, req, res);
  }
);
