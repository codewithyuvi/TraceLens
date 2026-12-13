// fetch for the dashboard: sends the user to the login page once their session ends
export async function apiFetch(input: string, init?: RequestInit) {
    const res = await fetch(input, init);
    if (res.status === 401) window.location.assign('/login');
    return res;
}
