# Accounts and sign-up

## Who can sign up

| `ALLOW_SIGNUP` | Who can make an account |
| --- | --- |
| `"true"` | Anyone |
| `"false"` | Only people with an invite |
| Empty | Anyone in development (`npm run dev`); only people with an invite in production (`next start`, the Docker images) |

So a new server is closed to strangers unless you open it on purpose.

`SIGNUP_DOMAINS="acme.com,acme.org"` lets people with an email at these domains sign up too, even when sign-up is closed. They enter their email, get a link, and choose a password after opening it. So nobody can sign up as `someone@acme.com` without access to that inbox. Only those exact domains count: `eu.acme.com` would need its own entry.

## Invites

Anyone with an account can invite people from **Settings → Invite people**:

- The invite emails a link that works for 7 days, only for that email address, and only once. Signing up with it also confirms the email.
- Pending invites are listed there and can be cancelled. A cancelled link stops working.
- Each account can send up to 20 invites a day, and can't invite the same address again within a minute. Inviting an address again replaces the earlier link.

Invites need email: set `SMTP_URL` (see the README).

## The first account on a new server

Sign-up is closed in production, so invite yourself from the server:

```bash
npm run accounts:invite -- you@example.com
```

It prints the link, and also emails it if `SMTP_URL` is set. Open it and choose a password. Then invite everyone else from Settings.

With Docker, run the same command inside the web container.
