// Overview page: headline, indicators, expandable plant list, pending-recommendation badge.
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

    renderOverviewPlants();
}

// Opens one plant of the list and closes the others; pressing it again closes it.
function toggleOverviewPlant(code) {
    const open = !openOverviewPlants.has(code);
    openOverviewPlants.clear();
    if (open) openOverviewPlants.add(code);
    const list = document.getElementById('overview-plants');
    applyFolds(list, openOverviewPlants);
    if (!open) return;
    // Once unfolded, bring the whole plant into the visible part of the list.
    setTimeout(() => {
        const group = list.querySelector('.fold-group.open');
        if (group && group.offsetTop + group.offsetHeight > list.scrollTop + list.clientHeight) {
            list.scrollTo({ top: group.offsetTop, behavior: 'smooth' });
        }
    }, 380);
}

// Details under an opened row: open posts, low stock, arrivals and open alerts.
function overviewPlantDetail(plant) {
    const lines = (items) => items.map(text => `<span class="block">${escapeHtml(text)}</span>`).join('');
    const gaps = plantGaps(plant.id);
    const low = lowStockItems(plant);
    const alerts = (currentState?.activeAlerts || []).filter(a => !a.isResolved && a.targetPlantId === plant.id);
    const fleet = getVehiclesForPlant(plant.code);
    const coming = arrivalsFor(plant.id);
    const rows = [
        ['Pozisyon açığı', gaps === null ? 'Yükleniyor…'
            : gaps.length ? lines(gaps.map(g => `${g.need} ${g.role}`)) : 'Yok'],
        ['Azalan stok', low.length
            ? lines(low.map(i => `${i.materialName}: ${formatNumber(i.timeToSurviveDays)} gün`)) : 'Yok'],
        ['Yolda', coming.length ? lines(coming) : 'Bekleyen sevkiyat veya personel yok'],
        ['Filo', `${fleet.total} araç (${fleet.land.length} kara, ${fleet.air.length} hava, ${fleet.sea.length} deniz)`],
        ['Açık uyarı', alerts.length ? lines(alerts.map(a => cleanTitle(a.title))) : 'Yok']
    ];
    return `
        <div class="fold"><div><div class="row-detail">
            <dl>${rows.map(([label, value]) => `<div><dt>${label}</dt><dd>${value}</dd></div>`).join('')}</dl>
            <button type="button" onclick="showPlant(${escapeAttrArg(plant.code)})" class="text-sky-400 cursor-pointer mt-2">Tesis sayfasında aç</button>
        </div></div></div>`;
}

// One row per plant: city, status, crew and a load meter; pressing it shows the details.
function renderOverviewPlants() {
    syncList(document.getElementById('overview-plants'), (currentState?.plants || []).map(plant => {
        const load = Number(plant.activeCapacityPercent);
        const [label, tone] = plantCondition(plant);
        return `
            <div class="fold-group" data-key="${escapeHtml(plant.code)}">
                <button type="button" class="row" data-fold-toggle onclick="toggleOverviewPlant(${escapeAttrArg(plant.code)})">
                    <span class="min-w-0 truncate">${escapeHtml(plant.city)}
                        <span class="sub">· <span style="${CONDITION_COLOURS[tone] ? `color:${CONDITION_COLOURS[tone]}` : ''}">${label}</span> · Kadro ${Number(plant.currentWorkerCount)}/${Number(plant.requiredWorkerCount)}</span>
                    </span>
                    <span class="tabular-nums" style="${load > MAX_LINE_LOAD_PERCENT ? 'color:var(--bad)' : ''}">%${load.toLocaleString('tr-TR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} <i class="fa-solid fa-chevron-down chevron" aria-hidden="true"></i></span>
                    <span class="meter"><i style="--w:${Math.min(100, load)}%;--c:${loadColour(load)}"></i></span>
                </button>
                ${overviewPlantDetail(plant)}
            </div>`;
    }));
    applyFolds(document.getElementById('overview-plants'), openOverviewPlants);
}
