import type {
  ConnectorCatalogEntry,
  ConnectorDescriptor,
  RuntimeCapabilitiesSnapshot,
  UrlMatchResult,
  VideoSourceType
} from '../../../src/types/video.ts';
import type { VideoSourceConnector } from './base.ts';
import { INITIAL_CONNECTORS } from './definitions.ts';

export interface ResolvedConnectorMatch {
  connector: VideoSourceConnector;
  match: UrlMatchResult;
}

export class ConnectorRegistry {
  private readonly connectors = new Map<VideoSourceType, VideoSourceConnector>();

  constructor(initial: VideoSourceConnector[] = []) {
    for (const connector of initial) {
      this.register(connector);
    }
  }

  register(connector: VideoSourceConnector): void {
    this.connectors.set(connector.id, connector);
  }

  get(id: VideoSourceType): VideoSourceConnector | undefined {
    return this.connectors.get(id);
  }

  list(): VideoSourceConnector[] {
    return Array.from(this.connectors.values());
  }

  listDescriptors(): ConnectorDescriptor[] {
    return this.list().map((c) => c.descriptor);
  }

  resolveForUrl(rawUrl: string): ResolvedConnectorMatch | null {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return null;
    }

    let best: ResolvedConnectorMatch | null = null;
    for (const connector of this.connectors.values()) {
      const match = connector.matchUrl(parsed);
      if (match.matched) {
        if (!best || match.confidence > best.match.confidence) {
          best = { connector, match };
        }
      }
    }
    return best;
  }

  resolveForUpload(): VideoSourceConnector {
    const uploadConnector = this.connectors.get('local_upload');
    if (!uploadConnector) {
      throw new Error('local_upload connector is not registered.');
    }
    return uploadConnector;
  }

  getCatalog(snapshot: RuntimeCapabilitiesSnapshot): ConnectorCatalogEntry[] {
    return this.list().map((connector) => ({
      descriptor: connector.descriptor,
      runtimeStatus: connector.getRuntimeStatus(snapshot)
    }));
  }
}

export const connectorRegistry = new ConnectorRegistry(INITIAL_CONNECTORS);
