import { withApiGateway } from './_core/security/gateway.ts';

export default withApiGateway(
  {
    methods: ['GET'],
    requireAuthIfConfigured: false,
    allowCredentials: false
  },
  async () => {
    return {
      status: 200,
      body: {
        status: 'ok',
        service: 'studiopulse-api',
        uptimeSec: Math.round(process.uptime()),
        nodeVersion: process.version,
        timestamp: new Date().toISOString()
      }
    };
  }
);
