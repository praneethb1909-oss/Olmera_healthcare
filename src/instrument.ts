/**
 * Olmera Healthcare - Sentry Frontend Instrumentation
 *
 * Loaded first in `src/main.tsx` before React renders so uncaught errors,
 * tracing spans, Session Replay (masked), and structured warn/error logs are
 * captured from startup. Configured with healthcare-safe privacy defaults
 * (no user info, cookies, HTTP bodies, or URL query parameters sent to Sentry,
 * and Replay text/inputs/media masked & blocked).
 */

import * as Sentry from '@sentry/react';

const dsn = import.meta.env.VITE_SENTRY_DSN;

if (dsn) {
  Sentry.init({
    dsn,
    environment: import.meta.env.MODE,
    release: import.meta.env.VITE_SENTRY_RELEASE || undefined,
    integrations: [
      Sentry.browserTracingIntegration(),
      Sentry.replayIntegration({
        // HIPAA-safe defaults: mask all text/inputs and block all media;
        // do not set networkDetailAllowUrls so HTTP bodies are never recorded.
        maskAllText: true,
        blockAllMedia: true,
        maskAllInputs: true,
      }),
      Sentry.consoleLoggingIntegration({ levels: ['warn', 'error'] }),
    ],
    // Sample 100% locally for verification; 10% in production to control quota
    tracesSampleRate: import.meta.env.PROD ? 0.1 : 1.0,
    tracePropagationTargets: [
      'localhost',
      /^\//,
      /^https:\/\/(www\.)?olmera\.health\/api/,
      /^https:\/\/(www\.)?olmerahealthcare\.com\/api/,
    ],
    // Sample 100% of sessions locally during verification; 10% in production,
    // plus 100% of sessions where an error occurs.
    replaysSessionSampleRate: import.meta.env.PROD ? 0.1 : 1.0,
    replaysOnErrorSampleRate: 1.0,
    // HIPAA-safe defaults: do not transmit user PII, cookies, HTTP bodies, or query strings
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpBodies: [],
      urlQueryParams: false,
    },
  });
}
