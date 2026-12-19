// Shared demo clock: moves routed units between radar refreshes and drives the "Demo" control.
// Uses map, isMapVisible (map.js), apiFetch/readApiError (session.js), showToast and fetchRadar.

const SPEED_LABELS = { 0: 'Durduruldu' };

let demoClock = { sim: Date.now(), at: performance.now(), speed: 0 };
let movingUnits = [];
let lastBoundaryRefresh = 0;
let autoEvents = null; // unknown until the first clock reading

// Current demo time: last server reading plus elapsed real time times speed.
function demoNow() {
    return demoClock.sim + (performance.now() - demoClock.at) * demoClock.speed;
}

// Applies a clock reading from the server to local state and controls.
function syncDemoClock(clock) {
    if (!clock) return;
    demoClock = { sim: Date.parse(clock.simNow), at: performance.now(), speed: Number(clock.speed) };
    document.querySelectorAll('[data-speed]').forEach(button => {
        button.setAttribute('aria-pressed', String(Number(button.dataset.speed) === demoClock.speed));
    });
    if (typeof clock.autoEvents === 'boolean') {
        autoEvents = clock.autoEvents;
        renderAutoEvents();
    }
    renderDemoTime();
}

// On/off indicator and switch on the simulation page.
function renderAutoEvents() {
    const state = document.getElementById('auto-events-state');
    const button = document.getElementById('auto-events-toggle');
    if (!state || !button) return;
    state.textContent = autoEvents ? 'Açık' : 'Kapalı';
    state.className = autoEvents ? 'badge badge-success' : 'badge';
    button.textContent = autoEvents ? 'Kapat' : 'Aç';
    button.setAttribute('aria-pressed', String(autoEvents));
    button.disabled = false;
}

// Asks the server to flip random events.
function toggleAutoEvents() {
    if (autoEvents !== null) changeDemoClock({ autoEvents: !autoEvents });
}

// A demo-time duration as short Turkish text.
function formatDemoSpan(ms) {
    const total = Math.max(1, Math.round(ms / 60000));
    const days = Math.floor(total / 1440);
    const hours = Math.floor(total % 1440 / 60);
    if (days > 0) return `${days} gün ${hours} sa`;
    return hours > 0 ? `${hours} sa ${total % 60} dk` : `${total} dk`;
}

// Updates the demo time and speed labels.
function renderDemoTime() {
    const label = document.getElementById('demo-time');
    if (!label) return;
    label.textContent = new Date(demoNow()).toLocaleString('tr-TR',
        { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
    document.getElementById('demo-speed').textContent = SPEED_LABELS[demoClock.speed] || `${demoClock.speed}×`;
}

// Position and direction after the given share (0..1) of the route length.
function pointOnPath(path, lengths, share) {
    let remaining = lengths.reduce((sum, length) => sum + length, 0) * share;
    let i = 0;
    while (i < lengths.length - 1 && remaining > lengths[i]) remaining -= lengths[i++];

    const [fromLat, fromLon] = path[i];
    const [toLat, toLon] = path[i + 1];
    const t = lengths[i] > 0 ? Math.min(1, remaining / lengths[i]) : 0;
    const east = (toLon - fromLon) * Math.cos(fromLat * Math.PI / 180);
    return {
        position: [fromLat + (toLat - fromLat) * t, fromLon + (toLon - fromLon) * t],
        heading: (Math.atan2(east, toLat - fromLat) * 180 / Math.PI + 360) % 360
    };
}

// `loops` marks the fixed corridors, which start over; an order's vehicle stops at its destination.
function trackUnit(marker, unit, loops = false) {
    if (!unit.path || !unit.departedAt || !unit.arrivesAt) return;
    const hold = unit.holdShare != null && unit.heldFrom && unit.heldUntil
        ? { from: Date.parse(unit.heldFrom), until: Date.parse(unit.heldUntil), share: Number(unit.holdShare) }
        : null;
    // Segment lengths along the route.
    const lengths = unit.path.slice(1).map((point, i) => map.distance(unit.path[i], point));
    const to = Date.parse(unit.arrivesAt);
    // When the hold ends or the trip is over, only the server knows what comes next.
    const now = demoNow();
    const refreshAt = Math.min(...[hold?.until, to].filter(time => time > now));
    movingUnits.push({ marker, path: unit.path, lengths, from: Date.parse(unit.departedAt), to, hold, loops, refreshAt });
}

// Share of the route covered at `now`. A held unit stands at its hold point, arrives late by
// the hold duration and never wraps: the next radar refresh restarts it.
function shareAt({ from, to, hold, loops }, now) {
    if (!hold) {
        const share = Math.max(0, (now - from) / (to - from));
        return loops ? share % 1 : Math.min(1, share);
    }
    if (now >= hold.from && now < hold.until) return hold.share;
    const stopped = hold.until - hold.from;
    const travel = Math.max(1, to - from - stopped);
    const moved = now - from - (now >= hold.until ? stopped : 0);
    return Math.min(1, Math.max(0, moved / travel));
}

// Moves each tracked marker along its path and rotates plane icons (only while the map is visible).
function moveUnits() {
    if (!isMapVisible()) return;
    const now = demoNow();
    movingUnits.forEach(unit => {
        const { position, heading } = pointOnPath(unit.path, unit.lengths, shareAt(unit, now));
        unit.marker.setLatLng(position);
        const plane = unit.marker.getElement()?.querySelector('.plane');
        if (plane) plane.style.transform = `rotate(${heading}deg)`;
    });

    // With active events a unit could drive through its next hold before the periodic refresh.
    if (currentRadar?.events?.length && performance.now() - lastBoundaryRefresh > 3000
        && movingUnits.some(unit => now >= unit.refreshAt)) {
        lastBoundaryRefresh = performance.now();
        fetchRadar();
    }
}

// Opens or closes the demo panel; closing it from inside gives the focus back to its button.
function toggleDemoPanel(force) {
    const panel = document.getElementById('demo-panel');
    if (panel.contains(document.activeElement)) document.getElementById('demo-toggle').focus();
    const open = force ?? panel.classList.contains('hidden');
    panel.classList.toggle('hidden', !open);
    document.getElementById('demo-toggle').setAttribute('aria-expanded', String(open));
}

// PUTs a clock change (speed, jump or auto events) and re-syncs from the response.
async function changeDemoClock(change) {
    try {
        const res = await apiFetch('/api/v1/simulation/clock', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(change)
        });
        if (!res.ok) {
            showToast('autoEvents' in change ? 'Rastgele olay ayarı değiştirilemedi' : 'Demo saati değiştirilemedi', await readApiError(res, 'İşlem tamamlanamadı.'), 'critical');
            return;
        }
        syncDemoClock(await res.json());
        fetchRadar();
    } catch (_) {
        showToast('Bağlantı hatası', 'Sunucuya ulaşılamadı.', 'critical');
    }
}

// Jumps the demo clock to the chosen date-time.
function jumpDemoClock() {
    const value = document.getElementById('demo-jump').value;
    if (value) changeDemoClock({ jumpTo: new Date(value).toISOString() });
}

document.addEventListener('DOMContentLoaded', () => {
    // Move units four times a second; refresh the clock label and event list every second.
    setInterval(moveUnits, 250);
    document.addEventListener('click', (event) => {
        if (!event.target.closest('.demo')) toggleDemoPanel(false);
    });
    setInterval(() => {
        renderDemoTime();
        renderEventList();
    }, 1000);
});
