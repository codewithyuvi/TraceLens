import crypto from 'node:crypto';
import { prisma } from '@llm-obs/db';
import { appUrl, linkEmail, sendEmail } from './email';
import { hashToken } from './email-tokens';

type Env = Record<string, string | undefined>;

// Who may create an account:
//   ALLOW_SIGNUP="true": anyone. "false": only people with an invite.
//   Not set: anyone in development; only people with an invite in production.
//   SIGNUP_DOMAINS="acme.com,acme.org": people with an email at one of these domains may also
//   sign up, after opening a link sent to that address. Only exact domains match, not subdomains.
export function signupPolicy(env: Env = process.env) {
    const setting = env.ALLOW_SIGNUP?.trim().toLowerCase();
    const open = setting === 'true' || (setting !== 'false' && env.NODE_ENV !== 'production');
    const domains = (env.SIGNUP_DOMAINS ?? '')
        .split(',')
        .map((d) => d.trim().toLowerCase().replace(/^@/, ''))
        .filter(Boolean);
    return { open, domains };
}
export type SignupPolicy = ReturnType<typeof signupPolicy>;

export const domainAllowed = (email: string, policy: SignupPolicy) =>
    policy.domains.includes(email.slice(email.lastIndexOf('@') + 1).toLowerCase());

// How the sign-up form works: 'open' asks for a password; 'domains' emails a link first
export function signupMode(policy: SignupPolicy): 'open' | 'domains' | 'closed' {
    if (policy.open) return 'open';
    return policy.domains.length > 0 ? 'domains' : 'closed';
}

const DAY = 24 * 3600_000;
export const INVITE_DAYS = 7;
const CONFIRM_DAYS = 2;
export const INVITES_PER_DAY = 20;

type Kind = 'invite' | 'confirm';
export type CreateResult =
    | { ok: true; id: string; token: string; expiresAt: Date }
    | { ok: false; error: 'exists' | 'too-soon' | 'too-many' };

// Makes the link for one email address. 'confirm' is someone at an allowed domain checking their
// address. Only the newest link from the same sender works.
export async function createInvite(email: string, invitedById: string | null, kind: Kind = 'invite'): Promise<CreateResult> {
    if (await prisma.user.findUnique({ where: { email }, select: { id: true } })) return { ok: false, error: 'exists' };

    const now = Date.now();
    const sameSender = { email, invitedById, usedAt: null };
    if (await prisma.invite.findFirst({ where: { ...sameSender, createdAt: { gt: new Date(now - 60_000) } }, select: { id: true } })) {
        return { ok: false, error: 'too-soon' };
    }
    if (invitedById) {
        const today = await prisma.invite.count({ where: { invitedById, createdAt: { gt: new Date(now - DAY) } } });
        if (today >= INVITES_PER_DAY) return { ok: false, error: 'too-many' };
    }

    await prisma.invite.deleteMany({ where: sameSender });
    const token = crypto.randomBytes(32).toString('base64url');
    const expiresAt = new Date(now + (kind === 'invite' ? INVITE_DAYS : CONFIRM_DAYS) * DAY);
    const invite = await prisma.invite.create({ data: { id: hashToken(token), email, invitedById, expiresAt } });
    return { ok: true, id: invite.id, token, expiresAt };
}

export const inviteLink = (token: string) => `${appUrl()}/login?invite=${token}`;

export async function sendInviteEmail(email: string, token: string, invitedBy: string | null, kind: Kind = 'invite') {
    const link = inviteLink(token);
    if (kind === 'confirm') {
        await sendEmail(
            linkEmail({
                to: email,
                subject: 'Finish creating your TraceLens account',
                intro: 'Confirm that this is your email address to finish creating your TraceLens account.',
                button: 'Create my account',
                link,
                outro: `The link works for ${CONFIRM_DAYS} days. If you did not try to sign up, ignore this email.`,
            })
        );
        return;
    }
    await sendEmail(
        linkEmail({
            to: email,
            subject: "You're invited to TraceLens",
            intro: invitedBy ? `${invitedBy} invited you to create a TraceLens account.` : "You're invited to create a TraceLens account.",
            button: 'Create your account',
            link,
            outro: `The link works for ${INVITE_DAYS} days, and only for ${email}. If you were not expecting it, ignore this email.`,
        })
    );
}

// Someone at an allowed domain who already has an account tried to sign up again
export async function sendAlreadyHaveAccountEmail(email: string) {
    await sendEmail(
        linkEmail({
            to: email,
            subject: 'You already have a TraceLens account',
            intro: `Someone tried to create a TraceLens account for ${email}, which already has one.`,
            button: 'Log in',
            link: `${appUrl()}/login`,
            outro: 'Forgot your password? Choose a new one from the login page. If this was not you, ignore this email.',
        })
    );
}

export const INVITE_ERRORS = {
    invalid: 'This invite link is not valid. Ask for a new one.',
    used: 'This invite link was already used. Log in instead.',
    expired: 'This invite link has expired. Ask for a new one.',
};

// The invite this code belongs to, if it can still be used
export async function findInvite(token: string) {
    const invite = await prisma.invite.findUnique({ where: { id: hashToken(token) } });
    if (!invite) return { ok: false as const, error: INVITE_ERRORS.invalid };
    if (invite.usedAt) return { ok: false as const, error: INVITE_ERRORS.used };
    if (invite.expiresAt.getTime() < Date.now()) return { ok: false as const, error: INVITE_ERRORS.expired };
    return { ok: true as const, invite };
}
