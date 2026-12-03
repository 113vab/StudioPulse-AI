import dns from 'node:dns/promises';
import net from 'node:net';

export interface DnsAddressRecord {
  address: string;
  family: number;
}

export type DnsResolver = (hostname: string) => Promise<DnsAddressRecord[]>;

export interface UrlValidationOptions {
  allowedProtocols?: Array<'http:' | 'https:'>;
  allowedHosts?: string[];
  resolveDns?: boolean;
  dnsResolver?: DnsResolver;
}

export interface ValidatedUrlResult {
  valid: boolean;
  url?: URL;
  normalizedUrl?: string;
  resolvedAddresses?: string[];
  errorCode?:
    | 'INVALID_URL'
    | 'UNSUPPORTED_PROTOCOL'
    | 'CREDENTIALS_NOT_ALLOWED'
    | 'DISALLOWED_HOST'
    | 'PRIVATE_IP_BLOCKED'
    | 'DNS_RESOLUTION_FAILED'
    | 'HOST_NOT_IN_ALLOWLIST';
  errorMessage?: string;
}

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata.google.internal',
  'metadata',
  '169.254.169.254'
]);

const BLOCKED_HOSTNAME_SUFFIXES = [
  '.localhost',
  '.local',
  '.internal',
  '.arpa',
  '.home.arpa',
  '.localdomain'
];

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null;
    const num = Number(part);
    if (num < 0 || num > 255) return null;
    value = (value << 8) | num;
  }
  return value >>> 0;
}

function inCidrV4(ipInt: number, baseIp: string, prefixLen: number): boolean {
  const baseInt = ipv4ToInt(baseIp);
  if (baseInt === null) return false;
  const mask = prefixLen === 0 ? 0 : (~0 << (32 - prefixLen)) >>> 0;
  return (ipInt & mask) === (baseInt & mask);
}

const BLOCKED_IPV4_CIDRS: Array<[string, number]> = [
  ['0.0.0.0', 8],       // "This" network
  ['10.0.0.0', 8],      // RFC 1918 private
  ['100.64.0.0', 10],   // Carrier-grade NAT (RFC 6598)
  ['127.0.0.0', 8],     // Loopback
  ['169.254.0.0', 16],  // Link-local & cloud metadata (169.254.169.254)
  ['172.16.0.0', 12],   // RFC 1918 private
  ['192.0.0.0', 24],    // IETF protocol assignments
  ['192.0.2.0', 24],    // TEST-NET-1
  ['192.88.99.0', 24],  // 6to4 relay anycast
  ['192.168.0.0', 16],  // RFC 1918 private
  ['198.18.0.0', 15],   // Benchmarking
  ['198.51.100.0', 24], // TEST-NET-2
  ['203.0.113.0', 24],  // TEST-NET-3
  ['224.0.0.0', 4],     // Multicast
  ['240.0.0.0', 4]      // Reserved / broadcast
];

export function isPrivateOrBlockedIpv4(ip: string): boolean {
  const ipInt = ipv4ToInt(ip);
  if (ipInt === null) return true;
  return BLOCKED_IPV4_CIDRS.some(([base, prefix]) => inCidrV4(ipInt, base, prefix));
}

function expandIpv6ToHextets(rawIp: string): number[] | null {
  const zoneIdx = rawIp.indexOf('%');
  const ip = (zoneIdx >= 0 ? rawIp.slice(0, zoneIdx) : rawIp).toLowerCase();

  // Handle embedded IPv4 suffix like ::ffff:127.0.0.1
  let working = ip;
  const lastColon = working.lastIndexOf(':');
  if (lastColon >= 0 && working.slice(lastColon + 1).includes('.')) {
    const v4Part = working.slice(lastColon + 1);
    const v4Int = ipv4ToInt(v4Part);
    if (v4Int === null) return null;
    const hi = ((v4Int >>> 16) & 0xffff).toString(16);
    const lo = (v4Int & 0xffff).toString(16);
    working = `${working.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const doubleColonParts = working.split('::');
  if (doubleColonParts.length > 2) return null;

  const parseSide = (side: string): number[] | null => {
    if (!side) return [];
    const tokens = side.split(':');
    const out: number[] = [];
    for (const token of tokens) {
      if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
      out.push(Number.parseInt(token, 16));
    }
    return out;
  };

  if (doubleColonParts.length === 1) {
    const hextets = parseSide(doubleColonParts[0]);
    return hextets && hextets.length === 8 ? hextets : null;
  }

  const left = parseSide(doubleColonParts[0]);
  const right = parseSide(doubleColonParts[1]);
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;

  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

export function isPrivateOrBlockedIpv6(rawIp: string): boolean {
  const hextets = expandIpv6ToHextets(rawIp);
  if (!hextets) return true;

  const isAllZero = hextets.every((h) => h === 0);
  if (isAllZero) return true; // ::/128 unspecified

  const isLoopback = hextets.slice(0, 7).every((h) => h === 0) && hextets[7] === 1;
  if (isLoopback) return true; // ::1/128

  // IPv4-mapped IPv6 (::ffff:0:0/96) or IPv4-compatible (::/96)
  const isV4Mapped =
    hextets.slice(0, 5).every((h) => h === 0) &&
    (hextets[5] === 0xffff || hextets[5] === 0);
  if (isV4Mapped) {
    const v4 = `${(hextets[6] >>> 8) & 0xff}.${hextets[6] & 0xff}.${(hextets[7] >>> 8) & 0xff}.${hextets[7] & 0xff}`;
    return isPrivateOrBlockedIpv4(v4);
  }

  // Unique Local Addresses fc00::/7
  if ((hextets[0] & 0xfe00) === 0xfc00) return true;

  // Link-local unicast fe80::/10
  if ((hextets[0] & 0xffc0) === 0xfe80) return true;

  // Site-local deprecated fec0::/10
  if ((hextets[0] & 0xffc0) === 0xfec0) return true;

  // Multicast ff00::/8
  if ((hextets[0] & 0xff00) === 0xff00) return true;

  // Documentation 2001:db8::/32
  if (hextets[0] === 0x2001 && hextets[1] === 0x0db8) return true;

  // 6to4 2002::/16 — check embedded IPv4
  if (hextets[0] === 0x2002) {
    const v4 = `${(hextets[1] >>> 8) & 0xff}.${hextets[1] & 0xff}.${(hextets[2] >>> 8) & 0xff}.${hextets[2] & 0xff}`;
    if (isPrivateOrBlockedIpv4(v4)) return true;
  }

  return false;
}

export function isBlockedIpAddress(ip: string): boolean {
  const clean = ip.replace(/^\[|\]$/g, '');
  const version = net.isIP(clean);
  if (version === 4) return isPrivateOrBlockedIpv4(clean);
  if (version === 6) return isPrivateOrBlockedIpv6(clean);
  return true;
}

function isBlockedHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/\.+$/, '');
  if (!lower) return true;
  if (BLOCKED_HOSTNAMES.has(lower)) return true;
  return BLOCKED_HOSTNAME_SUFFIXES.some((suffix) => lower.endsWith(suffix));
}

async function defaultDnsResolver(hostname: string): Promise<DnsAddressRecord[]> {
  const results = await dns.lookup(hostname, { all: true, verbatim: true });
  return results.map((r) => ({ address: r.address, family: r.family }));
}

export async function validateOutboundUrl(
  rawUrl: string,
  options: UrlValidationOptions = {}
): Promise<ValidatedUrlResult> {
  if (typeof rawUrl !== 'string' || rawUrl.trim() === '' || rawUrl.length > 2048) {
    return {
      valid: false,
      errorCode: 'INVALID_URL',
      errorMessage: 'A valid HTTP(S) URL under 2048 characters is required.'
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return {
      valid: false,
      errorCode: 'INVALID_URL',
      errorMessage: 'Malformed URL format.'
    };
  }

  const allowedProtocols = options.allowedProtocols ?? ['http:', 'https:'];
  if (!allowedProtocols.includes(parsed.protocol as 'http:' | 'https:')) {
    return {
      valid: false,
      errorCode: 'UNSUPPORTED_PROTOCOL',
      errorMessage: `Protocol "${parsed.protocol}" is not permitted. Only HTTP/HTTPS URLs are supported.`
    };
  }

  if (parsed.username || parsed.password) {
    return {
      valid: false,
      errorCode: 'CREDENTIALS_NOT_ALLOWED',
      errorMessage: 'URLs containing embedded username or password credentials are blocked.'
    };
  }

  const rawHost = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!rawHost) {
    return {
      valid: false,
      errorCode: 'INVALID_URL',
      errorMessage: 'URL must include a valid hostname.'
    };
  }

  if (options.allowedHosts && options.allowedHosts.length > 0) {
    const allowed = options.allowedHosts.some((allowedHost) => {
      const h = allowedHost.toLowerCase().trim();
      return rawHost === h || rawHost.endsWith(`.${h}`);
    });
    if (!allowed) {
      return {
        valid: false,
        errorCode: 'HOST_NOT_IN_ALLOWLIST',
        errorMessage: `Host "${rawHost}" is not in the authorized host allowlist.`
      };
    }
  }

  if (isBlockedHostname(rawHost)) {
    return {
      valid: false,
      errorCode: 'DISALLOWED_HOST',
      errorMessage: `Host "${rawHost}" is blocked by SSRF policy.`
    };
  }

  const literalIpType = net.isIP(rawHost);
  if (literalIpType !== 0) {
    if (isBlockedIpAddress(rawHost)) {
      return {
        valid: false,
        errorCode: 'PRIVATE_IP_BLOCKED',
        errorMessage: 'Direct requests to private, loopback, link-local, or reserved IP addresses are blocked.'
      };
    }
    return {
      valid: true,
      url: parsed,
      normalizedUrl: parsed.toString(),
      resolvedAddresses: [rawHost]
    };
  }

  if (options.resolveDns !== false) {
    const resolver = options.dnsResolver ?? defaultDnsResolver;
    let records: DnsAddressRecord[];
    try {
      records = await resolver(rawHost);
    } catch {
      return {
        valid: false,
        errorCode: 'DNS_RESOLUTION_FAILED',
        errorMessage: `Unable to resolve hostname "${rawHost}".`
      };
    }

    if (!records || records.length === 0) {
      return {
        valid: false,
        errorCode: 'DNS_RESOLUTION_FAILED',
        errorMessage: `Hostname "${rawHost}" resolved to zero addresses.`
      };
    }

    for (const rec of records) {
      if (isBlockedIpAddress(rec.address)) {
        return {
          valid: false,
          errorCode: 'PRIVATE_IP_BLOCKED',
          errorMessage: `Hostname "${rawHost}" resolved to a blocked private or reserved IP address.`
        };
      }
    }

    return {
      valid: true,
      url: parsed,
      normalizedUrl: parsed.toString(),
      resolvedAddresses: records.map((r) => r.address)
    };
  }

  return {
    valid: true,
    url: parsed,
    normalizedUrl: parsed.toString()
  };
}

export interface SafeFetchOptions extends UrlValidationOptions {
  method?: 'GET' | 'HEAD' | 'POST';
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  maxRedirects?: number;
  maxBytes?: number;
  fetchImpl?: typeof fetch;
}

export interface SafeFetchResponse {
  status: number;
  ok: boolean;
  finalUrl: string;
  headers: Headers;
  bodyText: string;
}

export async function safeFetch(
  targetUrl: string,
  options: SafeFetchOptions = {}
): Promise<SafeFetchResponse> {
  const maxRedirects = options.maxRedirects ?? 3;
  const timeoutMs = options.timeoutMs ?? 8000;
  const maxBytes = options.maxBytes ?? 2 * 1024 * 1024;
  const fetchImpl = options.fetchImpl ?? fetch;

  let currentUrl = targetUrl;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const check = await validateOutboundUrl(currentUrl, options);
    if (!check.valid || !check.normalizedUrl) {
      throw new Error(`SSRF validation blocked request: ${check.errorMessage}`);
    }

    const effectiveMethod = hop === 0 ? options.method ?? 'GET' : 'GET';
    const response = await fetchImpl(check.normalizedUrl, {
      method: effectiveMethod,
      headers: options.headers,
      body: hop === 0 ? options.body : undefined,
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs)
    });

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) {
        throw new Error(`Redirect (${response.status}) missing Location header.`);
      }
      if (hop === maxRedirects) {
        throw new Error(`Exceeded maximum redirect hops (${maxRedirects}).`);
      }
      currentUrl = new URL(location, check.normalizedUrl).toString();
      continue;
    }

    if (effectiveMethod === 'HEAD') {
      return {
        status: response.status,
        ok: response.ok,
        finalUrl: check.normalizedUrl,
        headers: response.headers,
        bodyText: ''
      };
    }

    const contentLength = response.headers.get('content-length');
    if (contentLength && Number(contentLength) > maxBytes) {
      throw new Error(`Response size (${contentLength} bytes) exceeds allowed limit (${maxBytes} bytes).`);
    }

    const buffer = await response.arrayBuffer();
    if (buffer.byteLength > maxBytes) {
      throw new Error(`Response body (${buffer.byteLength} bytes) exceeds allowed limit (${maxBytes} bytes).`);
    }

    return {
      status: response.status,
      ok: response.ok,
      finalUrl: check.normalizedUrl,
      headers: response.headers,
      bodyText: new TextDecoder().decode(buffer)
    };
  }

  throw new Error('Unexpected redirect loop termination.');
}
