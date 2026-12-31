'use client';

import { useEffect } from 'react';

// Sends errors in the browser to the tracker at SENTRY_DSN, when the server has one. The Sentry
// code loads only then. Nothing a user typed or sees is sent: no page text, form values,
// cookies, headers or search words.
export function ErrorTracking() {
    useEffect(() => {
        let stopped = false;
        fetch('/api/error-tracking')
            .then((res) => (res.ok ? res.json() : {}))
            .then(async (settings: { dsn?: string; environment?: string; release?: string }) => {
                if (!settings.dsn || stopped) return;
                const Sentry = await import('@sentry/browser');
                Sentry.init({
                    dsn: settings.dsn,
                    environment: settings.environment,
                    release: settings.release,
                    initialScope: { tags: { service: 'web-browser' } },
                    dataCollection: {
                        userInfo: false,
                        cookies: false,
                        httpHeaders: false,
                        httpBodies: [],
                        urlQueryParams: false,
                        stackFrameVariables: false,
                    },
                });
            })
            .catch(() => {
                // Error tracking is optional; the page works without it
            });
        return () => {
            stopped = true;
        };
    }, []);
    return null;
}
