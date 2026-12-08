import {
  defaultAddressPolicy,
  isLinkLocalAddress,
  isPublicAddress,
} from './address-policy';

describe('isPublicAddress', () => {
  it.each([
    '127.0.0.1',
    '127.255.255.254',
    '10.0.0.1',
    '172.16.5.4',
    '172.31.255.255',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '255.255.255.255',
    '198.18.0.1',
    '192.0.2.10',
    '::',
    '::1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '::ffff:10.0.0.1',
    'fc00::1',
    'fd12:3456::1',
    'fe80::1',
    'ff02::1',
    '64:ff9b::a00:1',
    '2002:a00:1::',
    '2001:0:4136:e378::1',
    '2001:db8::1',
    'not-an-ip',
  ])('blocks %s', (ip) => {
    expect(isPublicAddress(ip)).toBe(false);
  });

  it.each([
    '8.8.8.8',
    '1.1.1.1',
    '172.32.0.1',
    '2606:4700:4700::1111',
    '2001:4860:4860::8888',
  ])('allows %s', (ip) => {
    expect(isPublicAddress(ip)).toBe(true);
  });
});

describe('defaultAddressPolicy', () => {
  it('allows loopback and private ranges only when allowPrivate is on', () => {
    expect(defaultAddressPolicy(false)('127.0.0.1')).toBe(false);
    expect(defaultAddressPolicy(true)('127.0.0.1')).toBe(true);
    expect(defaultAddressPolicy(true)('10.1.2.3')).toBe(true);
  });

  it('never allows link-local / cloud metadata, even with allowPrivate', () => {
    expect(isLinkLocalAddress('169.254.169.254')).toBe(true);
    expect(defaultAddressPolicy(true)('169.254.169.254')).toBe(false);
    expect(defaultAddressPolicy(true)('fe80::1')).toBe(false);
  });
});
