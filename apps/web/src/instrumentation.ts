import type { Instrumentation } from 'next';

// Runs once when the web app's server starts
export async function register() {
    if (process.env.NEXT_RUNTIME === 'nodejs') {
        const { start } = await import('./instrumentation-node');
        await start();
    }
}

// Errors no route or page handled, with the id the middleware gave the request
export const onRequestError: Instrumentation.onRequestError = async (err, request, context) => {
    if (process.env.NEXT_RUNTIME === 'nodejs') {
        const { reportRequestError } = await import('./instrumentation-node');
        reportRequestError(err, request, context);
    }
};
