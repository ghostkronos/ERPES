// Address-based pages (#/name) inside one document, so the live connection survives navigation.
// Uses initMap/applyPendingFocus from map.js, renderUsers from account.js, populateMatcherOptions from workforce.js.

const PAGES = {
    genel: { title: 'Genel Bakış' },
    harita: { title: 'Canlı Harita' },
    kriz: { title: 'Kriz Merkezi' },
    tesisler: { title: 'Tesisler' },
    personel: { title: 'Personel', needs: 'operator' },
    kayitlar: { title: 'Kayıtlar' },
    simulasyon: { title: 'Simülasyon', needs: 'admin' },
    kullanicilar: { title: 'Kullanıcılar', needs: 'admin' }
};

let currentPage = null;

function pageFromHash() {
    const key = window.location.hash.replace(/^#\/?/, '');
    return Object.hasOwn(PAGES, key) ? key : 'genel';
}

// The role is unknown until the session loads; CSS hides gated pages meanwhile.
function canOpenPage(key) {
    const needs = PAGES[key].needs;
    const role = document.body.dataset.role;
    if (!needs || !role) return true;
    return needs === 'admin' ? role === 'Admin' : role !== 'Viewer';
}

function setSidebarOpen(open) {
    document.body.classList.toggle('sidebar-open', open);
    document.getElementById('sidebar-backdrop').classList.toggle('hidden', !open);
    const toggle = document.getElementById('sidebar-toggle');
    toggle.setAttribute('aria-expanded', String(open));
    toggle.setAttribute('aria-label', open ? 'Menüyü kapat' : 'Menüyü aç');
}

// There is a single map; move it into the visible page that has a slot for it.
function placeMap(key) {
    const slot = document.querySelector(`[data-page="${key}"] [data-map-slot], [data-page="${key}"][data-map-slot]`);
    if (!slot) return;
    const shell = document.getElementById('map-shell');
    if (shell.parentElement !== slot) slot.appendChild(shell);
    setTimeout(() => {
        map.invalidateSize();
        applyPendingFocus();
    }, 50);
}

function applyRoute() {
    const key = pageFromHash();
    if (!canOpenPage(key)) {
        window.history.replaceState(null, '', '#/genel');
        applyRoute();
        return;
    }

    const changed = key !== currentPage;
    currentPage = key;

    document.querySelectorAll('[data-page]').forEach(section => {
        section.classList.toggle('hidden', section.dataset.page !== key);
    });
    document.querySelectorAll('[data-nav]').forEach(link => {
        if (link.dataset.nav === key) link.setAttribute('aria-current', 'page');
        else link.removeAttribute('aria-current');
    });
    document.getElementById('page-title').textContent = PAGES[key].title;
    document.title = `${PAGES[key].title} — ERPES Operasyon Kulesi`;

    if (!changed) return;

    setSidebarOpen(false);
    window.scrollTo(0, 0);
    placeMap(key);
    if (key === 'kullanicilar') renderUsers();
    if (key === 'personel') populateMatcherOptions();
    if (key === 'kayitlar') refreshAuditLog();
}

function navigateTo(key) {
    if (pageFromHash() === key) applyRoute();
    else window.location.hash = `/${key}`;
}

document.addEventListener('DOMContentLoaded', () => {
    document.getElementById('sidebar-toggle').addEventListener('click', () => {
        setSidebarOpen(!document.body.classList.contains('sidebar-open'));
    });
    document.getElementById('sidebar-backdrop').addEventListener('click', () => setSidebarOpen(false));
    // Also closes the drawer when the current page's link is clicked again.
    document.getElementById('sidebar').addEventListener('click', (e) => {
        if (e.target.closest('a')) setSidebarOpen(false);
    });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') setSidebarOpen(false);
    });
    window.addEventListener('hashchange', applyRoute);
    applyRoute();
});
