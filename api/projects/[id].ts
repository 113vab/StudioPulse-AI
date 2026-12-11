import {
  handleDeleteProject,
  handleGetProject,
  handleUpdateProject
} from '../_core/workspaces/workspaceService.ts';
import { withApiGateway } from '../_core/security/gateway.ts';

export default withApiGateway(
  {
    methods: ['GET', 'PATCH', 'DELETE'],
    requireAuthIfConfigured: false,
    allowCredentials: true
  },
  (ctx, req, res) => {
    if (ctx.method === 'PATCH') return handleUpdateProject(ctx, req, res);
    if (ctx.method === 'DELETE') return handleDeleteProject(ctx, req, res);
    return handleGetProject(ctx, req, res);
  }
);
