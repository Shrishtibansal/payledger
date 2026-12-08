/**
 * Paths pino replaces with "[REDACTED]". Request bodies are not logged by default, but these
 * paths also protect anything a developer logs by accident later (defence in depth).
 */
export const LOG_REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.body.card.number',
  'req.body.card.cvc',
  'req.body.password',
  'card.number',
  'card.cvc',
  '*.password',
  '*.secret',
  '*.key_hash',
];
