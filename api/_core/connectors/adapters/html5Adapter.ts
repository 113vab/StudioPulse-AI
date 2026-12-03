import type { StreamVariantInfo } from '../../../../src/types/video.ts';
import { safeFetch } from '../../security/urlValidator.ts';
import type { AdapterInspectOutcome, ConnectorInspectContext } from '../base.ts';

function parseIsoDurationSeconds(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const m = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/i.exec(raw.trim());
  if (!m) return undefined;
  const h = Number(m[1] || 0);
  const min = Number(m[2] || 0);
  const s = Number(m[3] || 0);
  const total = h * 3600 + min * 60 + s;
  return total > 0 ? Number(total.toFixed(2)) : undefined;
}

function parseHlsManifest(text: string): {
  drmDetected: boolean;
  variants: StreamVariantInfo[];
  durationSec?: number;
} {
  const drmDetected =
    /#EXT-X-KEY:.*METHOD=(?:SAMPLE-AES|SAMPLE-AES-CTR|SAMPLE-AES-CENC)/i.test(text) ||
    /#EXT-X-SESSION-KEY:.*METHOD=(?:SAMPLE-AES|SAMPLE-AES-CTR|SAMPLE-AES-CENC)/i.test(text) ||
    /com\.widevine\.alpha|com\.apple\.streamingkeydelivery|com\.microsoft\.playready/i.test(text);

  const variants: StreamVariantInfo[] = [];
  const streamInfRegex = /#EXT-X-STREAM-INF:([^\r\n]+)/g;
  let m: RegExpExecArray | null;
  while ((m = streamInfRegex.exec(text)) !== null) {
    const attrs = m[1];
    const bw = /BANDWIDTH=(\d+)/i.exec(attrs);
    const res = /RESOLUTION=(\d+x\d+)/i.exec(attrs);
    const codecs = /CODECS="([^"]+)"/i.exec(attrs);
    variants.push({
      bandwidthKbps: bw ? Math.round(Number(bw[1]) / 1000) : undefined,
      resolution: res ? res[1] : undefined,
      codecs: codecs ? codecs[1] : undefined
    });
    if (variants.length >= 20) break;
  }

  let totalSec = 0;
  let hasInf = false;
  const extInfRegex = /#EXTINF:(\d+(?:\.\d+)?)/g;
  while ((m = extInfRegex.exec(text)) !== null) {
    hasInf = true;
    totalSec += Number(m[1]);
  }

  return {
    drmDetected,
    variants,
    durationSec: hasInf ? Number(totalSec.toFixed(2)) : undefined
  };
}

function parseDashManifest(text: string): {
  drmDetected: boolean;
  variants: StreamVariantInfo[];
  durationSec?: number;
} {
  const drmDetected =
    /<ContentProtection\b/i.test(text) ||
    /edef8ba9-79d6-4ace-a3c8-27dcd51d21ed|9a04f079-9840-4286-ab92-e65be0885f95/i.test(text);

  const mpdDuration = /mediaPresentationDuration="(PT[^"]+)"/i.exec(text);
  const durationSec = parseIsoDurationSeconds(mpdDuration?.[1]);

  const variants: StreamVariantInfo[] = [];
  const repRegex = /<Representation\b([^>]+)>/gi;
  let m: RegExpExecArray | null;
  while ((m = repRegex.exec(text)) !== null) {
    const attrs = m[1];
    const bw = /bandwidth="(\d+)"/i.exec(attrs);
    const w = /width="(\d+)"/i.exec(attrs);
    const h = /height="(\d+)"/i.exec(attrs);
    const codecs = /codecs="([^"]+)"/i.exec(attrs);
    if (bw || (w && h)) {
      variants.push({
        bandwidthKbps: bw ? Math.round(Number(bw[1]) / 1000) : undefined,
        resolution: w && h ? `${w[1]}x${h[1]}` : undefined,
        codecs: codecs ? codecs[1] : undefined
      });
    }
    if (variants.length >= 20) break;
  }

  return { drmDetected, variants, durationSec };
}

function parseHtmlVideoMetadata(html: string, baseUrl: string): {
  title?: string;
  ogVideo?: string;
  videoSrc?: string;
  drmHint: boolean;
} {
  const titleMatch = /<title[^>]*>([^<]{1,200})<\/title>/i.exec(html);
  const ogTitleMatch =
    /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']{1,200})["']/i.exec(html);
  const ogVideoMatch =
    /<meta[^>]+property=["']og:video(?::url|:secure_url)?["'][^>]+content=["']([^"']{1,500})["']/i.exec(
      html
    );
  const videoSrcMatch = /<(?:video|source)[^>]+src=["']([^"']{1,500})["']/i.exec(html);

  const resolveRel = (raw: string | undefined): string | undefined => {
    if (!raw) return undefined;
    try {
      return new URL(raw, baseUrl).toString();
    } catch {
      return undefined;
    }
  };

  const drmHint =
    /requestMediaKeySystemAccess|com\.widevine\.alpha|com\.apple\.fps|com\.microsoft\.playready/i.test(
      html
    );

  return {
    title: (ogTitleMatch?.[1] || titleMatch?.[1])?.trim(),
    ogVideo: resolveRel(ogVideoMatch?.[1]),
    videoSrc: resolveRel(videoSrcMatch?.[1]),
    drmHint
  };
}

export async function inspectHtml5Video(
  ctx: ConnectorInspectContext
): Promise<AdapterInspectOutcome> {
  try {
    let headResp = await safeFetch(ctx.normalizedUrl, {
      ...ctx.fetchOptions,
      method: 'HEAD',
      maxBytes: 64 * 1024
    });

    if (headResp.status === 405 || headResp.status === 501) {
      headResp = await safeFetch(ctx.normalizedUrl, {
        ...ctx.fetchOptions,
        method: 'GET',
        maxBytes: 512 * 1024
      });
    }

    if (headResp.status === 401 || headResp.status === 403) {
      return {
        availability: 'auth_required',
        accessible: false,
        authRequired: true,
        drmProtected: false,
        metadata: null,
        warnings: [],
        unavailableReasons: [
          `Target HTML5 endpoint returned HTTP ${headResp.status}; authentication or access authorization is required.`
        ]
      };
    }

    if (!headResp.ok) {
      return {
        availability: 'unavailable',
        accessible: false,
        authRequired: false,
        drmProtected: false,
        metadata: null,
        warnings: [],
        unavailableReasons: [`Target URL returned HTTP ${headResp.status}.`]
      };
    }

    const contentType = (headResp.headers.get('content-type') || '').toLowerCase();
    const contentLengthHeader = headResp.headers.get('content-length');
    const fileSizeBytes =
      contentLengthHeader && /^\d+$/.test(contentLengthHeader)
        ? Number(contentLengthHeader)
        : undefined;
    const acceptRanges =
      (headResp.headers.get('accept-ranges') || '').toLowerCase() === 'bytes';
    const corsAllowed = Boolean(headResp.headers.get('access-control-allow-origin'));
    const lowerPath = new URL(headResp.finalUrl).pathname.toLowerCase();

    const isHls =
      contentType.includes('mpegurl') || lowerPath.endsWith('.m3u8');
    const isDash =
      contentType.includes('dash+xml') || lowerPath.endsWith('.mpd');
    const isHtml = contentType.includes('text/html');
    const isDirectVideo =
      contentType.startsWith('video/') ||
      /\.(mp4|webm|mov|m4v|ogv)$/.test(lowerPath);

    if (isHls) {
      const getResp = headResp.bodyText
        ? headResp
        : await safeFetch(headResp.finalUrl, {
            ...ctx.fetchOptions,
            method: 'GET',
            maxBytes: 512 * 1024
          });
      const parsed = parseHlsManifest(getResp.bodyText);
      if (parsed.drmDetected) {
        return {
          availability: 'blocked',
          accessible: false,
          authRequired: false,
          drmProtected: true,
          metadata: null,
          warnings: [],
          unavailableReasons: [
            'HLS manifest signals encrypted/DRM media (#EXT-X-KEY / FairPlay / Widevine). StudioPulse does not bypass DRM.'
          ]
        };
      }
      const topVariant = parsed.variants[0];
      return {
        availability: 'supported',
        accessible: true,
        authRequired: false,
        drmProtected: false,
        metadata: {
          title: new URL(headResp.finalUrl).pathname.split('/').pop() || 'HLS Stream',
          mimeType: contentType.split(';')[0] || 'application/vnd.apple.mpegurl',
          durationSec: parsed.durationSec,
          resolution: topVariant?.resolution,
          codec: topVariant?.codecs,
          bitrateKbps: topVariant?.bandwidthKbps,
          variants: parsed.variants.length > 0 ? parsed.variants : undefined,
          acceptRanges,
          corsAllowed,
          sourceMetadataMethod: 'html_metadata'
        },
        warnings: corsAllowed
          ? []
          : ['Target did not return Access-Control-Allow-Origin; browser playback monitoring may have restricted media telemetry.'],
        unavailableReasons: []
      };
    }

    if (isDash) {
      const getResp = headResp.bodyText
        ? headResp
        : await safeFetch(headResp.finalUrl, {
            ...ctx.fetchOptions,
            method: 'GET',
            maxBytes: 512 * 1024
          });
      const parsed = parseDashManifest(getResp.bodyText);
      if (parsed.drmDetected) {
        return {
          availability: 'blocked',
          accessible: false,
          authRequired: false,
          drmProtected: true,
          metadata: null,
          warnings: [],
          unavailableReasons: [
            'DASH manifest contains <ContentProtection> DRM signaling. StudioPulse does not bypass DRM.'
          ]
        };
      }
      const topVariant = parsed.variants[0];
      return {
        availability: 'supported',
        accessible: true,
        authRequired: false,
        drmProtected: false,
        metadata: {
          title: new URL(headResp.finalUrl).pathname.split('/').pop() || 'DASH Stream',
          mimeType: contentType.split(';')[0] || 'application/dash+xml',
          durationSec: parsed.durationSec,
          resolution: topVariant?.resolution,
          codec: topVariant?.codecs,
          bitrateKbps: topVariant?.bandwidthKbps,
          variants: parsed.variants.length > 0 ? parsed.variants : undefined,
          acceptRanges,
          corsAllowed,
          sourceMetadataMethod: 'html_metadata'
        },
        warnings: corsAllowed
          ? []
          : ['Target did not return Access-Control-Allow-Origin; browser playback monitoring may have restricted media telemetry.'],
        unavailableReasons: []
      };
    }

    if (isHtml) {
      const getResp = headResp.bodyText
        ? headResp
        : await safeFetch(headResp.finalUrl, {
            ...ctx.fetchOptions,
            method: 'GET',
            maxBytes: 512 * 1024
          });
      const htmlMeta = parseHtmlVideoMetadata(getResp.bodyText, headResp.finalUrl);
      if (htmlMeta.drmHint) {
        return {
          availability: 'blocked',
          accessible: false,
          authRequired: false,
          drmProtected: true,
          metadata: null,
          warnings: [],
          unavailableReasons: [
            'Page references Encrypted Media Extensions (EME/Widevine/FairPlay/PlayReady). StudioPulse does not bypass DRM.'
          ]
        };
      }

      const discoveredMedia = htmlMeta.videoSrc || htmlMeta.ogVideo;
      if (!discoveredMedia) {
        return {
          availability: 'partial',
          accessible: true,
          authRequired: false,
          drmProtected: false,
          metadata: {
            title: htmlMeta.title || headResp.finalUrl,
            mimeType: 'text/html',
            sourceMetadataMethod: 'html_metadata'
          },
          warnings: [
            'No static <video>/<source> or og:video media URL was found in the HTML response; client-side dynamic JS players require direct media URL or embed instrumentation.'
          ],
          unavailableReasons: []
        };
      }

      return {
        availability: 'partial',
        accessible: true,
        authRequired: false,
        drmProtected: false,
        metadata: {
          title: htmlMeta.title,
          mimeType: 'text/html',
          embedUrl: discoveredMedia,
          sourceMetadataMethod: 'html_metadata'
        },
        warnings: [
          `Discovered static HTML5 video source (${discoveredMedia}); inspect that media URL directly for container headers.`
        ],
        unavailableReasons: []
      };
    }

    if (isDirectVideo) {
      const filename = new URL(headResp.finalUrl).pathname.split('/').pop() || 'HTML5 Video';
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
          'HTTP headers verified; duration, codec, and resolution require FFprobe container probing in Phase 3.'
        ],
        unavailableReasons: []
      };
    }

    return {
      availability: 'unsupported',
      accessible: false,
      authRequired: false,
      drmProtected: false,
      metadata: null,
      warnings: [],
      unavailableReasons: [
        `URL returned unsupported Content-Type "${contentType || 'unknown'}" for HTML5 video inspection.`
      ]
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
        `HTML5 URL inspection failed: ${err instanceof Error ? err.message : String(err)}`
      ]
    };
  }
}
