// Overview page: headline, indicators, plant and cargo flight lists, pending-recommendation badge.
// Uses currentState (app.js), escapeHtml (core.js) and getThresholdBreaches (plants.js).

// One recommendation per proposed shipment, plus one per target plant with proposed workers.
function countPendingRecommendations(state) {
    const shipments = (state.materialTransfers || []).filter(m => m.status === 'Proposed').length;
    const crews = new Set((state.workerTransfers || []).filter(w => w.status === 'Proposed').map(w => w.toPlantId)).size;
    return shipments + crews;
}

// Plants with an open alert or a value past its threshold.
function plantsNeedingAttention(plants) {
    return (plants || []).filter(p => p.status !== 'Normal' || getThresholdBreaches([p]).length > 0);
}

// Hero title and lead: the worst situation first (troubled plants, pending proposals, else calm).
function renderHeadline(state, pending) {
    const troubled = plantsNeedingAttention(state.plants);
    const breaches = getThresholdBreaches(state.plants);
    const openAlert = (state.activeAlerts || []).find(a => !a.isResolved);

    // Title by priority: troubled plants, then pending proposals, then all-clear.
    const title = troubled.length === 1 ? 'Bir tesis dikkatinizi istiyor.'
        : troubled.length > 1 ? `${troubled.length} tesis dikkatinizi istiyor.`
        : pending > 0 ? `${pending} öneri kararınızı bekliyor.`
        : 'Operasyon yolunda.';
    const extra = breaches.length > 2 ? ` (+${breaches.length - 2} uyarı daha)` : '';
    const lead = breaches.length > 0 ? `${breaches.slice(0, 2).join(' · ')}${extra}`
        : openAlert ? cleanTitle(openAlert.title)
        : 'Tüm tesisler ve tedarik hatları dengede.';

    // Write date, title, lead and the action button.
    document.getElementById('hero-date').textContent =
        new Date().toLocaleDateString('tr-TR', { weekday: 'long', day: 'numeric', month: 'long' });
    document.getElementById('hero-title').textContent = title;
    document.getElementById('hero-lead').textContent = lead;
    document.getElementById('hero-action').classList.toggle('hidden', pending === 0 && troubled.length === 0);
    document.getElementById('hero-action-label').textContent = pending > 0 ? 'Öneriyi incele' : 'Durumu incele';
}

// The workload gap as one span from the least to the most loaded plant.
function renderWorkloadRange(plants) {
    const byLoad = [...plants].sort((a, b) => a.activeCapacityPercent - b.activeCapacityPercent);
    const range = document.getElementById('kpi-variance-range');
    const label = document.getElementById('kpi-variance-breakdown');
    if (byLoad.length === 0) return;

    const low = byLoad[0];
    const high = byLoad[byLoad.length - 1];
    // The track runs from 0 to the line limit, or further when a plant is above it.
    const scale = Math.max(MAX_LINE_LOAD_PERCENT, Number(high.activeCapacityPercent));
    const at = plant => `${Number(plant.activeCapacityPercent) / scale * 100}%`;
    range.style.setProperty('--from', at(low));
    range.style.setProperty('--to', at(high));
    range.style.setProperty('--c', high.activeCapacityPercent > MAX_LINE_LOAD_PERCENT ? 'var(--bad)' : 'var(--accent)');

    const name = plant => `${(plant.city || plant.name).split(' ')[0]} %${Number(plant.activeCapacityPercent).toFixed(0)}`;
    label.textContent = `${name(low)} → ${name(high)}`;
    label.title = byLoad.map(name).join(' · ');
}

// Small visuals under the indicators, each drawn from the same data as its number.
function renderKpiMeters(state) {
    const kpis = state.kpis || {};
    // Sets a meter's width (clamped to 0..100) and an optional colour.
    const set = (id, percent, colour) => {
        const bar = document.getElementById(id);
        bar.style.setProperty('--w', `${Math.max(0, Math.min(100, percent))}%`);
        if (colour) bar.style.setProperty('--c', colour);
    };

    // OTIF meter turns red below 95%.
    const otif = Number(kpis.otifPercent ?? 100);
    set('kpi-otif-bar', otif, otif >= 95 ? 'var(--ok)' : 'var(--bad)');

    const days = Number(kpis.averageTimeToSurviveDays ?? 0);
    const short = days < CRITICAL_STOCK_DAYS;
    // The bar is full at three times the critical threshold.
    set('kpi-tts-bar', days / (CRITICAL_STOCK_DAYS * 3) * 100, short ? 'var(--warn)' : 'var(--ok)');
    document.getElementById('kpi-tts').style.color = short ? 'var(--warn)' : '';

    renderWorkloadRange(state.plants || []);

    // Savings share = avoided penalty / (avoided penalty + emergency logistics cost).
    const saved = Number(kpis.totalAvoidedPenaltyEur ?? 0);
    const cost = Number(kpis.totalEmergencyLogisticsCostEur ?? 0);
    set('kpi-savings-bar', saved + cost > 0 ? saved / (saved + cost) * 100 : 0);
}

// Redraws the whole overview from one state snapshot.
function renderOverview(state) {
    const pending = countPendingRecommendations(state);

    // Pending-recommendation badge in the menu.
    const badge = document.getElementById('nav-pending-badge');
    badge.textContent = pending;
    badge.classList.toggle('hidden', pending === 0);
    // The badge changes the width of its menu entry.
    moveNavIndicator();

    renderHeadline(state, pending);

    // Status strip: active risks, pending approvals, threshold warnings.
    const stats = [
        { label: 'Aktif risk', value: Number(state.kpis?.activeCrisisCount ?? 0), colour: 'var(--bad)' },
        { label: 'Onay bekleyen', value: pending, colour: 'var(--accent)' },
        { label: 'Eşik uyarısı', value: getThresholdBreaches(state.plants).length, colour: 'var(--warn)' }
    ];
    syncList(document.getElementById('overview-status'), stats.map(s => `
        <a href="#/kriz"><b style="${s.value > 0 ? `--c:${s.colour}` : ''}">${s.value}</b> ${s.label}</a>`));

    // One row per plant: city, status, crew and a load meter.
    syncList(document.getElementById('overview-plants'), (state.plants || []).map(plant => {
        const load = Number(plant.activeCapacityPercent);
        const [label, tone] = plantCondition(plant);
        return `
            <a href="#/tesisler" class="row">
                <span class="min-w-0 truncate">${escapeHtml(plant.city)}
                    <span class="sub">· <span style="${CONDITION_COLOURS[tone] ? `color:${CONDITION_COLOURS[tone]}` : ''}">${label}</span> · Kadro ${Number(plant.currentWorkerCount)}/${Number(plant.requiredWorkerCount)}</span>
                </span>
                <span class="tabular-nums" style="${load > MAX_LINE_LOAD_PERCENT ? 'color:var(--bad)' : ''}">%${load.toLocaleString('tr-TR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}</span>
                <span class="meter"><i style="--w:${Math.min(100, load)}%;--c:${loadColour(load)}"></i></span>
            </a>`;
    }));
}

// Live cargo flights from the radar feed; company flights are listed with their plants.
let cargoListHtml = '';

// Lists up to 20 non-company flights; rebuilds only when the markup changes.
function renderCargoFlights(radar) {
    const list = document.getElementById('overview-flights');
    const flights = (radar.aircraft || []).filter(a => !a.isCompanyFleet).slice(0, 20);
    // The dot pulses only while there really are live flights.
    document.getElementById('flights-live').dataset.status = flights.length > 0 ? 'connected' : 'off';
    const html = flights.length === 0
        ? `<div class="px-5 pb-5 text-[13px] muted">${escapeHtml(radar.flightDataSource || 'Şu an kargo uçuşu görünmüyor.')}</div>`
        : flights.map(a => {
            const altitude = Number(a.altitudeMeters) > 0 ? `${Number(a.altitudeMeters).toLocaleString('tr-TR')} m` : '—';
            const type = a.aircraftType ? ` · ${a.aircraftType}` : '';
            return `
                <button type="button" class="row flight" onclick="openVehicleDetailModal('air', ${escapeAttrArg(a.callsign)})">
                    <span class="font-mono text-xs">${escapeHtml(a.callsign)}</span>
                    <span class="sub truncate">${escapeHtml(`${a.operatorName || ''}${type}`)}</span>
                    <span class="font-mono text-xs tabular-nums">${altitude}</span>
                </button>`;
        }).join('');
    if (html === cargoListHtml) return;
    cargoListHtml = html;
    // Keep keyboard focus on the same row across the rebuild.
    const focused = list.contains(document.activeElement) ? document.activeElement.getAttribute('onclick') : null;
    list.innerHTML = html;
    findByHandler(focused, list)?.focus({ preventScroll: true });
}
