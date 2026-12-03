import { withApiGateway } from './_core/security/gateway.ts';
import { getRuntimeCapabilitiesSnapshot } from './_core/capabilities.ts';
import { connectorRegistry } from './_core/connectors/registry.ts';

export default withApiGateway(
  {
    methods: ['GET'],
    rateLimitBucket: 'connectors',
    requireAuthIfConfigured: false
  },
  async () => {
    const capabilities = await getRuntimeCapabilitiesSnapshot();
    const connectors = connectorRegistry.getCatalog(capabilities);

    return {
      status: 200,
      body: {
        capabilities,
        connectors
      }
    };
  }
);
