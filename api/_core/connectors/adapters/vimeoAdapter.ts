import { safeFetch } from '../../security/urlValidator.ts';
import type { AdapterInspectOutcome, ConnectorInspectContext } from '../base.ts';

async function inspectViaVimeoOEmbed(ctx: ConnectorInspectContext): Promise<AdapterInspectOutcome> {
  const oembedUrl = `https://vimeo.com/api/oembed.json?url=${encodeURIComponent(ctx.normalizedUrl)}`;
  try {
    const resp = await safeFetch(oembedUrl, {
      ...ctx.fetchOptions,
      maxBytes: 256 * 1024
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
          `Vimeo oEmbed returned HTTP ${resp.status}; video is private, password-protected, or domain-restricted.`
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
        unavailableReasons: ['Vimeo video not found or deleted (HTTP 404).']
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
        unavailableReasons: [`Vimeo oEmbed lookup failed with HTTP ${resp.status}.`]
      };
    }

    const data = JSON.parse(resp.bodyText) as {
      title?: string;
      description?: string;
      duration?: number;
      author_name?: string;
      thumbnail_url?: string;
      width?: number;
      height?: number;
    };

    const resolution =
      typeof data.height === 'number' && data.height > 0 ? `${data.height}p` : undefined;

    return {
      availability: 'supported',
      accessible: true,
      authRequired: false,
      drmProtected: false,
      metadata: {
        title: data.title,
        description: data.description?.slice(0, 2000),
        durationSec: typeof data.duration === 'number' ? data.duration : undefined,
        author: data.author_name,
        thumbnailUrl: data.thumbnail_url,
        width: typeof data.width === 'number' ? data.width : undefined,
        height: typeof data.height === 'number' ? data.height : undefined,
        resolution,
        embedUrl: ctx.externalId
          ? `https://player.vimeo.com/video/${ctx.externalId}`
          : undefined,
        sourceMetadataMethod: 'oembed'
      },
      warnings: [
        'VIMEO_ACCESS_TOKEN not configured; inspected via official public Vimeo oEmbed.'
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
        `Vimeo oEmbed inspection failed: ${err instanceof Error ? err.message : String(err)}`
      ]
    };
  }
}

export async function inspectVimeoVideo(ctx: ConnectorInspectContext): Promise<AdapterInspectOutcome> {
  if (!ctx.externalId) {
    return {
      availability: 'unsupported',
      accessible: false,
      authRequired: false,
      drmProtected: false,
      metadata: null,
      warnings: [],
      unavailableReasons: ['Missing valid numeric Vimeo video ID.']
    };
  }

  const token = process.env.VIMEO_ACCESS_TOKEN?.trim();
  if (!token || token.startsWith('your_')) {
    return inspectViaVimeoOEmbed(ctx);
  }

  const apiUrl = `https://api.vimeo.com/videos/${encodeURIComponent(ctx.externalId)}`;
  try {
    const resp = await safeFetch(apiUrl, {
      ...ctx.fetchOptions,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.vimeo.*+json;version=3.4'
      },
      maxBytes: 512 * 1024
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
          `Vimeo API returned HTTP ${resp.status}; token lacks permission or video is access-restricted.`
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
        unavailableReasons: ['Vimeo video not found (HTTP 404).']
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
        unavailableReasons: [`Vimeo API returned HTTP ${resp.status}.`]
      };
    }

    const data = JSON.parse(resp.bodyText) as {
      name?: string;
      description?: string;
      duration?: number;
      width?: number;
      height?: number;
      user?: { name?: string };
      pictures?: { base_link?: string };
      privacy?: { embed?: string; view?: string };
    };

    const embedRestricted = data.privacy?.embed === 'private';
    const warnings = embedRestricted
      ? ['Vimeo video has privacy.embed=private; client-side embed player monitoring may be blocked.']
      : [];

    return {
      availability: embedRestricted ? 'partial' : 'supported',
      accessible: true,
      authRequired: false,
      drmProtected: false,
      metadata: {
        title: data.name,
        description: data.description?.slice(0, 2000),
        durationSec: typeof data.duration === 'number' ? data.duration : undefined,
        author: data.user?.name,
        thumbnailUrl: data.pictures?.base_link,
        width: typeof data.width === 'number' ? data.width : undefined,
        height: typeof data.height === 'number' ? data.height : undefined,
        resolution: typeof data.height === 'number' ? `${data.height}p` : undefined,
        embedUrl: embedRestricted
          ? undefined
          : `https://player.vimeo.com/video/${ctx.externalId}`,
        sourceMetadataMethod: 'official_api'
      },
      warnings,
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
        `Vimeo API request failed: ${err instanceof Error ? err.message : String(err)}`
      ]
    };
  }
}
