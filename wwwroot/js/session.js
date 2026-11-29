// Shared by the dashboard and the sign-in page: authenticated requests and API errors.

const ROLE_LABELS = { Viewer: 'İzleyici', Operator: 'Operatör', Admin: 'Yönetici' };

async function apiFetch(url, options = {}) {
    // The server rejects state-changing requests without this header (CSRF protection).
    const headers = { 'X-Requested-With': 'erpes', ...(options.headers || {}) };
    const res = await fetch(url, { ...options, headers });

    // An expired session sends the dashboard back to the sign-in page.
    if (res.status === 401 && !url.startsWith('/api/v1/auth/')) {
        window.location.replace('/login.html');
    }
    return res;
}

async function readApiError(res, fallback) {
    try {
        return (await res.json()).error || fallback;
    } catch (_) {
        return fallback;
    }
}
