// Address-based pages (#/name) inside one document, so the live connection survives navigation.
// Uses initMap/applyPendingFocus from map.js, renderUsers from account.js, populateMatcherOptions from workforce.js.

const PAGES = {
    genel: { title: 'Genel Bakış' },
    harita: { title: 'Canlı Harita' },
    kriz: { title: 'Kriz Merkezi' },
    tesisler: { title: 'Tesisler' },
    personel: { title: 'Personel' },
    stok: { title: 'Stok' },
    kayitlar: { title: 'Kayıtlar' },
    raporlar: { title: 'Raporlar' },
    simulasyon: { title: 'Simülasyon', needs: 'admin' },
    kullanicilar: { title: 'Kullanıcılar', needs: 'admin' }
};

let currentPage = null;

// Current route key from the URL hash; unknown keys fall back to the overview.
function pageFromHash() {
    const key = window.location.hash.replace(/^#\/?/, '');
    return Object.hasOwn(PAGES, key) ? key : 'genel';
}

// The role is unknown until the session loads; CSS hides gated pages meanwhile.
function canOpenPage(key) {
    const needs = PAGES[key].needs;
    const role = document.body.dataset.role;
    // A visitor may look at every page; its controls are inactive.
    if (!needs || !role || document.body.dataset.guest === 'true') return true;
    return needs === 'admin' ? role === 'Admin' : role !== 'Viewer';
}

let revealedNavEntry = null;

// The underline slides to the current menu entry.
function moveNavIndicator() {
    const nav = document.getElementById('app-nav');
    const indicator = document.getElementById('nav-indicator');
    const active = nav.querySelector('[aria-current="page"]');
    if (!active || active.offsetWidth === 0) {
        indicator.style.width = '0';
        return;
    }
    indicator.style.left = `${active.offsetLeft + 12}px`;
    indicator.style.width = `${active.offsetWidth - 24}px`;
    // Narrow screens scroll the menu: bring a newly selected entry into view, once, so a later
    // realignment never undoes the user's own scrolling.
    if (active !== revealedNavEntry && nav.scrollWidth > nav.clientWidth) {
        nav.scrollLeft = active.offsetLeft - (nav.clientWidth - active.offsetWidth) / 2;
    }
    revealedNavEntry = active;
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

// Shows the page for the current hash, updates nav state and runs per-page loaders.
function applyRoute() {
    const key = pageFromHash();
    if (!canOpenPage(key)) {
        window.history.replaceState(null, '', '#/genel');
        applyRoute();
        return;
    }

    const changed = key !== currentPage;
    currentPage = key;

    // Show only the active page section.
    document.querySelectorAll('[data-page]').forEach(section => {
        section.classList.toggle('hidden', section.dataset.page !== key);
    });
    // Mark the active menu link.
    document.querySelectorAll('[data-nav]').forEach(link => {
        if (link.dataset.nav === key) link.setAttribute('aria-current', 'page');
        else link.removeAttribute('aria-current');
    });
    // Pages kept in the side menu mark the menu button instead.
    document.getElementById('menu-button').classList.toggle('has-current', Boolean(document.querySelector('#side-menu [aria-current]')));
    document.getElementById('page-title').textContent = PAGES[key].title;
    document.title = `${PAGES[key].title} — ERPES Kontrol Kulesi`;
    // Role-gated entries appear after the session loads, which moves the others.
    moveNavIndicator();

    if (!changed) return;

    window.scrollTo({ top: 0, behavior: 'instant' }); // a smooth one would fight a later scroll to a card
    placeMap(key);
    window.requestAnimationFrame(moveMapSegment);
    if (key === 'tesisler') animatePlantCards();
    if (key === 'kullanicilar') renderUsers();
    if (key === 'personel') {
        populateMatcherOptions();
        renderWorkerDirectory();
    }
    refreshStaffing();
    if (key === 'stok') openStockPage();
    if (key === 'kayitlar') refreshAuditLog();
    if (key === 'raporlar') openReportsPage();
}

// Changes the route; re-applies directly when the hash already matches.
function navigateTo(key) {
    if (pageFromHash() === key) applyRoute();
    else window.location.hash = `/${key}`;
}

document.addEventListener('DOMContentLoaded', () => {
    // Route on hash change; realign the nav underline and map segment on resize and font load.
    window.addEventListener('hashchange', applyRoute);
    const realign = () => {
        moveNavIndicator();
        moveMapSegment();
    };
    window.addEventListener('resize', realign);
    document.fonts?.ready.then(realign);
    applyRoute();
});
