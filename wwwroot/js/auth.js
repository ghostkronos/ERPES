// Sign-in and registration page.

const AUTH_VIEWS = {
    login: { title: 'Hesabınıza giriş yapın', subtitle: 'Operasyon paneline erişmek için oturum açın.' },
    register: { title: 'Yeni hesap oluşturun', subtitle: 'Birkaç bilgiyle operasyon paneline kayıt olun.' }
};

// A browser may still hold a dashboard cached before sign-in existed: refresh it before navigating.
async function openDashboard() {
    try {
        await fetch('/index.html', { cache: 'reload' });
    } catch (_) { /* navigate anyway */ }
    window.location.replace('/index.html');
}

// Shows or hides the error box.
function showAuthError(message) {
    const box = document.getElementById('auth-error');
    box.textContent = message || '';
    box.classList.toggle('hidden', !message);
}

// Switches between the login and register forms.
function selectAuthView(view) {
    Object.keys(AUTH_VIEWS).forEach(name => {
        const active = name === view;
        document.getElementById(`${name}-form`).classList.toggle('hidden', !active);
        const tab = document.getElementById(`tab-${name}`);
        tab.setAttribute('aria-selected', String(active));
        tab.tabIndex = active ? 0 : -1;
    });
    // The highlight slides under the selected tab.
    document.querySelector('[role="tablist"]').style.setProperty('--i', Object.keys(AUTH_VIEWS).indexOf(view));
    document.getElementById('auth-title').textContent = AUTH_VIEWS[view].title;
    document.getElementById('auth-subtitle').textContent = AUTH_VIEWS[view].subtitle;
    showAuthError('');
}

// POSTs credentials; enters the dashboard on success, else shows the error.
async function submitAuth(form, url, payload) {
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    showAuthError('');
    try {
        const res = await apiFetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        if (res.ok) {
            await openDashboard();
            return;
        }
        showAuthError(await readApiError(res, 'İşlem tamamlanamadı.'));
    } catch (_) {
        showAuthError('Sunucuya ulaşılamadı.');
    }
    button.disabled = false;
}

// Starts a read-only visitor session.
async function enterAsGuest() {
    showAuthError('');
    try {
        const res = await apiFetch('/api/v1/auth/guest', { method: 'POST' });
        if (res.ok) {
            await openDashboard();
            return;
        }
        showAuthError(await readApiError(res, 'Misafir girişi yapılamadı.'));
    } catch (_) {
        showAuthError('Sunucuya ulaşılamadı.');
    }
}

// Offers only the ways in that the server has open.
async function applyAuthOptions() {
    try {
        const res = await apiFetch('/api/v1/auth/options');
        if (!res.ok) return;
        const options = await res.json();
        if (!options.selfRegistration) {
            selectAuthView('login');
            document.querySelector('[role="tablist"]').style.display = 'none'; // .seg overrides .hidden
        }
        if (!options.guestAccess) document.getElementById('guest-access').classList.add('hidden');
    } catch (_) { /* the server still refuses what is closed */ }
}

document.addEventListener('DOMContentLoaded', async () => {
    // Wire the guest button, the tabs and the password visibility toggle.
    document.getElementById('guest-button').addEventListener('click', enterAsGuest);
    selectAuthView(window.location.hash === '#kayit' ? 'register' : 'login');
    document.getElementById('tab-login').addEventListener('click', () => selectAuthView('login'));
    document.getElementById('tab-register').addEventListener('click', () => selectAuthView('register'));

    // Arrow keys move between the two tabs.
    document.querySelector('[role="tablist"]').addEventListener('keydown', (e) => {
        if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
        e.preventDefault();
        const next = e.target.id === 'tab-login' ? 'register' : 'login';
        selectAuthView(next);
        document.getElementById(`tab-${next}`).focus();
    });

    // Each form has its own "show password" box.
    document.querySelectorAll('[data-show-password]').forEach(box => box.addEventListener('change', () => {
        box.dataset.showPassword.split(' ').forEach(id => {
            document.getElementById(id).type = box.checked ? 'text' : 'password';
        });
    }));

    // Login submit.
    document.getElementById('login-form').addEventListener('submit', (e) => {
        e.preventDefault();
        const data = new FormData(e.target);
        submitAuth(e.target, '/api/v1/auth/login', { email: data.get('email'), password: data.get('password') });
    });

    // Registration submit; the two passwords must match before sending.
    document.getElementById('register-form').addEventListener('submit', (e) => {
        e.preventDefault();
        const data = new FormData(e.target);
        if (data.get('password') !== data.get('confirm')) {
            showAuthError('Parolalar eşleşmiyor.');
            return;
        }
        submitAuth(e.target, '/api/v1/auth/register', {
            fullName: data.get('fullName'),
            email: data.get('email'),
            password: data.get('password')
        });
    });

    applyAuthOptions();

    // Already signed in: skip the form.
    try {
        const res = await apiFetch('/api/v1/auth/me');
        if (res.ok) await openDashboard();
        // The landing page links here; an existing session is never replaced by a visitor one.
        else if (window.location.hash === '#misafir') await enterAsGuest();
    } catch (_) { /* stay on the form */ }
});
