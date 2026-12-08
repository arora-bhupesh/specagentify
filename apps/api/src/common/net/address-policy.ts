import { BlockList, isIP } from 'node:net';

/**
 * Destinations outbound requests may never reach: loopback, private,
 * link-local (cloud metadata), CGNAT, multicast, reserved and documentation
 * ranges, plus IPv6 transition ranges that can embed an internal IPv4.
 * IPv4-mapped IPv6 (`::ffff:a.b.c.d`) is checked against the IPv4 list.
 */
const NON_PUBLIC = new BlockList();
const V4_RANGES: Array<[string, number]> = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
];
const V6_RANGES: Array<[string, number]> = [
  ['::', 128],
  ['::1', 128],
  ['64:ff9b::', 96],
  ['64:ff9b:1::', 48],
  ['100::', 64],
  ['2001::', 32],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8],
];
for (const [network, prefix] of V4_RANGES)
  NON_PUBLIC.addSubnet(network, prefix, 'ipv4');
for (const [network, prefix] of V6_RANGES)
  NON_PUBLIC.addSubnet(network, prefix, 'ipv6');

const LINK_LOCAL = new BlockList();
LINK_LOCAL.addSubnet('169.254.0.0', 16, 'ipv4');
LINK_LOCAL.addSubnet('fe80::', 10, 'ipv6');

export function stripBrackets(host: string): string {
  return host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
}

function familyOf(ip: string): 'ipv4' | 'ipv6' | null {
  const version = isIP(ip);
  return version === 4 ? 'ipv4' : version === 6 ? 'ipv6' : null;
}

/** True only for globally routable unicast addresses. */
export function isPublicAddress(ip: string): boolean {
  const family = familyOf(ip);
  return family !== null && !NON_PUBLIC.check(ip, family);
}

/** Link-local covers cloud metadata (169.254.169.254, fe80::/10). */
export function isLinkLocalAddress(ip: string): boolean {
  const family = familyOf(ip);
  return family !== null && LINK_LOCAL.check(ip, family);
}

/** Returns true when outbound traffic to `ip` is allowed. */
export type AddressPolicy = (ip: string) => boolean;

/**
 * Production: public addresses only. `allowPrivate` (local dev only, refused
 * in production by env validation) still never allows link-local/metadata.
 */
export function defaultAddressPolicy(allowPrivate: boolean): AddressPolicy {
  return allowPrivate
    ? (ip) => familyOf(ip) !== null && !isLinkLocalAddress(ip)
    : isPublicAddress;
}
