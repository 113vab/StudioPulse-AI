import { safeFetch } from '../../security/urlValidator.ts';
import type { AdapterInspectOutcome, ConnectorInspectContext } from '../base.ts';

function getExplicitCloudDomains(): string[] {
  return (process.env.CLOUD_STORAGE_ALLOWED_DOMAINS || '')
    .split(',')
    .map((d) => d.trim().toLowerCase())
    .filter(Boolean);
}

function isAuthorizedCloudHost(hostname: string): { allowed: boolean; reason?: string } {
  const lower = hostname.toLowerCase();
  const explicitDomains = getExplicitCloudDomains();
  if (explicitDomains.length > 0) {
    const matched = explicitDomains.some((d) => lower === d || lower.endsWith(`.${d}`));
    return matched
      ? { allowed: true }
      : {
          allowed: false,
          reason: `Host "${lower}" is not listed in CLOUD_STORAGE_ALLOWED_DOMAINS.`
        };
  }

  if (process.env.CLOUD_STORAGE_REQUIRE_ALLOWLIST === 'true') {
    return {
      allowed: false,
      reason: 'CLOUD_STORAGE_ALLOWED_DOMAINS must be configured when CLOUD_STORAGE_REQUIRE_ALLOWLIST=true.'
    };
  }

  const recognizedProvider =
    lower === 'storage.googleapis.com' ||
    lower.endsWith('.storage.googleapis.com') ||
    lower.endsWith('.s3.amazonaws.com') ||
    /\.s3\.[a-z0-9-]+\.amazonaws\.com$/.test(lower) ||
    lower.endsWith('.blob.core.windows.net') ||
    lower.endsWith('.r2.cloudflarestorage.com');

  return recognizedProvider
    ? { allowed: true }
    : {
        allowed: false,
        reason: `Host "${lower}" is not a recognized or allowlisted cloud storage provider.`
      };
}

export async function inspectCloudStorageVideo(
  ctx: ConnectorInspectContext
): Promise<AdapterInspectOutcome> {
  let parsed: URL;
  try {
    parsed = new URL(ctx.normalizedUrl);
  } catch {
    return {
      availability: 'unsupported',
      accessible: false,
      authRequired: false,
      drmProtected: false,
      metadata: null,
      warnings: [],
      unavailableReasons: ['Invalid cloud storage URL.']
    };
  }

  if (parsed.protocol !== 'https:') {
    return {
      availability: 'blocked',
      accessible: false,
      authRequired: false,
      drmProtected: false,
      metadata: null,
      warnings: [],
      unavailableReasons: ['Cloud storage URLs must use HTTPS.']
    };
  }

  const authCheck = isAuthorizedCloudHost(parsed.hostname);
  if (!authCheck.allowed) {
    return {
      availability: 'auth_required',
      accessible: false,
      authRequired: true,
      drmProtected: false,
      metadata: null,
      warnings: [],
      unavailableReasons: [authCheck.reason || 'Cloud storage domain is not authorized.']
    };
  }

  try {
    const resp = await safeFetch(ctx.normalizedUrl, {
      ...ctx.fetchOptions,
      method: 'HEAD',
      maxBytes: 64 * 1024
    });

    if (resp.status === 401 || resp.status === 403) {
      return {
        availability: 'auth_required',
        accessible: false,
        authRequired: true,
        drmProtected: false,
        metadata: null,
        warnings: [],
        unavailableReasons: [
          `Cloud storage object returned HTTP ${resp.status}; a valid signed URL or authorized bucket access is required.`
        ]
      };
    }

    if (resp.status === 404) {
      return {
        availability: 'unavailable',
        accessible: false,
        authRequired: false,
        drmProtected: false,
        metadata: null,
        warnings: [],
        unavailableReasons: ['Cloud storage object was not found (HTTP 404).']
      };
    }

    if (!resp.ok) {
      return {
        availability: 'unavailable',
        accessible: false,
        authRequired: false,
        drmProtected: false,
        metadata: null,
        warnings: [],
        unavailableReasons: [`Cloud storage object returned HTTP ${resp.status}.`]
      };
    }

    const contentType = (resp.headers.get('content-type') || '').toLowerCase();
    const contentLengthHeader = resp.headers.get('content-length');
    const fileSizeBytes =
      contentLengthHeader && /^\d+$/.test(contentLengthHeader)
        ? Number(contentLengthHeader)
        : undefined;
    const acceptRanges = (resp.headers.get('accept-ranges') || '').toLowerCase() === 'bytes';
    const corsAllowed = Boolean(resp.headers.get('access-control-allow-origin'));
    const filename = parsed.pathname.split('/').pop() || 'Cloud Storage Media';

    return {
      availability: 'partial',
      accessible: true,
      authRequired: false,
      drmProtected: false,
      metadata: {
        title: filename,
        mimeType: contentType ? contentType.split(';')[0] : undefined,
        fileSizeBytes,
        acceptRanges,
        corsAllowed,
        sourceMetadataMethod: 'html_metadata'
      },
      warnings: [
        'Authorized cloud object headers verified; deep container metadata (codec/duration/resolution) requires Phase 3 FFprobe inspection.'
      ],
      unavailableReasons: []
    };
  } catch (err) {
    return {
      availability: 'unavailable',
      accessible: false,
      authRequired: false,
      drmProtected: false,
      metadata: null,
      warnings: [],
      unavailableReasons: [
        `Cloud storage inspection failed: ${err instanceof Error ? err.message : String(err)}`
      ]
    };
  }
}
