import type { VideoChapter } from '../../../../src/types/video.ts';
import { safeFetch } from '../../security/urlValidator.ts';
import type { AdapterInspectOutcome, ConnectorInspectContext } from '../base.ts';

function parseIso8601Duration(iso: string | undefined): number | undefined {
  if (!iso) return undefined;
  const match = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(iso);
  if (!match) return undefined;
  const hours = Number(match[1] || 0);
  const minutes = Number(match[2] || 0);
  const seconds = Number(match[3] || 0);
  return hours * 3600 + minutes * 60 + seconds;
}

function parseDescriptionChapters(description: string | undefined): VideoChapter[] | undefined {
  if (!description) return undefined;
  const chapters: VideoChapter[] = [];
  const lineRegex = /^\s*(\d{1,2}:)?(\d{1,2}):(\d{2})\s+[-–—]?\s*(.+)$/gm;
  let match: RegExpExecArray | null;
  while ((match = lineRegex.exec(description)) !== null) {
    const hours = match[1] ? Number(match[1].replace(':', '')) : 0;
    const mins = Number(match[2]);
    const secs = Number(match[3]);
    const title = match[4].trim();
    if (title && mins < 60 && secs < 60) {
      chapters.push({
        startSec: hours * 3600 + mins * 60 + secs,
        title: title.slice(0, 120)
      });
    }
    if (chapters.length >= 100) break;
  }
  return chapters.length >= 2 ? chapters : undefined;
}

async function inspectViaYoutubeOEmbed(
  ctx: ConnectorInspectContext
): Promise<AdapterInspectOutcome> {
  const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(ctx.normalizedUrl)}&format=json`;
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
          `YouTube oEmbed returned HTTP ${resp.status}; embedding is disabled or video requires owner authorization.`
        ]
      };
    }

    if (resp.status === 404 || resp.status === 400) {
      return {
        availability: 'unavailable',
        accessible: false,
        authRequired: false,
        drmProtected: false,
        metadata: null,
        warnings: [],
        unavailableReasons: [
          `YouTube video was not found or is private/unavailable (oEmbed HTTP ${resp.status}).`
        ]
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
        unavailableReasons: [`YouTube oEmbed lookup failed with HTTP ${resp.status}.`]
      };
    }

    const data = JSON.parse(resp.bodyText) as {
      title?: string;
      author_name?: string;
      thumbnail_url?: string;
      width?: number;
      height?: number;
    };

    return {
      availability: 'partial',
      accessible: true,
      authRequired: false,
      drmProtected: false,
      metadata: {
        title: data.title,
        author: data.author_name,
        thumbnailUrl: data.thumbnail_url,
        width: typeof data.width === 'number' ? data.width : undefined,
        height: typeof data.height === 'number' ? data.height : undefined,
        embedUrl: ctx.externalId
          ? `https://www.youtube.com/embed/${ctx.externalId}`
          : undefined,
        sourceMetadataMethod: 'oembed'
      },
      warnings: [
        'YOUTUBE_API_KEY is not configured; using official YouTube oEmbed (duration, description, and caption status are unavailable).'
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
        `YouTube oEmbed inspection failed: ${err instanceof Error ? err.message : String(err)}`
      ]
    };
  }
}

export async function inspectYoutubeVideo(
  ctx: ConnectorInspectContext
): Promise<AdapterInspectOutcome> {
  if (!ctx.externalId) {
    return {
      availability: 'unsupported',
      accessible: false,
      authRequired: false,
      drmProtected: false,
      metadata: null,
      warnings: [],
      unavailableReasons: ['Missing valid YouTube video ID.']
    };
  }

  const apiKey = process.env.YOUTUBE_API_KEY?.trim();
  if (!apiKey || apiKey.startsWith('your_')) {
    return inspectViaYoutubeOEmbed(ctx);
  }

  const apiUrl =
    `https://www.googleapis.com/youtube/v3/videos?part=snippet,contentDetails,status` +
    `&id=${encodeURIComponent(ctx.externalId)}&key=${encodeURIComponent(apiKey)}`;

  try {
    const resp = await safeFetch(apiUrl, {
      ...ctx.fetchOptions,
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
          `YouTube Data API returned HTTP ${resp.status}; verify YOUTUBE_API_KEY permissions or quota.`
        ]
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
        unavailableReasons: [`YouTube Data API returned HTTP ${resp.status}.`]
      };
    }

    const payload = JSON.parse(resp.bodyText) as {
      items?: Array<{
        snippet?: {
          title?: string;
          description?: string;
          channelTitle?: string;
          liveBroadcastContent?: string;
          thumbnails?: {
            high?: { url?: string; width?: number; height?: number };
            medium?: { url?: string };
            default?: { url?: string };
          };
        };
        contentDetails?: {
          duration?: string;
          definition?: string;
          caption?: string;
        };
        status?: {
          privacyStatus?: string;
          embeddable?: boolean;
        };
      }>;
    };

    const item = payload.items?.[0];
    if (!item) {
      return {
        availability: 'unavailable',
        accessible: false,
        authRequired: false,
        drmProtected: false,
        metadata: null,
        warnings: [],
        unavailableReasons: [
          'Video not returned by YouTube Data API (it may be private, deleted, or region-restricted).'
        ]
      };
    }

    const warnings: string[] = [];
    const embeddable = item.status?.embeddable !== false;
    if (!embeddable) {
      warnings.push(
        'Content owner disabled embedding (status.embeddable=false); YouTube IFrame playback monitoring will be unavailable.'
      );
    }

    const durationSec = parseIso8601Duration(item.contentDetails?.duration);
    const chapters = parseDescriptionChapters(item.snippet?.description);
    const thumb =
      item.snippet?.thumbnails?.high?.url ||
      item.snippet?.thumbnails?.medium?.url ||
      item.snippet?.thumbnails?.default?.url;

    return {
      availability: embeddable ? 'supported' : 'partial',
      accessible: true,
      authRequired: false,
      drmProtected: false,
      metadata: {
        title: item.snippet?.title,
        description: item.snippet?.description?.slice(0, 2000),
        author: item.snippet?.channelTitle,
        durationSec,
        thumbnailUrl: thumb,
        resolution: item.contentDetails?.definition === 'hd' ? 'HD+' : item.contentDetails?.definition?.toUpperCase(),
        captionsAvailable: item.contentDetails?.caption === 'true',
        chapters,
        isLive: item.snippet?.liveBroadcastContent === 'live',
        embedUrl: embeddable
          ? `https://www.youtube.com/embed/${ctx.externalId}`
          : undefined,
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
        `YouTube Data API request failed: ${err instanceof Error ? err.message : String(err)}`
      ]
    };
  }
}
