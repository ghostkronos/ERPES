// Shared demo clock: moves routed units between radar refreshes and drives the "Demo" control.
// Uses map, isMapVisible (map.js), apiFetch/readApiError (session.js), showToast and fetchRadar.

const SPEED_LABELS = { 0: 'Durduruldu' };

let demoClock = { sim: Date.now(), at: performance.now(), speed: 0 };
let movingUnits = [];

function demoNow() {
    return demoClock.sim + (performance.now() - demoClock.at) * demoClock.speed;
}

function syncDemoClock(clock) {
    if (!clock) return;
    demoClock = { sim: Date.parse(clock.simNow), at: performance.now(), speed: Number(clock.speed) };
    document.querySelectorAll('[data-speed]').forEach(button => {
        button.setAttribute('aria-pressed', String(Number(button.dataset.speed) === demoClock.speed));
    });
    renderDemoTime();
}

function renderDemoTime() {
    const label = document.getElementById('demo-time');
    if (!label) return;
    label.textContent = new Date(demoNow()).toLocaleString('tr-TR',
        { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
    document.getElementById('demo-speed').textContent = SPEED_LABELS[demoClock.speed] || `${demoClock.speed}×`;
}

// Position and direction after the given share (0..1) of the route length.
function pointOnPath(path, share) {
    const lengths = path.slice(1).map((point, i) => map.distance(path[i], point));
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
    movingUnits.push({ marker, path: unit.path, from: Date.parse(unit.departedAt), to: Date.parse(unit.arrivesAt), loops });
}

function moveUnits() {
    if (!isMapVisible()) return;
    const now = demoNow();
    movingUnits.forEach(unit => {
        let share = Math.max(0, (now - unit.from) / (unit.to - unit.from));
        share = unit.loops ? share % 1 : Math.min(1, share);
        const { position, heading } = pointOnPath(unit.path, share);
        unit.marker.setLatLng(position);
        const plane = unit.marker.getElement()?.querySelector('.plane');
        if (plane) plane.style.transform = `rotate(${heading}deg)`;
    });
}

function toggleDemoPanel(force) {
    const panel = document.getElementById('demo-panel');
    const open = force ?? panel.classList.contains('hidden');
    panel.classList.toggle('hidden', !open);
    document.getElementById('demo-toggle').setAttribute('aria-expanded', String(open));
}

async function changeDemoClock(change) {
    try {
        const res = await apiFetch('/api/v1/simulation/clock', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(change)
        });
        if (!res.ok) {
            showToast('Demo Saati Değiştirilemedi', await readApiError(res, 'İşlem tamamlanamadı.'), 'critical');
            return;
        }
        syncDemoClock(await res.json());
        fetchRadar();
    } catch (_) {
        showToast('Bağlantı Hatası', 'Sunucuya ulaşılamadı.', 'critical');
    }
}

function jumpDemoClock() {
    const value = document.getElementById('demo-jump').value;
    if (value) changeDemoClock({ jumpTo: new Date(value).toISOString() });
}

document.addEventListener('DOMContentLoaded', () => {
    setInterval(moveUnits, 250);
    setInterval(renderDemoTime, 1000);
});
