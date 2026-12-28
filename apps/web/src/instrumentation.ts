// Runs once when the web app's server starts
export async function register() {
    if (process.env.NEXT_RUNTIME !== 'nodejs') return;
    const { checkSecrets } = await import('@llm-obs/db');
    try {
        checkSecrets('web');
    } catch (err) {
        // In production a default database password stops the server
        console.error((err as Error).message);
        process.exit(1);
    }
}
