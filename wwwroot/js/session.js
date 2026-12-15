// Shared by the dashboard and the sign-in page: authenticated requests and API errors.

const ROLE_LABELS = { Viewer: 'İzleyici', Operator: 'Operatör', Admin: 'Yönetici' };

// The button that starts a change shows it is working and cannot be pressed twice.
let pressedButton = null;
if (typeof document !== 'undefined') {
    document.addEventListener('click', (event) => {
        pressedButton = event.target.closest?.('button') || null;
        // Only a request started by this very click may claim the button.
        setTimeout(() => { pressedButton = null; }, 0);
    }, true);
}

// Disables the button and returns a function that restores it.
function markBusy(button) {
    if (!button || button.disabled) return () => {};
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    return () => {
        button.disabled = false;
        button.removeAttribute('aria-busy');
    };
}

// fetch wrapper: CSRF header, busy button on state-changing calls, 401 redirect.
async function apiFetch(url, options = {}) {
    // The server rejects state-changing requests without this header (CSRF protection).
    const headers = { 'X-Requested-With': 'erpes', ...(options.headers || {}) };
    const changes = Boolean(options.method && options.method.toUpperCase() !== 'GET');
    const release = markBusy(changes ? pressedButton : null);
    let res;
    try {
        res = await fetch(url, { ...options, headers });
    } finally {
        release();
    }

    // An expired session sends the dashboard back to the sign-in page.
    if (res.status === 401 && !url.startsWith('/api/v1/auth/')) {
        window.location.replace('/login.html');
    }
    return res;
}

// Extracts the server's error message from a JSON body, else the fallback.
async function readApiError(res, fallback) {
    try {
        return (await res.json()).error || fallback;
    } catch (_) {
        return fallback;
    }
}
