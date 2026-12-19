// Plant cards and threshold checks.

// Turkish warnings for plants over the line-load limit and stock items under the critical days.
function getThresholdBreaches(plants) {
    const formatTr = (n) => Number(n).toLocaleString('tr-TR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
    return (plants || []).flatMap(plant => {
        const city = (plant.city || plant.name || '').split(' ')[0];
        const breaches = [];
        if (plant.activeCapacityPercent > MAX_LINE_LOAD_PERCENT) {
            breaches.push(`${city}: hat yükü %${formatTr(plant.activeCapacityPercent)} (sınır %${MAX_LINE_LOAD_PERCENT})`);
        }
        (plant.inventoryItems || [])
            .filter(item => item.timeToSurviveDays < CRITICAL_STOCK_DAYS)
            .forEach(item => breaches.push(
                `${city}: ${item.materialName} stoğu ${formatTr(item.timeToSurviveDays)} gün (eşik ${formatTr(CRITICAL_STOCK_DAYS)})`));
        return breaches;
    });
}

const loadColour = (load) =>
    (load > MAX_LINE_LOAD_PERCENT ? 'var(--bad)' : load > 85 ? 'var(--warn)' : 'var(--accent)');
const CONDITION_COLOURS = { critical: 'var(--bad)', warning: 'var(--warn)' };

// Label and tone of a plant: its open alerts first, then the same thresholds that colour its bar.
function plantCondition(plant) {
    const load = Number(plant.activeCapacityPercent);
    if (plant.status === 'Critical') return ['Kritik risk', 'critical'];
    if (load > MAX_LINE_LOAD_PERCENT) return ['Aşırı yük', 'critical'];
    if (plant.status === 'Warning') return ['Uyarı', 'warning'];
    if (getThresholdBreaches([plant]).length > 0) return ['Stok azalıyor', 'warning'];
    if (load > 85) return ['Yoğun', 'warning'];
    return ['Dengeli', 'success'];
}

// Phones open a card's list on demand; wider screens always show one.
const narrowPlants = window.matchMedia('(max-width: 640px)');
const activePlantTab = (plantCode) => plantSubTabs[plantCode] || (narrowPlants.matches ? null : 'vehicles');
narrowPlants.addEventListener('change', () => {
    if (currentState?.plants) renderPlantCards(currentState.plants);
});

const PLANT_TABS = ['vehicles', 'workers', 'stock'];
let plantTabMove = null; // the tab a card just left, so its highlight can slide
let plantCardsHtml = '';

// Selects a card's tab; remembers the previous one so the highlight can slide.
// On phones a second press on the open tab closes its list.
function switchPlantSubTab(plantCode, tabName) {
    const previous = activePlantTab(plantCode);
    plantTabMove = previous ? { plantCode, from: PLANT_TABS.indexOf(previous) } : null;
    if (narrowPlants.matches && previous === tabName) delete plantSubTabs[plantCode];
    else plantSubTabs[plantCode] = tabName;
    if (currentState && currentState.plants) {
        renderPlantCards(currentState.plants);
    }
    plantTabMove = null;
}

// Gauges and bars draw themselves when the page opens, not on every data refresh.
function animatePlantCards() {
    const container = document.getElementById('plant-cards-container');
    container.classList.add('animate');
    setTimeout(() => container.classList.remove('animate'), 1700);
}

// Radar units serving the plant: land by source or target, sea and air by target.
function getVehiclesForPlant(plantCode) {
    const land = (currentRadar?.landVehicles || []).filter(v => v.targetPlantCode === plantCode || v.sourcePlantCode === plantCode);
    const sea = (currentRadar?.vessels || []).filter(v => v.targetPlantCode === plantCode);
    const air = (currentRadar?.aircraft || []).filter(a => a.targetPlantCode === plantCode);
    return { land, sea, air, total: land.length + sea.length + air.length };
}

// Workers whose current or home plant is this one.
function getWorkersForPlant(plant) {
    const allWorkers = currentState?.mobileWorkers || workforceData?.workers || [];
    return allWorkers.filter(w => w.currentPlantId === plant.id || w.homePlantId === plant.id);
}

// One transport row. `type` selects the detail dialog; all texts arrive unescaped.
function vehicleRow(type, code, icon, colour, title, cargo, eta, alert) {
    return `
        <div role="button" tabindex="0" onclick="openVehicleDetailModal('${type}', ${escapeAttrArg(code)})" class="line-item">
            <span class="line-icon" style="--c:${alert ? 'var(--bad)' : colour}"><i class="fa-solid ${icon}" aria-hidden="true"></i></span>
            <span class="min-w-0 flex-1">
                <span class="block truncate">${escapeHtml(title)}</span>
                <span class="block text-xs muted truncate" title="${escapeHtml(cargo)}">${escapeHtml(cargo)}</span>
            </span>
            <span class="text-[11px] font-mono shrink-0 max-w-[45%] text-right leading-snug ${alert ? 'text-rose-400' : 'muted'}">${escapeHtml(eta)}</span>
        </div>`;
}

// Fleet tab: land, air and sea rows plus a count line.
function fleetList(fleet) {
    const land = fleet.land.map(v => vehicleRow('land', v.vehicleCode,
        isShuttleUnit(v) ? 'fa-van-shuttle' : 'fa-truck-fast', 'var(--ok)',
        `${v.plateNumber} · ${v.vehicleType}`, `${v.cargoDescription} (${v.quantityText})`, v.eta, isAffectedUnit(v)));
    const air = fleet.air.map(a => vehicleRow('air', a.callsign, 'fa-plane-up', 'var(--air)',
        a.callsign, a.cargoType, a.eta, isAffectedUnit(a)));
    const sea = fleet.sea.map(v => vehicleRow('sea', v.mmsi, 'fa-ship', 'var(--sea)',
        v.vesselName, v.cargoManifest, v.eta, isAffectedUnit(v)));
    return `
        <div class="text-[11px] muted flex flex-wrap justify-between gap-x-3 pb-1">
            <span>Ayrıntı için araca tıklayın</span>
            <span class="font-mono">${fleet.land.length} Kara · ${fleet.air.length} Hava · ${fleet.sea.length} Deniz</span>
        </div>
        ${[...land, ...air, ...sea].join('')}`;
}

// Workers tab: status tag and action per worker, those transferred in listed first.
function workerList(plant, plantWorkers, activeCount) {
    const sorted = [...plantWorkers].sort((a, b) => {
        const aIn = a.homePlantId !== a.currentPlantId && a.currentPlantId === plant.id ? 1 : 0;
        const bIn = b.homePlantId !== b.currentPlantId && b.currentPlantId === plant.id ? 1 : 0;
        return bIn - aIn;
    });

    const rows = sorted.map(w => {
        const isRotational = w.isMobilityAccepted;
        const isTransferredHere = w.homePlantId !== w.currentPlantId && w.currentPlantId === plant.id;
        const isDispatchedAway = w.homePlantId === plant.id && w.currentPlantId !== plant.id;
        const availability = workerAvailability(w);
        const isBusy = availability.state === 'travelling' || availability.state === 'onsite';

        const statusTag = availability.state === 'travelling'
            ? `<span class="badge badge-info">${escapeHtml(availability.order ? `${routeText(availability.order)} · ` : '')}${escapeHtml(availability.text)}</span>`
            : availability.state === 'resting'
            ? `<span class="badge badge-warning">${escapeHtml(availability.text)}</span>`
            : isDispatchedAway
            ? `<span class="badge" style="--c:var(--staff)">${escapeHtml(w.currentPlant?.city || 'Diğer tesis')} tesisine transfer</span>`
            : isTransferredHere
            ? `<span class="badge badge-info">${escapeHtml(w.homePlant?.city || 'Diğer tesis')} tesisinden görevde</span>`
            : isRotational
            ? `<span class="badge badge-success">Rotasyona uygun (€${Number(w.mobilityAllowanceRate)}/gün)</span>`
            : '<span class="badge">Sabit kadro</span>';

        const action = isBusy
            ? recallButton(availability.order)
            : availability.state === 'resting'
            ? ''
            : isRotational
            ? `<button data-needs="operator" onclick="openDispatchModal(${Number(w.id)})" class="btn btn-secondary shrink-0">Görevlendir</button>`
            : `<button onclick="attemptLockedWorkerDispatch(${escapeAttrArg(w.fullName)})" class="text-[11px] muted shrink-0 cursor-not-allowed">
                    <i class="fa-solid fa-lock" aria-hidden="true"></i> Sabit
               </button>`;

        return `
            <div class="line-item ${isDispatchedAway ? 'opacity-70' : ''}">
                <div class="min-w-0">
                    <div class="flex items-center gap-2">
                        <span class="truncate">${escapeHtml(w.fullName)}</span>
                        <span class="text-[11px] font-mono muted">${Number(w.skillScore)}/100</span>
                    </div>
                    <div class="text-xs muted mt-0.5">${escapeHtml(w.roleOrSkill)}</div>
                    <div class="mt-1.5">${statusTag}</div>
                    ${availability.state === 'onsite' ? `<div class="text-xs muted mt-1">${escapeHtml(availability.text)}</div>` : ''}
                </div>
                ${action}
            </div>`;
    }).join('');

    return `
        <div class="flex flex-wrap justify-between gap-x-3 text-[11px] muted pb-1">
            <span>Aktif görev yapan: <strong>${activeCount} uzman</strong></span>
            <span>Hedef kadro: ${Number(plant.requiredWorkerCount)}</span>
        </div>
        ${rows}`;
}

// Stock tab: one meter per inventory item.
function stockList(plant) {
    const items = (plant.inventoryItems || []).map(item => {
        const critical = item.timeToSurviveDays < CRITICAL_STOCK_DAYS;
        // The bar is full at two weeks of stock.
        const width = Math.min(100, item.timeToSurviveDays / 14 * 100);
        return `
            <div class="line-item">
                <div class="min-w-0 flex-1">
                    <div class="flex justify-between gap-3">
                        <span class="truncate">${escapeHtml(item.materialName)}</span>
                        <span class="tabular-nums shrink-0 ${critical ? 'text-amber-400' : ''}">${item.dailyConsumptionRate > 0 ? `${formatNumber(item.timeToSurviveDays)} gün` : 'tüketim yok'}</span>
                    </div>
                    <div class="flex justify-between gap-3 text-[11px] muted font-mono mt-0.5">
                        <span class="truncate">${escapeHtml(item.materialCode)} · ${formatNumber(item.dailyConsumptionRate)} ${escapeHtml(item.unit)}/gün</span>
                        <span class="shrink-0">${Number(item.quantity).toLocaleString('tr-TR')} ${escapeHtml(item.unit)} · eşik ${formatNumber(item.safetyStockThreshold)}</span>
                    </div>
                    <div class="meter"><i style="--w:${width}%;--c:${critical ? 'var(--warn)' : 'var(--ink-3)'}"></i></div>
                </div>
            </div>`;
    }).join('');
    return `<div class="text-[11px] muted pb-1">Emniyet stokları</div>${items}`;
}

// Incoming, proposed and outgoing assignments for the plant, if any.
function assignmentBanner(plant) {
    const transfers = currentState?.workerTransfers || [];
    const incoming = transfers.filter(t => t.toPlantId === plant.id && OPEN_ASSIGNMENT_STATUSES.includes(t.status));
    const outgoing = transfers.filter(t => t.fromPlantId === plant.id && OPEN_ASSIGNMENT_STATUSES.includes(t.status));
    const proposed = transfers.filter(t => t.toPlantId === plant.id && t.status === 'Proposed');
    if (incoming.length + outgoing.length + proposed.length === 0) return '';

    const row = (icon, colour, transfer, text, action = '') => `
        <div class="line-item">
            <span class="line-icon" style="--c:${colour}"><i class="fa-solid ${icon}" aria-hidden="true"></i></span>
            <span class="min-w-0 flex-1">
                <span class="block truncate">${escapeHtml(transfer.worker?.fullName || 'Uzman')}</span>
                <span class="block text-xs muted truncate">${escapeHtml(text)}</span>
            </span>
            ${action}
        </div>`;

    return `
        <div class="assignments">
            <div class="eyebrow">Görevlendirmeler</div>
            ${incoming.map(t => row('fa-van-shuttle', 'var(--accent)', t,
                `${t.fromPlant?.city || 'Diğer tesis'} tesisinden ${t.status === 'InTransit' ? 'yolda' : 'görevde'}`,
                recallButton(t))).join('')}
            ${proposed.map(t => row('fa-user-clock', 'var(--warn)', t, `${t.fromPlant?.city || 'Diğer tesis'} tesisinden öneriliyor`,
                `<button data-needs="operator" onclick="approveWorkerTransfer(${Number(t.id)})" class="btn btn-primary shrink-0">Onayla</button>`)).join('')}
            ${outgoing.map(t => row('fa-route', 'var(--staff)', t,
                `${t.toPlant?.city || 'Diğer tesis'} tesisine ${t.status === 'InTransit' ? 'yolda' : 'görevde'}`)).join('')}
        </div>`;
}

// Markup of one plant card: header, gauge, facts, assignments, tab bar and list.
function plantCard(plant) {
    const plantCode = plant.code;
    const activeTab = activePlantTab(plantCode);
    const tabIndex = PLANT_TABS.indexOf(activeTab);
    const moved = plantTabMove?.plantCode === plantCode;

    const [statusLabel, statusTone] = plantCondition(plant);

    const load = Number(plant.activeCapacityPercent);

    const fleet = getVehiclesForPlant(plantCode);
    const plantWorkers = getWorkersForPlant(plant);
    // A travelling worker is not counted at any plant.
    const activeCount = plantWorkers.filter(w => w.currentPlantId === plant.id && w.status !== 'InTransit').length;
    const surplus = activeCount - plant.requiredWorkerCount;
    const stockCount = (plant.inventoryItems || []).length;

    const support = surplus > 0 ? ['text-emerald-400', `+${surplus} verebilir`]
        : surplus < 0 ? ['text-rose-400', `${-surplus} kişi eksik`]
        : ['', 'Vardiya dengede'];

    const content = !activeTab ? ''
        : activeTab === 'vehicles' ? fleetList(fleet)
        : activeTab === 'workers' ? workerList(plant, plantWorkers, activeCount)
        : stockList(plant);

    const tab = (name, label) => `
        <button type="button" aria-pressed="${activeTab === name}" onclick="switchPlantSubTab(${escapeAttrArg(plantCode)}, '${name}')">${label}</button>`;

    return `
        <article class="surface-card plant">
            <div class="flex items-start justify-between gap-2">
                <div role="button" tabindex="0" title="Haritada göster" onclick="showOnMap(${Number(plant.latitude)}, ${Number(plant.longitude)}, 9)" class="cursor-pointer min-w-0">
                    <span class="eyebrow">${escapeHtml(plant.city)}</span>
                    <h3 class="plant-name">${escapeHtml(plant.name)}</h3>
                </div>
                <span class="badge badge-${statusTone}">${statusLabel}</span>
            </div>

            <div class="plant-figures">
                <div class="gauge" style="--c:${loadColour(load)};--o:${(339 - 339 * Math.min(100, load) / 100).toFixed(1)}">
                    <svg viewBox="0 0 120 120" aria-hidden="true"><circle class="track" cx="60" cy="60" r="54"/><circle class="value" cx="60" cy="60" r="54"/></svg>
                    <div><b>%${load.toLocaleString('tr-TR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}</b><small>hat yükü</small></div>
                </div>
                <div class="facts">
                    <div><span class="muted">Kadro</span><span class="tabular-nums">${activeCount} / ${Number(plant.requiredWorkerCount)}</span></div>
                    <div><span class="muted">Destek</span><span class="${support[0]}">${support[1]}</span></div>
                    <div><span class="muted">Taşıma</span><span class="tabular-nums">${fleet.total} araç</span></div>
                </div>
            </div>

            ${assignmentBanner(plant)}

            <div class="seg even ${moved ? 'moved' : ''} ${activeTab ? '' : 'closed'}" style="--n:3;--i:${tabIndex};--from:${moved ? plantTabMove.from : tabIndex}">
                <span class="seg-pill" aria-hidden="true"></span>
                ${tab('vehicles', `Filo (${fleet.total})`)}
                ${tab('workers', `Personel (${activeCount})`)}
                ${tab('stock', `Stok (${stockCount})`)}
            </div>

            ${activeTab ? `<div data-scroll-key="${escapeHtml(plantCode)}:${activeTab}" class="plant-list">${content}</div>` : ''}
        </article>`;
}

// Renders all plant cards, keeping scroll positions and focus.
function renderPlantCards(plants) {
    const container = document.getElementById('plant-cards-container');
    if (!container) return;

    // The radar refresh calls this often: rebuild only when something visible changed.
    const html = plants.map(plantCard).join('');
    if (html === plantCardsHtml) return;
    plantCardsHtml = html;

    // Remember where each list was scrolled and which control had the focus.
    const scrollPositions = new Map(
        [...container.querySelectorAll('[data-scroll-key]')].map(el => [el.dataset.scrollKey, el.scrollTop]));
    const focusedHandler = container.contains(document.activeElement)
        ? document.activeElement.getAttribute('onclick')
        : null;

    container.innerHTML = html;

    container.querySelectorAll('[data-scroll-key]').forEach(el => {
        el.scrollTop = scrollPositions.get(el.dataset.scrollKey) || 0;
    });
    findByHandler(focusedHandler, container)?.focus({ preventScroll: true });
}
