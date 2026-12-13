'use client';

export function LogoutButton() {
    async function logout() {
        await fetch('/api/auth/logout', { method: 'POST' });
        window.location.assign('/login');
    }

    return (
        <button onClick={logout} className="hover:text-white">
            Log out
        </button>
    );
}
