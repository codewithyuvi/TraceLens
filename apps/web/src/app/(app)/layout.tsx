import { redirect } from 'next/navigation';
import { Sidebar } from '@/components/sidebar';
import { VerifyBanner } from '@/components/verify-banner';
import { getCurrentUser } from '@/lib/auth';

// Every page in the (app) group needs a logged-in user
export default async function AppLayout({ children }: { children: React.ReactNode }) {
    const user = await getCurrentUser();
    if (!user) redirect('/login');

    return (
        <div className="min-h-screen md:grid md:grid-cols-[220px_minmax(0,1fr)]">
            <Sidebar email={user.email} />
            <main className="min-w-0 px-5 py-6 md:px-10 md:py-8">
                <div className="mx-auto max-w-5xl">
                    {!user.emailVerifiedAt && <VerifyBanner email={user.email} />}
                    {children}
                </div>
            </main>
        </div>
    );
}
