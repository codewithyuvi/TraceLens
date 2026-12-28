import crypto from 'node:crypto';
import { prisma } from '@llm-obs/db';
import { appUrl, linkEmail, sendEmail } from './email';

export type TokenPurpose = 'reset_password' | 'verify_email';

const LIFETIME_MS: Record<TokenPurpose, number> = {
    reset_password: 60 * 60 * 1000, // 1 hour
    verify_email: 48 * 60 * 60 * 1000, // 2 days
};

// Asking again within this time sends nothing, so the form cannot be used to flood an inbox
const RESEND_AFTER_MS = 60 * 1000;

// Only the hash is stored, so a database leak gives no working links
export const hashToken = (token: string) => crypto.createHash('sha256').update(token).digest('hex');

// Makes a new link code, replacing any unused one for the same purpose. Returns null when one
// was made less than a minute ago.
export async function issueToken(userId: string, purpose: TokenPurpose) {
    const recent = await prisma.emailToken.findFirst({
        where: { userId, purpose, usedAt: null, createdAt: { gt: new Date(Date.now() - RESEND_AFTER_MS) } },
        select: { id: true },
    });
    if (recent) return null;

    const token = crypto.randomBytes(32).toString('base64url');
    await prisma.$transaction([
        prisma.emailToken.deleteMany({ where: { userId, purpose, usedAt: null } }),
        prisma.emailToken.create({
            data: { id: hashToken(token), userId, purpose, expiresAt: new Date(Date.now() + LIFETIME_MS[purpose]) },
        }),
    ]);
    return token;
}

export type RedeemResult = { ok: true; userId: string } | { ok: false; error: 'invalid' | 'used' | 'expired' };

// Marks a link code as used, once. Two requests with the same code at the same moment cannot
// both succeed: only one update finds it unused.
export async function redeemToken(token: string, purpose: TokenPurpose): Promise<RedeemResult> {
    if (!token || token.length > 200) return { ok: false, error: 'invalid' };
    const id = hashToken(token);
    const record = await prisma.emailToken.findUnique({ where: { id } });
    if (!record || record.purpose !== purpose) return { ok: false, error: 'invalid' };
    if (record.usedAt) return { ok: false, error: 'used' };
    if (record.expiresAt < new Date()) return { ok: false, error: 'expired' };

    const { count } = await prisma.emailToken.updateMany({ where: { id, usedAt: null }, data: { usedAt: new Date() } });
    if (count === 0) return { ok: false, error: 'used' };
    return { ok: true, userId: record.userId };
}

export const TOKEN_ERRORS: Record<'invalid' | 'used' | 'expired', string> = {
    invalid: 'This link is not valid. Ask for a new one.',
    used: 'This link has already been used. Ask for a new one.',
    expired: 'This link has expired. Ask for a new one.',
};

// Each returns false when a link was sent less than a minute ago, and nothing was sent
export async function sendResetEmail(user: { id: string; email: string }) {
    const token = await issueToken(user.id, 'reset_password');
    if (!token) return false;
    await sendEmail(
        linkEmail({
            to: user.email,
            subject: 'Reset your TraceLens password',
            intro: 'Someone asked to reset the password of your TraceLens account. If it was you, choose a new password:',
            button: 'Choose a new password',
            link: `${appUrl()}/reset-password?token=${token}`,
            outro: 'The link works once, for 1 hour. If you did not ask for it, ignore this email: your password stays the same.',
        })
    );
    return true;
}

export async function sendVerifyEmail(user: { id: string; email: string }) {
    const token = await issueToken(user.id, 'verify_email');
    if (!token) return false;
    await sendEmail(
        linkEmail({
            to: user.email,
            subject: 'Confirm your email for TraceLens',
            intro: 'Confirm that this is your email address, so you can reset your password if you forget it:',
            button: 'Confirm my email',
            link: `${appUrl()}/verify-email?token=${token}`,
            outro: 'The link works for 2 days. If you did not make a TraceLens account, ignore this email.',
        })
    );
    return true;
}
