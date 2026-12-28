import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { cache } from 'react';
import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { prisma } from '@llm-obs/db';

const SESSION_COOKIE = 'tl_session';
const SESSION_DAYS = 7;
const KEY_LENGTH = 64;
const MAX_FAILURES = 10;
const FAILURE_WINDOW_MS = 15 * 60 * 1000;

const scrypt = promisify(crypto.scrypt) as (
    password: string,
    salt: Buffer,
    keyLength: number
) => Promise<Buffer>;

export async function hashPassword(password: string): Promise<string> {
    const salt = crypto.randomBytes(16);
    const key = await scrypt(password, salt, KEY_LENGTH);
    return `${salt.toString('hex')}:${key.toString('hex')}`;
}

// Hashing even when there is no such user keeps both failures equally slow
const dummyHash = hashPassword(crypto.randomUUID());

export async function verifyPassword(password: string, stored: string | undefined) {
    const [salt, key] = (stored ?? (await dummyHash)).split(':');
    const actual = await scrypt(password, Buffer.from(salt, 'hex'), KEY_LENGTH);
    const matches = crypto.timingSafeEqual(actual, Buffer.from(key, 'hex'));
    return matches && stored !== undefined;
}

// Only the hash is stored, so a database leak does not hand out usable sessions
const hashToken = (token: string) => crypto.createHash('sha256').update(token).digest('hex');

export async function createSession(userId: string) {
    const token = crypto.randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000);
    await prisma.session.create({ data: { id: hashToken(token), userId, expiresAt } });
    (await cookies()).set(SESSION_COOKIE, token, {
        httpOnly: true,
        sameSite: 'lax',
        secure: process.env.NODE_ENV === 'production',
        path: '/',
        expires: expiresAt,
    });
}

// Logs the user out everywhere, as after a password reset
export async function endAllSessions(userId: string) {
    await prisma.session.deleteMany({ where: { userId } });
}

// Why a new password cannot be used, or null when it can
export function passwordProblem(password: string) {
    return password.length < 8 || password.length > 200 ? 'Password must be 8 to 200 characters' : null;
}

export const isEmail = (email: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);

export async function destroySession() {
    const jar = await cookies();
    const token = jar.get(SESSION_COOKIE)?.value;
    if (token) {
        await prisma.session.deleteMany({ where: { id: hashToken(token) } });
    }
    jar.delete(SESSION_COOKIE);
}

export const getCurrentUser = cache(async () => {
    const token = (await cookies()).get(SESSION_COOKIE)?.value;
    if (!token) return null;

    const session = await prisma.session.findUnique({
        where: { id: hashToken(token) },
        select: { expiresAt: true, user: { select: { id: true, email: true, emailVerifiedAt: true } } },
    });
    if (!session || session.expiresAt < new Date()) return null;
    return session.user;
});

export async function getOwnedProjectIds(userId: string): Promise<string[]> {
    const projects = await prisma.project.findMany({
        where: { userId },
        select: { id: true },
    });
    return projects.map((p) => p.id);
}

export const unauthorized = () =>
    NextResponse.json({ error: 'Login required' }, { status: 401 });

export const notFound = (what: string) =>
    NextResponse.json({ error: `${what} not found` }, { status: 404 });

// Slows down password guessing. Held in memory, so it resets when the server restarts.
const failures = new Map<string, { count: number; resetAt: number }>();

export function isLockedOut(email: string) {
    const entry = failures.get(email);
    if (!entry || entry.resetAt < Date.now()) return false;
    return entry.count >= MAX_FAILURES;
}

export function recordFailure(email: string) {
    const entry = failures.get(email);
    if (!entry || entry.resetAt < Date.now()) {
        failures.set(email, { count: 1, resetAt: Date.now() + FAILURE_WINDOW_MS });
    } else {
        entry.count++;
    }
}

export const clearFailures = (email: string) => failures.delete(email);

export async function readCredentials(req: Request) {
    const body = (await req.json().catch(() => null)) as {
        email?: unknown;
        password?: unknown;
        invite?: unknown;
    } | null;
    return {
        email: typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '',
        password: typeof body?.password === 'string' ? body.password : '',
        // The code from an invite link, when signing up with one
        invite: typeof body?.invite === 'string' ? body.invite : '',
    };
}
