import { redirect } from 'next/navigation';
import { getCurrentUser } from '@/lib/auth';

// Every page in the (app) group needs a logged-in user
export default async function AppLayout({ children }: { children: React.ReactNode }) {
    if (!(await getCurrentUser())) redirect('/login');
    return children;
}
