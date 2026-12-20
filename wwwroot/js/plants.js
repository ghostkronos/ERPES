// Plants page (totals, then all plants grouped by condition) and threshold checks.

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
    if (plantGaps(plant.id)?.length > 0) return ['Pozisyon açığı', 'warning'];
    return ['Dengeli', 'success'];
}

// Stock under the critical days or under its safety level.
const lowStockItems = (plant) => (plant.inventoryItems || []).filter(i => i.dailyConsumptionRate > 0 &&
    (i.timeToSurviveDays < CRITICAL_STOCK_DAYS || i.quantity < i.safetyStockThreshold));

// Shipments and workers on their way to a plant, as text lines.
function arrivalsFor(plantId) {
    const moving = (orders) => (orders || []).filter(o => o.status === 'InTransit' && o.toPlantId === plantId);
    return [
        ...moving(currentState?.materialTransfers).map(m =>
            `${formatNumber(m.quantity)} ${m.unit} ${m.materialName} (varış ${formatAssignmentTime(m.arrivesAt)})`),
        ...moving(currentState?.workerTransfers).map(w =>
            `${w.worker?.fullName || 'Personel'} (varış ${formatAssignmentTime(w.arrivesAt)})`)
    ];
}

const activePlantTab = (plantCode) => plantSubTabs[plantCode] || 'vehicles';

const PLANT_TABS = ['vehicles', 'workers', 'stock'];

// Shows the open plants and, on narrow screens, the chosen list of each.
function applyPlantView(container) {
    applyFolds(container, openPlants);
    container.querySelectorAll('.plant-cols').forEach(cols => {
        const tab = activePlantTab(cols.dataset.plant);
        cols.dataset.tab = tab;
        cols.previousElementSibling.style.setProperty('--i', PLANT_TABS.indexOf(tab));
        cols.previousElementSibling.querySelectorAll('button').forEach((button, i) =>
            button.setAttribute('aria-pressed', String(PLANT_TABS[i] === tab)));
    });
}

// Selects which list of a plant a narrow screen shows; wide screens show all three.
function switchPlantSubTab(plantCode, tabName) {
    plantSubTabs[plantCode] = tabName;
    applyPlantView(document.getElementById('plant-cards-container'));
}

// Opens or closes one plant.
function togglePlantCard(plantCode) {
    if (!openPlants.delete(plantCode)) openPlants.add(plantCode);
    applyFolds(document.getElementById('plant-cards-container'), openPlants);
}

// Opens a plant on the plants page and brings it into view.
function showPlant(plantCode) {
    openPlants.add(plantCode);
    navigateTo('tesisler');
    applyRoute(); // now instead of on the later hash event, so the row is laid out below
    renderPlantCards(currentState?.plants || []);
    const row = document.getElementById(`plant-${plantCode}`);
    row?.scrollIntoView({ block: 'start', behavior: 'instant' });
    row?.querySelector('button')?.focus({ preventScroll: true });
}

// Bars draw themselves when the page opens, not on every data refresh.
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

// Open posts per role as badges; nothing while the staffing is unknown or complete.
function gapBadges(plant) {
    const gaps = plantGaps(plant.id) || [];
    return gaps.length === 0 ? '' : `${gaps.map(g =>
        `<span class="badge badge-warning">${Number(g.need)} ${escapeHtml(g.role)} eksik</span>`).join('')}`;
}

// One plant: a row of aligned figures that unfolds into its fleet, staff and stock lists.
function plantRow(plant) {
    const code = plant.code;
    const load = Number(plant.activeCapacityPercent);
    const [label, tone] = plantCondition(plant);
    const gaps = plantGaps(plant.id);
    const posts = gaps?.reduce((total, g) => total + g.need, 0);
    const low = lowStockItems(plant);
    const shortest = (plant.inventoryItems || []).filter(i => i.dailyConsumptionRate > 0)
        .sort((a, b) => a.timeToSurviveDays - b.timeToSurviveDays)[0];
    const coming = arrivalsFor(plant.id).length;
    const fleet = getVehiclesForPlant(code);
    const plantWorkers = getWorkersForPlant(plant);
    // A travelling worker is not counted at any plant.
    const activeCount = plantWorkers.filter(w => w.currentPlantId === plant.id && w.status !== 'InTransit').length;

    const fact = (name, value, colour = '') => `
        <span class="plant-fact"><small>${name}</small><span style="${colour ? `color:${colour}` : ''}">${value}</span></span>`;
    const lists = [
        ['vehicles', 'Filo', fleet.total, fleetList(fleet)],
        ['workers', 'Personel', activeCount, workerList(plant, plantWorkers, activeCount)],
        ['stock', 'Stok', (plant.inventoryItems || []).length, stockList(plant)]
    ];
    const arg = escapeAttrArg(code);

    return `
        <article id="plant-${escapeHtml(code)}" class="fold-group plant-row" data-key="${escapeHtml(code)}">
            <button type="button" class="plant-head" data-fold-toggle onclick="togglePlantCard(${arg})">
                <span class="plant-title"><span class="block truncate">${escapeHtml(plant.city)}</span><small class="block truncate">${escapeHtml(plant.name)}</small></span>
                <span class="plant-badge"><span class="badge badge-${tone}">${label}</span></span>
                <span class="plant-load"><small>Hat yükü</small><span class="tabular-nums" style="${load > MAX_LINE_LOAD_PERCENT ? 'color:var(--bad)' : ''}">%${load.toLocaleString('tr-TR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}</span>
                    <span class="meter"><i style="--w:${Math.min(100, load)}%;--c:${loadColour(load)}"></i></span></span>
                ${fact('Kadro', `${activeCount} / ${Number(plant.requiredWorkerCount)}`)}
                ${fact('Pozisyon açığı', posts ?? '—', posts > 0 ? 'var(--warn)' : '')}
                ${fact('En kısa stok', shortest ? `${formatNumber(shortest.timeToSurviveDays)} gün` : '—', low.length ? 'var(--warn)' : '')}
                ${fact('Yolda', coming)}
                <i class="fa-solid fa-chevron-down chevron" aria-hidden="true"></i>
            </button>
            <div class="fold"><div><div class="plant-detail">
                <div class="plant-actions">
                    <div class="flex flex-wrap gap-1.5">${gapBadges(plant)}${low.map(i =>
                        `<span class="badge badge-warning">${escapeHtml(i.materialName)}: ${formatNumber(i.timeToSurviveDays)} gün</span>`).join('')}</div>
                    <div class="flex flex-wrap gap-2">
                        ${gaps?.length ? `<button type="button" data-needs="operator" onclick="planStaffFor(${Number(plant.id)}, ${escapeAttrArg(gaps[0].role)})" class="btn btn-secondary">Personel planla</button>` : ''}
                        ${low.length ? `<button type="button" data-needs="operator" onclick="planStockFor(${Number(plant.id)}, ${escapeAttrArg(low[0].materialCode)})" class="btn btn-secondary">Stok iste</button>` : ''}
                        <button type="button" onclick="showOnMap(${Number(plant.latitude)}, ${Number(plant.longitude)}, 9)" class="btn btn-secondary">Haritada göster</button>
                    </div>
                </div>
                ${assignmentBanner(plant)}
                <div class="seg even" style="--n:3">
                    <span class="seg-pill" aria-hidden="true"></span>
                    ${lists.map(([name, title, count]) => `<button type="button" onclick="switchPlantSubTab(${arg}, '${name}')">${title} (${count})</button>`).join('')}
                </div>
                <div class="plant-cols" data-plant="${escapeHtml(code)}">
                    ${lists.map(([name, title, count, content]) => `
                        <div data-list="${name}">
                            <h3 class="card-title">${title} <span class="muted tabular-nums">${count}</span></h3>
                            <div data-scroll-key="${escapeHtml(code)}:${name}" class="plant-list">${content}</div>
                        </div>`).join('')}
                </div>
            </div></div></div>
        </article>`;
}

const PLANT_GROUPS = [['critical', 'Acil müdahale'], ['warning', 'İzlenmeli'], ['success', 'Dengeli']];

// Totals of all plants, in the same strip as the overview page.
function renderPlantTotals(plants) {
    const sum = (pick) => plants.reduce((total, p) => total + Number(pick(p) || 0), 0);
    const average = plants.length ? sum(p => p.activeCapacityPercent) / plants.length : 0;
    const over = plants.filter(p => p.activeCapacityPercent > MAX_LINE_LOAD_PERCENT).length;
    const present = sum(p => p.currentWorkerCount);
    const required = sum(p => p.requiredWorkerCount);
    const known = plants.every(p => plantGaps(p.id) !== null);
    const posts = known ? sum(p => plantGaps(p.id).reduce((total, g) => total + g.need, 0)) : 0;
    const short = known ? plants.filter(p => plantGaps(p.id).length > 0).length : 0;
    const low = plants.flatMap(lowStockItems).length;
    const items = plants.flatMap(p => p.inventoryItems || []).length;
    renderKpis('plants-summary', [
        { label: 'Ortalama hat yükü', value: `%${formatNumber(average)}`, meter: average, meterColour: loadColour(average),
            left: over ? `${over} tesis sınırın üzerinde` : 'Tüm tesisler sınırın altında', right: `Sınır %${MAX_LINE_LOAD_PERCENT}` },
        { label: 'Toplam kadro', value: present, meter: required ? present / required * 100 : 0,
            left: `Gereken ${required}`, right: present >= required ? `+${present - required} fazla` : `${required - present} eksik` },
        { label: 'Pozisyon açığı', value: known ? posts : '—', colour: posts > 0 ? 'var(--warn)' : '',
            meter: known && required ? (required - posts) / required * 100 : 0, meterColour: posts > 0 ? 'var(--warn)' : 'var(--ok)',
            left: short ? `${short} tesiste` : 'Açık yok', right: known && required ? `Dolu %${formatNumber((required - posts) / required * 100)}` : '' },
        { label: 'Azalan stok', value: low, colour: low > 0 ? 'var(--warn)' : '',
            meter: items ? (items - low) / items * 100 : 0, meterColour: low > 0 ? 'var(--warn)' : 'var(--ok)',
            left: `${CRITICAL_STOCK_DAYS} gün veya emniyet altı`, right: `${items} kayıt` }
    ]);
}

// Renders the plants page. Unchanged rows stay in the page, so refreshes do not disturb it.
function renderPlantCards(plants) {
    const container = document.getElementById('plant-cards-container');
    if (!container) return;
    renderPlantTotals(plants);

    const scrolled = new Map([...container.querySelectorAll('[data-scroll-key]')].map(el => [el.dataset.scrollKey, el.scrollTop]));
    if (!container.querySelector('[data-group]')) {
        container.innerHTML = PLANT_GROUPS.map(([tone, title]) => `
            <section data-group="${tone}" class="surface-card plant-group">
                <div class="card-head"><h2 class="card-title"><span class="tone-dot" aria-hidden="true"></span>${title}</h2><span class="card-sub"></span></div>
                <div></div>
            </section>`).join('');
    }
    PLANT_GROUPS.forEach(([tone], i) => {
        const group = plants.filter(p => plantCondition(p)[1] === tone)
            .sort((a, b) => b.activeCapacityPercent - a.activeCapacityPercent);
        const section = container.children[i];
        section.classList.toggle('hidden', group.length === 0);
        section.querySelector('.card-sub').textContent = `${group.length} tesis`;
        syncList(section.lastElementChild, group.map(plantRow));
    });
    applyPlantView(container);
    container.querySelectorAll('[data-scroll-key]').forEach(el => {
        const top = scrolled.get(el.dataset.scrollKey);
        if (top && el.scrollTop !== top) el.scrollTop = top;
    });
}
