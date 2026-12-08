import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

/**
 * SSRF protection (Section 8). A merchant chooses the webhook URL and our server sends requests
 * to it, so without checks a URL like http://169.254.169.254/ (cloud metadata) or
 * http://10.0.0.5/admin would make us attack our own network.
 */
const blocked = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8], // "this network"
  ['10.0.0.0', 8],
  ['100.64.0.0', 10], // carrier-grade NAT
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local, incl. cloud metadata
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
] as const) {
  blocked.addSubnet(net, prefix, 'ipv4');
}
for (const [net, prefix] of [
  ['::', 128], // unspecified
  ['::1', 128], // loopback
  ['fc00::', 7], // unique local
  ['fe80::', 10], // link-local
] as const) {
  blocked.addSubnet(net, prefix, 'ipv6');
}

/** True for private, loopback, link-local and other non-public addresses. */
export function isPrivateAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return blocked.check(address, 'ipv4');
  if (family === 6) {
    // IPv4-mapped IPv6 (::ffff:10.0.0.1) must be judged as the IPv4 address it is.
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
    if (mapped) return blocked.check(mapped[1], 'ipv4');
    return blocked.check(address, 'ipv6');
  }
  return true; // not an IP at all: refuse
}

export class UnsafeUrlError extends Error {
  override name = 'UnsafeUrlError';
}

/** Static checks done when the endpoint is saved. Returns the normalised URL. */
export function checkWebhookUrl(raw: string, allowPrivate: boolean): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new UnsafeUrlError('url must be a valid absolute URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new UnsafeUrlError('url must use http or https');
  }
  if (url.username || url.password) throw new UnsafeUrlError('url must not contain credentials');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!allowPrivate) {
    if (isIP(host) && isPrivateAddress(host)) {
      throw new UnsafeUrlError('url must not point to a private or local address');
    }
    if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) {
      throw new UnsafeUrlError('url must not point to a private or local address');
    }
  }
  return url;
}

/**
 * DNS lookup used for the actual connection: resolves the name and refuses private addresses.
 * Because the HTTP client connects to exactly the address returned here, a hostname that
 * resolves to a public IP when saved and a private one later (DNS rebinding) is still refused.
 */
export async function resolvePublicAddress(
  hostname: string,
  allowPrivate: boolean,
): Promise<{ address: string; family: number }> {
  const results = await lookup(hostname, { all: true, verbatim: true });
  if (results.length === 0) throw new UnsafeUrlError(`Could not resolve ${hostname}`);
  if (!allowPrivate && results.some((r) => isPrivateAddress(r.address))) {
    throw new UnsafeUrlError(`${hostname} resolves to a private or local address`);
  }
  return results[0];
}
