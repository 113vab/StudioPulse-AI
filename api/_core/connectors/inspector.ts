import type {
  VideoInspectionResult,
  VideoSourceType
} from '../../../src/types/video.ts';
import { getRuntimeCapabilitiesSnapshot } from '../capabilities.ts';
import { validateOutboundUrl, type DnsResolver } from '../security/urlValidator.ts';
import { ApiError } from '../security/gateway.ts';
import type { AdapterInspectOutcome, ConnectorInspectContext } from './base.ts';
import { connectorRegistry } from './registry.ts';
import { inspectYoutubeVideo } from './adapters/youtubeAdapter.ts';
import { inspectVimeoVideo } from './adapters/vimeoAdapter.ts';
import { inspectTwitchVideo } from './adapters/twitchAdapter.ts';
import { inspectHtml5Video } from './adapters/html5Adapter.ts';
import { inspectCloudStorageVideo } from './adapters/cloudStorageAdapter.ts';

export interface InspectUrlRequestOptions {
  url: string;
  requestedSourceType?: VideoSourceType;
  dnsResolver?: DnsResolver;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export async function inspectExternalVideoUrl(
  options: InspectUrlRequestOptions
): Promise<VideoInspectionResult> {
  const urlCheck = await validateOutboundUrl(options.url, {
    dnsResolver: options.dnsResolver
  });

  if (!urlCheck.valid || !urlCheck.normalizedUrl) {
    throw new ApiError(
      urlCheck.errorCode === 'PRIVATE_IP_BLOCKED' || urlCheck.errorCode === 'DISALLOWED_HOST'
        ? 403
        : 400,
      urlCheck.errorCode || 'INVALID_URL',
      urlCheck.errorMessage || 'Invalid or blocked URL.'
    );
  }

  const resolved = connectorRegistry.resolveForUrl(urlCheck.normalizedUrl);
  if (!resolved) {
    throw new ApiError(
      422,
      'UNSUPPORTED_SOURCE',
      'No registered video connector matched the provided URL.'
    );
  }

  if (
    options.requestedSourceType &&
    options.requestedSourceType !== resolved.connector.id
  ) {
    throw new ApiError(
      400,
      'SOURCE_TYPE_MISMATCH',
      `URL matched connector "${resolved.connector.id}", which does not match requested sourceType "${options.requestedSourceType}".`
    );
  }

  const snapshot = await getRuntimeCapabilitiesSnapshot();
  const runtimeStatus = resolved.connector.getRuntimeStatus(snapshot);

  const ctx: ConnectorInspectContext = {
    rawUrl: options.url,
    normalizedUrl: resolved.match.normalizedUrl || urlCheck.normalizedUrl,
    externalId: resolved.match.externalId,
    fetchOptions: {
      dnsResolver: options.dnsResolver,
      fetchImpl: options.fetchImpl,
      timeoutMs: options.timeoutMs
    }
  };

  let outcome: AdapterInspectOutcome;
  switch (resolved.connector.id) {
    case 'youtube':
      outcome = await inspectYoutubeVideo(ctx);
      break;
    case 'vimeo':
      outcome = await inspectVimeoVideo(ctx);
      break;
    case 'twitch':
      outcome = await inspectTwitchVideo(ctx);
      break;
    case 'cloud_storage':
      outcome = await inspectCloudStorageVideo(ctx);
      break;
    case 'html5':
      outcome = await inspectHtml5Video(ctx);
      break;
    default:
      outcome = {
        availability: 'unsupported',
        accessible: false,
        authRequired: false,
        drmProtected: false,
        metadata: null,
        warnings: [],
        unavailableReasons: [
          `Connector "${resolved.connector.id}" does not support external URL inspection.`
        ]
      };
  }

  return {
    inspectedAt: new Date().toISOString(),
    sourceType: resolved.connector.id,
    externalId: resolved.match.externalId,
    normalizedUrl: ctx.normalizedUrl,
    availability: outcome.availability,
    accessible: outcome.accessible,
    authRequired: outcome.authRequired,
    drmProtected: outcome.drmProtected,
    metadata: outcome.metadata,
    capabilities: resolved.connector.descriptor,
    runtimeStatus,
    limitations: resolved.connector.descriptor.knownLimitations,
    warnings: outcome.warnings,
    unavailableReasons: outcome.unavailableReasons,
    mediaProcessingStatus: {
      phase: 'not_started',
      ffprobeAvailable: snapshot.mediaProcessing.ffprobeAvailable,
      ffmpegAvailable: snapshot.mediaProcessing.ffmpegAvailable,
      message:
        'Media ingestion and FFprobe/FFmpeg processing are not executed during Phase 2 inspection.'
    }
  };
}
