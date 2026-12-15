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
    document.getElementById('user-initials').textContent = initials;
    document.getElementById('user-name').textContent = currentUser.fullName;
    document.getElementById('user-role').textContent = currentUser.isGuest
        ? 'Yalnız izleme' : ROLE_LABELS[currentUser.role] || currentUser.role;
    document.getElementById('user-menu-name').textContent = currentUser.fullName;
    document.getElementById('user-menu-email').textContent = currentUser.email;
}

// Opens or closes the user menu.
function toggleUserMenu(force) {
    const menu = document.getElementById('user-menu');
    const open = force ?? menu.classList.contains('hidden');
    menu.classList.toggle('hidden', !open);
    document.getElementById('user-menu-button').setAttribute('aria-expanded', String(open));
}

// Ends the session and returns to the sign-in page.
async function logout() {
    try {
        await apiFetch('/api/v1/auth/logout', { method: 'POST' });
        window.location.replace('/login.html');
    } catch (_) {
        showToast('Bağlantı Hatası', 'Çıkış yapılamadı, sunucuya ulaşılamadı.', 'critical');
    }
}

// Opens the password dialog with a clean form.
function openAccountModal() {
    toggleUserMenu(false);
    // The menu item is hidden now; the dialog returns focus to the menu button instead.
    document.getElementById('user-menu-button').focus();
    document.getElementById('password-form').reset();
    setModalOpen('account-modal', true);
    document.getElementById('current-password').focus();
}

// Validates and posts the password change.
async function submitPasswordChange(event) {
    event.preventDefault();
    const data = new FormData(event.target);
    if (data.get('newPassword') !== data.get('confirm')) {
        showToast('Parola Değiştirilemedi', 'Yeni parolalar eşleşmiyor.', 'warning');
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
            showToast('Parola Güncellendi', 'Diğer cihazlardaki oturumlar kapatıldı.', 'success');
        } else {
            showToast('Parola Değiştirilemedi', await readApiError(res, 'İşlem tamamlanamadı.'), 'critical');
        }
    } catch (_) {
        showToast('Bağlantı Hatası', 'Sunucuya ulaşılamadı.', 'critical');
    }
}

// Admin-only users list with a role selector per user.
async function renderUsers() {
    const list = document.getElementById('users-list');
    if (document.body.dataset.guest === 'true') {
        list.innerHTML = stateBlock('fa-eye-slash', 'Misafir modunda gizli', 'Kullanıcı hesapları yalnız yöneticiye gösterilir.');
        return;
    }
    list.innerHTML = '<div class="text-[13px] text-zinc-400 text-center py-4">Yükleniyor...</div>';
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
                    <select aria-label="${escapeHtml(user.fullName)} rolü" data-user-id="${Number(user.id)}" ${isSelf || (user.isOwner && user.role === 'Admin') ? 'disabled' : ''}
                            class="bg-zinc-900 border border-white/[0.1] rounded-lg px-2 py-1.5 text-[13px] text-zinc-100 disabled:opacity-50">
                        ${options}
                    </select>
                </div>`;
        }).join('');
    } catch (_) {
        list.innerHTML = '<div class="text-[13px] text-rose-300 text-center py-4">Sunucuya ulaşılamadı.</div>';
    }
}

// Saves a role change; on failure reloads the list to revert the selector.
async function changeUserRole(userId, role) {
    try {
        const res = await apiFetch(`/api/v1/users/${userId}/role`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ role })
        });
        if (res.ok) {
            showToast('Rol Güncellendi', `Yeni rol: ${ROLE_LABELS[role]}`, 'success');
        } else {
            showToast('Rol Güncellenemedi', await readApiError(res, 'İşlem tamamlanamadı.'), 'critical');
            await renderUsers();
        }
    } catch (_) {
        showToast('Bağlantı Hatası', 'Sunucuya ulaşılamadı.', 'critical');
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
        if (select) changeUserRole(Number(select.dataset.userId), select.value);
    });
    document.addEventListener('click', (e) => {
        if (!e.target.closest('#user-menu-root')) toggleUserMenu(false);
    });
    document.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape') return;
        toggleUserMenu(false);
        setModalOpen('account-modal', false);
    });
});
