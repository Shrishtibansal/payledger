import { checkWebhookUrl, isPrivateAddress, UnsafeUrlError } from './ssrf';

describe('SSRF protection', () => {
  it.each([
    '10.0.0.1',
    '10.255.255.255',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '127.0.0.1',
    '127.8.8.8',
    '169.254.169.254', // cloud metadata
    '0.0.0.0',
    '100.64.0.1',
    '::1',
    '::',
    'fc00::1',
    'fd12:3456::1',
    'fe80::1',
    '::ffff:10.0.0.1', // IPv4-mapped
    '::ffff:127.0.0.1',
    'not-an-ip',
  ])('blocks %s', (ip) => expect(isPrivateAddress(ip)).toBe(true));

  it.each([
    '8.8.8.8',
    '1.1.1.1',
    '172.32.0.1',
    '192.169.0.1',
    '2606:4700:4700::1111',
    '::ffff:8.8.8.8',
  ])('allows public %s', (ip) => expect(isPrivateAddress(ip)).toBe(false));

  it.each([
    'ftp://example.test/hook',
    'file:///etc/passwd',
    'https://user:pass@example.test/hook',
    'http://localhost:3000/hook',
    'http://127.0.0.1/hook',
    'http://[::1]/hook',
    'http://169.254.169.254/latest/meta-data',
    'http://printer.local/hook',
    'not a url',
  ])('refuses the URL %s in production', (url) => {
    expect(() => checkWebhookUrl(url, false)).toThrow(UnsafeUrlError);
  });

  it('accepts public URLs, and localhost only when private URLs are allowed (development)', () => {
    expect(checkWebhookUrl('https://hooks.example.test/payledger', false).hostname).toBe(
      'hooks.example.test',
    );
    expect(checkWebhookUrl('http://localhost:4000/hook', true).port).toBe('4000');
  });
});
