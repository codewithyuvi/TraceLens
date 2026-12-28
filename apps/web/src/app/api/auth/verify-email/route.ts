import { NextResponse } from 'next/server';
import { getCurrentUser, unauthorized } from '@/lib/auth';
import { sendVerifyEmail } from '@/lib/email-tokens';

// Sends the email check again, for the logged-in user
export async function POST() {
    const user = await getCurrentUser();
    if (!user) return unauthorized();
    if (user.emailVerifiedAt) return NextResponse.json({ verified: true });

    const sent = await sendVerifyEmail(user);
    if (!sent) {
        return NextResponse.json({ error: 'We sent one less than a minute ago. Check your inbox, or try again soon.' }, { status: 429 });
    }
    return NextResponse.json({ sent: true });
}
