import pino from 'pino';
import { Writable } from 'node:stream';
import { LOG_REDACT_PATHS } from './logging';

describe('log redaction', () => {
  it('never writes card numbers, CVCs, passwords, secrets or auth headers', () => {
    const lines: string[] = [];
    const sink = new Writable({
      write(chunk: Buffer, _enc, done) {
        lines.push(chunk.toString());
        done();
      },
    });
    const logger = pino({ redact: { paths: LOG_REDACT_PATHS, censor: '[REDACTED]' } }, sink);

    logger.info({
      req: {
        headers: { authorization: 'Bearer sk_test_abc', cookie: 'sid=1' },
        body: { card: { number: '4242424242424242', cvc: '123' }, password: 'hunter2-hunter2' },
      },
    });
    logger.info({ card: { number: '5555555555554444', cvc: '999' } });
    logger.info({ merchant: { password: 'p', secret: 'whsec_x' } });

    const out = lines.join('\n');
    for (const secret of [
      '4242424242424242',
      '5555555555554444',
      '"123"',
      '"999"',
      'hunter2',
      'sk_test_abc',
      'whsec_x',
      'sid=1',
    ]) {
      expect(out).not.toContain(secret);
    }
    expect(out).toContain('[REDACTED]');
  });
});
