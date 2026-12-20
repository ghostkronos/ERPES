// Signed-in user menu, password change and (admin only) role management.
// Uses apiFetch/readApiError from session.js and escapeHtml/showToast from app.js.

let currentUser = null;

// Loads the current user, applies role and guest flags to the page and fills the user menu.
async function loadSession() {
    try {
        const res = await apiFetch('/api/v1/auth/me');
        if (res.status === 401) {
            window.location.replace('/login.html');
            return;
        }
        if (!res.ok) return;
        currentUser = await res.json();
    } catch (_) {
        return;
    }

    // Role-gated controls are hidden by CSS; the server enforces the same rules.
    const roleChanged = document.body.dataset.role !== currentUser.role;
    document.body.dataset.role = currentUser.role;
    document.body.dataset.guest = String(Boolean(currentUser.isGuest));
    // Leaves a page the (possibly changed) role may not open.
    applyRoute();
    // The records page may have opened before the role was known.
    if (roleChanged) refreshAuditLog();
    // The users page may also have opened before the session was known.
    if (roleChanged && currentUser.isGuest && currentPage === 'kullanicilar') renderUsers();
    // Avatar initials from the first two name parts.
    const initials = currentUser.fullName.split(/\s+/).filter(Boolean).slice(0, 2)
        .map(part => part[0].toLocaleUpperCase('tr-TR')).join('');
    document.getElementById('drawer-initials').textContent = initials;
    document.getElementById('user-role').textContent = currentUser.isGuest
        ? 'Yalnız izleme' : ROLE_LABELS[currentUser.role] || currentUser.role;
    document.getElementById('user-menu-name').textContent = currentUser.fullName;
    document.getElementById('user-menu-email').textContent = currentUser.email;
    // A visitor leaves the visitor session to sign in; both end on the sign-in page.
    document.getElementById('logout-label').textContent = currentUser.isGuest ? 'Giriş yap' : 'Çıkış yap';
    document.getElementById('logout-button').classList.toggle('text-rose-400', !currentUser.isGuest);
    if (currentUser.isGuest) watchInactiveControls();
}

// Opens the side menu: profile on top, then the home page, records and reports.
function openSideMenu() {
    closeController?.abort();
    document.getElementById('side-menu').classList.remove('closing');
    setModalOpen('side-menu', true);
}

// Slides the side menu out, then closes it; focus goes back to the button that opened it.
function closeSideMenu() {
    const menu = document.getElementById('side-menu');
    if (menu.classList.contains('hidden') || menu.classList.contains('closing')) return;
    const finish = () => {
        closeController?.abort();
        menu.classList.remove('closing');
        setModalOpen('side-menu', false);
    };
    menu.classList.add('closing');
    // Without animation (reduced motion) there is no end event to wait for.
    if (getComputedStyle(menu).animationName === 'none') finish();
    else menu.addEventListener('animationend', (e) => { if (e.target === menu) finish(); }, { signal: closeSignal() });
}

// One pending close at a time: a new close or a reopen drops the previous listener.
let closeController = null;
function closeSignal() {
    closeController?.abort();
    closeController = new AbortController();
    return closeController.signal;
}

// Ends the session and returns to the sign-in page.
async function logout() {
    try {
        await apiFetch('/api/v1/auth/logout', { method: 'POST' });
        window.location.replace('/login.html');
    } catch (_) {
        showToast('Bağlantı hatası', 'Çıkış yapılamadı, sunucuya ulaşılamadı.', 'critical');
    }
}

let inactiveControlsWatched = false;

// Tells assistive technology that a visitor's controls do nothing, also for lists drawn later.
function watchInactiveControls() {
    if (inactiveControlsWatched) return;
    inactiveControlsWatched = true;
    const mark = () => document.querySelectorAll('button[data-needs]:not([aria-disabled]), [data-needs] button:not([aria-disabled])')
        .forEach(button => button.setAttribute('aria-disabled', 'true'));
    mark();
    new MutationObserver(mark).observe(document.getElementById('icerik'), { childList: true, subtree: true });
}

// Shows or clears the message inside the password dialog.
function showPasswordError(message) {
    const box = document.getElementById('password-error');
    box.textContent = message;
    box.classList.toggle('hidden', !message);
}

// Opens the password dialog with a clean form.
function openAccountModal() {
    // Focus goes back to the button that opened the menu, then the dialog takes it.
    closeSideMenu();
    document.getElementById('password-form').reset();
    showPasswordError('');
    setModalOpen('account-modal', true);
    document.getElementById('current-password').focus();
}

// Validates and posts the password change.
async function submitPasswordChange(event) {
    event.preventDefault();
    const data = new FormData(event.target);
    showPasswordError('');
    if (data.get('newPassword') !== data.get('confirm')) {
        showPasswordError('Yeni parolalar eşleşmiyor.');
        return;
    }
    if (data.get('newPassword') === data.get('currentPassword')) {
        showPasswordError('Yeni parola mevcut parolayla aynı olamaz.');
        return;
    }
    try {
        const res = await apiFetch('/api/v1/auth/password', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ currentPassword: data.get('currentPassword'), newPassword: data.get('newPassword') })
        });
        if (res.ok) {
            setModalOpen('account-modal', false);
            showToast('Parola güncellendi', 'Diğer cihazlardaki oturumlar kapatıldı.', 'success');
        } else {
            showPasswordError(await readApiError(res, 'İşlem tamamlanamadı.'));
        }
    } catch (_) {
        showPasswordError('Sunucuya ulaşılamadı.');
    }
}

// Admin-only users list with a role selector per user.
async function renderUsers() {
    const list = document.getElementById('users-list');
    if (document.body.dataset.guest === 'true') {
        list.innerHTML = stateBlock('fa-eye-slash', 'Misafir modunda gizli', 'Kullanıcı hesapları yalnız yöneticiye gösterilir.');
        return;
    }
    list.innerHTML = '<div class="text-[13px] text-zinc-400 text-center py-4">Yükleniyor…</div>';
    try {
        const res = await apiFetch('/api/v1/users');
        if (!res.ok) {
            list.innerHTML = `<div class="text-[13px] text-rose-300 text-center py-4">${escapeHtml(await readApiError(res, 'Kullanıcılar alınamadı.'))}</div>`;
            return;
        }
        const users = await res.json();
        // Own row and the protected owner administrator are not editable.
        list.innerHTML = users.map(user => {
            const isSelf = user.id === currentUser?.id;
            const options = Object.entries(ROLE_LABELS).map(([value, label]) =>
                `<option value="${value}" ${user.role === value ? 'selected' : ''}>${label}</option>`).join('');
            return `
                <div class="flex items-center justify-between gap-3 p-2.5 rounded-lg bg-zinc-900/70 border border-white/[0.06]">
                    <div class="min-w-0">
                        <div class="text-[13px] font-medium text-zinc-100 truncate">${escapeHtml(user.fullName)}${isSelf ? ' (siz)' : ''}</div>
                        <div class="text-xs text-zinc-400 truncate">${escapeHtml(user.email)}${user.isOwner ? ' · Ana yönetici (korumalı)' : ''}</div>
                    </div>
                    <div class="flex items-center gap-2 shrink-0">
                    <button type="button" data-save-role class="btn btn-primary hidden">Kaydet</button>
                    <select aria-label="${escapeHtml(user.fullName)} rolü" data-user-id="${Number(user.id)}" data-saved="${escapeHtml(user.role)}" ${isSelf || (user.isOwner && user.role === 'Admin') ? 'disabled' : ''}
                            class="bg-zinc-900 border border-white/[0.1] rounded-lg px-2 py-1.5 text-[13px] text-zinc-100 disabled:opacity-50">
                        ${options}
                    </select>
                    </div>
                </div>`;
        }).join('');
    } catch (_) {
        list.innerHTML = '<div class="text-[13px] text-rose-300 text-center py-4">Sunucuya ulaşılamadı.</div>';
    }
}

// Saves the chosen role; on failure the selector goes back to the role the server has.
async function saveUserRole(select) {
    const button = select.parentElement.querySelector('[data-save-role]');
    const role = select.value;
    const settle = (saved) => {
        select.disabled = false;
        select.dataset.saved = saved;
        select.value = saved;
        button.classList.add('hidden');
        select.focus();
    };
    select.disabled = true;
    try {
        const res = await apiFetch(`/api/v1/users/${Number(select.dataset.userId)}/role`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ role })
        });
        settle(res.ok ? role : select.dataset.saved);
        if (res.ok) showToast('Rol güncellendi', `Yeni rol: ${ROLE_LABELS[role]}`, 'success');
        else showToast('Rol güncellenemedi', await readApiError(res, 'İşlem tamamlanamadı.'), 'critical');
    } catch (_) {
        settle(select.dataset.saved);
        showToast('Bağlantı hatası', 'Sunucuya ulaşılamadı.', 'critical');
    }
}

// Runs before the control's own handler: a visitor's press changes nothing and says why.
function blockGuestAction(event) {
    if (document.body.dataset.guest !== 'true') return;
    if (!event.target.closest?.('button[data-needs], [data-needs] button')) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    showToast('Misafir modu', 'Misafir modunda devre dışıdır.', 'warning');
}
document.addEventListener('click', blockGuestAction, true);

document.addEventListener('DOMContentLoaded', () => {
    loadSession();
    // Picks up role changes made by an administrator while the page is open.
    setInterval(loadSession, 30000);

    // Wire the password form, role selects, outside-click close and Escape.
    document.getElementById('password-form').addEventListener('submit', submitPasswordChange);
    document.getElementById('users-list').addEventListener('change', (e) => {
        const select = e.target.closest('select[data-user-id]');
        if (!select) return;
        // Nothing is sent before the administrator presses "Kaydet".
        select.parentElement.querySelector('[data-save-role]').classList.toggle('hidden', select.value === select.dataset.saved);
    });
    document.getElementById('users-list').addEventListener('click', (e) => {
        const button = e.target.closest('[data-save-role]');
        if (button) saveUserRole(button.parentElement.querySelector('select'));
    });
    document.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape') return;
        closeSideMenu();
        setModalOpen('account-modal', false);
    });
});
