import { createTransport } from 'nodemailer';
import { log } from '@/lib/log';

// Sends email through SMTP_URL, for example smtp://user:password@smtp.example.com:587 (any email
// provider gives one). Locally it points at Mailpit, which keeps every email at localhost:8025.
const transport = process.env.SMTP_URL ? createTransport(process.env.SMTP_URL) : null;
const FROM = process.env.EMAIL_FROM || 'TraceLens <no-reply@localhost>';

// False when emails are only printed (development) or dropped (production without SMTP_URL)
export const canSendEmail = () => transport !== null;

export interface Email {
    to: string;
    subject: string;
    text: string;
    html: string;
}

export async function sendEmail(email: Email) {
    if (transport) {
        await transport.sendMail({ from: FROM, ...email });
        return;
    }
    // Without SMTP, a developer can still follow the link from the server's output. In production
    // the link is not printed: anyone who reads the logs could use it.
    if (process.env.NODE_ENV === 'production') {
        // Without the address: errors also go to the tracker
        await log.error(`Could not send the email "${email.subject}": SMTP_URL is not set`);
    } else {
        await log.info(`SMTP_URL is not set, so this email was not sent:\nTo: ${email.to}\nSubject: ${email.subject}\n\n${email.text}`);
    }
}

// The address links in emails point to. Taken from settings, never from the request, so a forged
// Host header cannot send someone a reset link to another site.
export function appUrl() {
    return (process.env.APP_URL || 'http://localhost:3002').replace(/\/$/, '');
}

const escapeHtml = (value: string) =>
    value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

// A short email with one button; the text part holds the same link for mail apps without HTML
export function linkEmail(opts: { to: string; subject: string; intro: string; button: string; link: string; outro: string }): Email {
    const text = `${opts.intro}\n\n${opts.button}: ${opts.link}\n\n${opts.outro}\n`;
    const html = `<!doctype html>
<html><body style="font-family: -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif; color: #1f2328; line-height: 1.5;">
<p>${escapeHtml(opts.intro)}</p>
<p><a href="${escapeHtml(opts.link)}" style="display: inline-block; background: #1c3d8c; color: #ffffff; padding: 10px 16px; border-radius: 6px; text-decoration: none;">${escapeHtml(opts.button)}</a></p>
<p style="font-size: 13px; color: #59636e;">Or open this link: ${escapeHtml(opts.link)}</p>
<p style="font-size: 13px; color: #59636e;">${escapeHtml(opts.outro)}</p>
</body></html>`;
    return { to: opts.to, subject: opts.subject, text, html };
}
