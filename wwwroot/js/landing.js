// Public landing page: session-aware CTAs, interactive Control Tower stage, scroll reveal and card sheen.

const STAGE_TABS = ['stok', 'radar', 'personel'];
let simOrderTimer = null;

// Shows the stage tab and panel by name.
function selectStageTab(name) {
    const idx = STAGE_TABS.indexOf(name);
    if (idx < 0) return;

    const tablist = document.getElementById('stage-tablist');
    if (tablist) tablist.style.setProperty('--i', idx);

    STAGE_TABS.forEach((key) => {
        const active = key === name;
        const btn = document.getElementById(`stage-tab-${key}`);
        const panel = document.getElementById(`stage-panel-${key}`);
        if (btn) {
            btn.setAttribute('aria-selected', String(active));
            btn.tabIndex = active ? 0 : -1;
        }
        if (panel) panel.classList.toggle('hidden', !active);
    });
}

// Scripted offline order-approval preview (no API call); a second press resets it.
function runStockDemoPreview() {
    const btn = document.getElementById('demo-approve-btn');
    const statusBadge = document.getElementById('demo-order-status');
    const progress = document.getElementById('demo-order-progress');
    const note = document.getElementById('demo-order-note');
    const steps = document.querySelectorAll('[data-demo-step]');
    if (!btn || !statusBadge || !progress || !note) return;

    if (simOrderTimer) clearTimeout(simOrderTimer);

    const setStep = (activeStep) => {
        steps.forEach((el) => {
            el.classList.toggle('is-active', Number(el.dataset.demoStep) === activeStep);
        });
    };

    // Second press: back to the waiting state.
    if (btn.dataset.state === 'done') {
        btn.dataset.state = 'idle';
        btn.textContent = 'Öneriyi Onayla (Önizle)';
        statusBadge.textContent = 'Onay bekliyor';
        statusBadge.style.color = 'var(--warn)';
        progress.style.width = '18%';
        progress.style.background = 'var(--warn)';
        note.textContent = 'Bursa emniyet stoğu fazlası: 1.450 adet · Önerilen sevkiyat: 300 adet';
        setStep(2);
        return;
    }

    // First press: show the order in transit.
    btn.disabled = true;
    btn.textContent = 'Ekspres tır yolda…';
    statusBadge.textContent = 'Yolda · Ekspres Tır';
    statusBadge.style.color = 'var(--accent)';
    progress.style.width = '64%';
    progress.style.background = 'var(--accent)';
    note.textContent = 'Bursa (Nilüfer) → Kocaeli (Gebze) · Tahmini varış: 2 sa 15 dk (simülasyon)';
    setStep(3);

    // After a short delay, show the delivered state.
    simOrderTimer = setTimeout(() => {
        btn.disabled = false;
        btn.dataset.state = 'done';
        btn.textContent = 'Sıfırla ve Tekrar Dene';
        statusBadge.textContent = 'Teslim edildi · Bant korundu';
        statusBadge.style.color = 'var(--ok)';
        progress.style.width = '100%';
        progress.style.background = 'var(--ok)';
        note.textContent = '300 adet hedef stoğa eklendi · Bağışçı emniyet stoğu korundu · İşlem kaydı oluşturuldu';
    }, 1100);
}

// Fades sections in when scrolled into view; skipped for reduced motion.
function initScrollReveal() {
    const nodes = document.querySelectorAll('.landing-reveal[data-scroll]');
    if (!nodes.length) return;
    const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced || typeof IntersectionObserver === 'undefined') return;

    nodes.forEach((n) => n.classList.add('await-scroll'));
    const io = new IntersectionObserver((entries) => {
        entries.forEach((entry) => {
            if (!entry.isIntersecting) return;
            entry.target.classList.add('is-visible');
            io.unobserve(entry.target);
        });
    }, { threshold: 0.12 });

    nodes.forEach((n) => io.observe(n));
}

// Feeds the pointer position to glow cards as --mx/--my for the CSS sheen.
function initPointerGlow() {
    const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced) return;
    document.querySelectorAll('.landing-glow').forEach((card) => {
        card.addEventListener('pointermove', (e) => {
            const rect = card.getBoundingClientRect();
            card.style.setProperty('--mx', `${e.clientX - rect.left}px`);
            card.style.setProperty('--my', `${e.clientY - rect.top}px`);
        });
    });
}

// Highlights the step card that is hovered or clicked.
function initStepCards() {
    const cards = document.querySelectorAll('.landing-step-card');
    if (!cards.length) return;
    const activate = (card) => {
        cards.forEach((c) => c.classList.toggle('is-active', c === card));
    };
    cards.forEach((card) => {
        card.addEventListener('click', () => activate(card));
        card.addEventListener('mouseenter', () => activate(card));
    });
}

// Offers only the ways in that the server has open.
async function applyAuthOptions() {
    try {
        const res = await fetch('/api/v1/auth/options');
        if (!res.ok) return;
        const options = await res.json();
        const hide = (selector) => document.querySelectorAll(selector).forEach((el) => { el.style.display = 'none'; });
        if (!options.selfRegistration) hide('a[href="/login.html#kayit"], [data-registration]');
        if (!options.guestAccess) hide('a[href="/login.html#misafir"]');
    } catch (_) { /* the server still refuses what is closed */ }
}
document.addEventListener('DOMContentLoaded', applyAuthOptions);

// Swaps the sign-in CTAs for signed-in ones when a session exists.
async function checkActiveSession() {
    try {
        const res = await fetch('/api/v1/auth/me', {
            credentials: 'same-origin',
            headers: { 'Accept': 'application/json' }
        });
        if (!res.ok) return;
        const user = await res.json();
        if (!user || !user.fullName) return;

        document.querySelectorAll('[data-auth-guest]').forEach((el) => {
            el.classList.add('hidden');
            el.hidden = true;
        });
        document.querySelectorAll('[data-auth-signed]').forEach((el) => {
            el.classList.remove('hidden');
            el.hidden = false;
        });

        const nameEl = document.getElementById('landing-user-name');
        if (nameEl) nameEl.textContent = user.fullName;
    } catch (_) {
        // Stay in guest mode if the check fails.
    }
}

// Smooth-scrolls in-page anchors and keeps the hash in the URL.
function initSmoothAnchors() {
    const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    document.querySelectorAll('a[href^="#"]').forEach((link) => {
        const href = link.getAttribute('href');
        if (!href || href === '#' || href === '#icerik') return;
        link.addEventListener('click', (e) => {
            const target = document.querySelector(href);
            if (!target) return;
            e.preventDefault();
            target.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
            if (window.history && window.history.replaceState) {
                window.history.replaceState(null, '', href);
            }
        });
    });
}

document.addEventListener('DOMContentLoaded', () => {
    checkActiveSession();
    initSmoothAnchors();
    initScrollReveal();
    initPointerGlow();
    initStepCards();

    // Tab buttons and the stock-demo button.
    STAGE_TABS.forEach((key) => {
        const btn = document.getElementById(`stage-tab-${key}`);
        if (btn) btn.addEventListener('click', () => selectStageTab(key));
    });

    const approveBtn = document.getElementById('demo-approve-btn');
    if (approveBtn) approveBtn.addEventListener('click', runStockDemoPreview);

    selectStageTab('stok');

    // Arrow keys move between the tabs.
    document.getElementById('stage-tablist')?.addEventListener('keydown', (e) => {
        const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
        if (!step) return;
        e.preventDefault();
        const current = STAGE_TABS.findIndex((key) => e.target.id === `stage-tab-${key}`);
        const next = STAGE_TABS[(current + step + STAGE_TABS.length) % STAGE_TABS.length];
        selectStageTab(next);
        document.getElementById(`stage-tab-${next}`).focus();
    });

    // CSS cannot stop SVG motion: with reduced motion the dots stand still along their routes.
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        document.querySelectorAll('.landing-radar-svg').forEach((svg) => {
            svg.setCurrentTime(3);
            svg.pauseAnimations();
        });
    }
});
