import { safeFetch } from '../../security/urlValidator.ts';
import type { AdapterInspectOutcome, ConnectorInspectContext } from '../base.ts';

interface CachedTwitchToken {
  accessToken: string;
  expiresAtMs: number;
}

let cachedToken: CachedTwitchToken | null = null;

function parseTwitchDuration(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const match = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(raw.trim());
  if (!match) return undefined;
  const h = Number(match[1] || 0);
  const m = Number(match[2] || 0);
  const s = Number(match[3] || 0);
  const total = h * 3600 + m * 60 + s;
  return total > 0 ? total : undefined;
}

async function getTwitchAppToken(
  clientId: string,
  clientSecret: string,
  ctx: ConnectorInspectContext
): Promise<string> {
  if (cachedToken && Date.now() < cachedToken.expiresAtMs - 60_000) {
    return cachedToken.accessToken;
  }

  const tokenUrl =
    `https://id.twitch.tv/oauth2/token` +
    `?client_id=${encodeURIComponent(clientId)}` +
    `&client_secret=${encodeURIComponent(clientSecret)}` +
    `&grant_type=client_credentials`;

  const resp = await safeFetch(tokenUrl, {
    ...ctx.fetchOptions,
    method: 'POST',
    maxBytes: 64 * 1024
  });

  if (!resp.ok) {
    throw new Error(`Twitch OAuth token request failed with HTTP ${resp.status}.`);
  }

  const parsed = JSON.parse(resp.bodyText) as {
    access_token?: string;
    expires_in?: number;
  };
  if (!parsed.access_token) {
    throw new Error('Twitch OAuth response missing access_token.');
  }

  cachedToken = {
    accessToken: parsed.access_token,
    expiresAtMs: Date.now() + (parsed.expires_in ?? 3600) * 1000
  };
  return parsed.access_token;
}

export function resetTwitchTokenCache(): void {
  cachedToken = null;
}

export async function inspectTwitchVideo(
  ctx: ConnectorInspectContext
): Promise<AdapterInspectOutcome> {
  const clientId = process.env.TWITCH_CLIENT_ID?.trim();
  const clientSecret = process.env.TWITCH_CLIENT_SECRET?.trim();

  if (!clientId || !clientSecret || clientId.startsWith('your_') || clientSecret.startsWith('your_')) {
    return {
      availability: 'auth_required',
      accessible: false,
      authRequired: true,
      drmProtected: false,
      metadata: null,
      warnings: [],
      unavailableReasons: [
        'TWITCH_CLIENT_ID and TWITCH_CLIENT_SECRET are not configured. Official Twitch Helix API metadata cannot be fetched without app credentials.'
      ]
    };
  }

  if (!ctx.externalId) {
    return {
      availability: 'unsupported',
      accessible: false,
      authRequired: false,
      drmProtected: false,
      metadata: null,
      warnings: [],
      unavailableReasons: ['Missing valid Twitch VOD, clip, or channel identifier.']
    };
  }

  try {
    const token = await getTwitchAppToken(clientId, clientSecret, ctx);
    const headers = {
      'Client-Id': clientId,
      Authorization: `Bearer ${token}`
    };

    const [kind, idValue] = ctx.externalId.split(':');
    if (kind === 'vod') {
      const resp = await safeFetch(
        `https://api.twitch.tv/helix/videos?id=${encodeURIComponent(idValue)}`,
        { ...ctx.fetchOptions, headers, maxBytes: 256 * 1024 }
      );
      if (resp.status === 401 || resp.status === 403) {
        return {
          availability: 'auth_required',
          accessible: false,
          authRequired: true,
          drmProtected: false,
          metadata: null,
          warnings: [],
          unavailableReasons: [`Twitch Helix API returned HTTP ${resp.status}.`]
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
          unavailableReasons: [`Twitch Helix videos endpoint returned HTTP ${resp.status}.`]
        };
      }
      const json = JSON.parse(resp.bodyText) as {
        data?: Array<{
          title?: string;
          description?: string;
          duration?: string;
          user_name?: string;
          thumbnail_url?: string;
          viewable?: string;
        }>;
      };
      const video = json.data?.[0];
      if (!video) {
        return {
          availability: 'unavailable',
          accessible: false,
          authRequired: false,
          drmProtected: false,
          metadata: null,
          warnings: [],
          unavailableReasons: ['Twitch VOD not found or unavailable.']
        };
      }

      if (video.viewable && video.viewable !== 'public') {
        return {
          availability: 'auth_required',
          accessible: false,
          authRequired: true,
          drmProtected: false,
          metadata: null,
          warnings: [],
          unavailableReasons: [`Twitch VOD is restricted (viewable=${video.viewable}).`]
        };
      }

      return {
        availability: 'supported',
        accessible: true,
        authRequired: false,
        drmProtected: false,
        metadata: {
          title: video.title,
          description: video.description?.slice(0, 2000),
          durationSec: parseTwitchDuration(video.duration),
          author: video.user_name,
          thumbnailUrl: video.thumbnail_url
            ?.replace('%{width}', '640')
            .replace('%{height}', '360'),
          isLive: false,
          embedUrl: `https://player.twitch.tv/?video=v${encodeURIComponent(idValue)}`,
          sourceMetadataMethod: 'official_api'
        },
        warnings: [],
        unavailableReasons: []
      };
    }

    if (kind === 'clip') {
      const resp = await safeFetch(
        `https://api.twitch.tv/helix/clips?id=${encodeURIComponent(idValue)}`,
        { ...ctx.fetchOptions, headers, maxBytes: 256 * 1024 }
      );
      if (!resp.ok) {
        return {
          availability: resp.status === 401 || resp.status === 403 ? 'auth_required' : 'unavailable',
          accessible: false,
          authRequired: resp.status === 401 || resp.status === 403,
          drmProtected: false,
          metadata: null,
          warnings: [],
          unavailableReasons: [`Twitch Helix clips endpoint returned HTTP ${resp.status}.`]
        };
      }
      const json = JSON.parse(resp.bodyText) as {
        data?: Array<{
          title?: string;
          duration?: number;
          broadcaster_name?: string;
          thumbnail_url?: string;
        }>;
      };
      const clip = json.data?.[0];
      if (!clip) {
        return {
          availability: 'unavailable',
          accessible: false,
          authRequired: false,
          drmProtected: false,
          metadata: null,
          warnings: [],
          unavailableReasons: ['Twitch clip not found.']
        };
      }
      return {
        availability: 'supported',
        accessible: true,
        authRequired: false,
        drmProtected: false,
        metadata: {
          title: clip.title,
          durationSec: typeof clip.duration === 'number' ? clip.duration : undefined,
          author: clip.broadcaster_name,
          thumbnailUrl: clip.thumbnail_url,
          isLive: false,
          embedUrl: `https://clips.twitch.tv/embed?clip=${encodeURIComponent(idValue)}`,
          sourceMetadataMethod: 'official_api'
        },
        warnings: [],
        unavailableReasons: []
      };
    }

    // Channel
    const userResp = await safeFetch(
      `https://api.twitch.tv/helix/users?login=${encodeURIComponent(idValue)}`,
      { ...ctx.fetchOptions, headers, maxBytes: 256 * 1024 }
    );
    if (!userResp.ok) {
      return {
        availability: userResp.status === 401 || userResp.status === 403 ? 'auth_required' : 'unavailable',
        accessible: false,
        authRequired: userResp.status === 401 || userResp.status === 403,
        drmProtected: false,
        metadata: null,
        warnings: [],
        unavailableReasons: [`Twitch Helix users endpoint returned HTTP ${userResp.status}.`]
      };
    }
    const userJson = JSON.parse(userResp.bodyText) as {
      data?: Array<{ display_name?: string; description?: string; profile_image_url?: string }>;
    };
    const user = userJson.data?.[0];
    if (!user) {
      return {
        availability: 'unavailable',
        accessible: false,
        authRequired: false,
        drmProtected: false,
        metadata: null,
        warnings: [],
        unavailableReasons: [`Twitch channel "${idValue}" not found.`]
      };
    }

    const streamResp = await safeFetch(
      `https://api.twitch.tv/helix/streams?user_login=${encodeURIComponent(idValue)}`,
      { ...ctx.fetchOptions, headers, maxBytes: 256 * 1024 }
    );
    let liveTitle: string | undefined;
    let isLive = false;
    let thumb = user.profile_image_url;
    if (streamResp.ok) {
      const streamJson = JSON.parse(streamResp.bodyText) as {
        data?: Array<{ title?: string; thumbnail_url?: string }>;
      };
      const stream = streamJson.data?.[0];
      if (stream) {
        isLive = true;
        liveTitle = stream.title;
        thumb = stream.thumbnail_url
          ?.replace('{width}', '640')
          .replace('{height}', '360') || thumb;
      }
    }

    return {
      availability: 'supported',
      accessible: true,
      authRequired: false,
      drmProtected: false,
      metadata: {
        title: liveTitle || `${user.display_name || idValue} (Twitch Channel)`,
        description: user.description?.slice(0, 2000),
        author: user.display_name || idValue,
        thumbnailUrl: thumb,
        isLive,
        embedUrl: `https://player.twitch.tv/?channel=${encodeURIComponent(idValue)}`,
        sourceMetadataMethod: 'official_api'
      },
      warnings: isLive ? ['Live broadcast has unbounded duration; session completion ratio is N/A.'] : [],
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
        `Twitch API inspection failed: ${err instanceof Error ? err.message : String(err)}`
      ]
    };
  }
}
