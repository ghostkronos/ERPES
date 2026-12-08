// Leaflet map: layers, plant routes, markers.

// ==========================================
// 2. HARİTA VE FİLO KATMANLARI
// ==========================================
function initMap() {
    map = L.map('map', { zoomControl: false }).setView([39.75, 28.25], 7);
    // Tile providers must be credited; the library credit is not needed.
    map.attributionControl.setPrefix(false);
    L.control.zoom({ position: 'bottomleft' }).addTo(map);

    const esri = (name) => L.layerGroup(['Base', 'Reference'].map(kind => L.tileLayer(
        `https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/${name}_${kind}/MapServer/tile/{z}/{y}/{x}`,
        { maxZoom: 16, attribution: 'Harita © Esri' })));
    mapBases = {
        light: esri('World_Light_Gray'),
        dark: esri('World_Dark_Gray'),
        road: L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
            maxZoom: 19,
            className: 'road-tiles',
            attribution: '© OpenStreetMap katkıcıları'
        })
    };
    applyMapBase();
    document.querySelectorAll('[data-map-icon]').forEach(el => { el.innerHTML = mapSvg(el.dataset.mapIcon); });

    // The wheel scrolls the page; zooming needs Ctrl/Cmd (trackpad pinch also sends ctrlKey).
    // Capture on the parent so the handler is toggled before Leaflet sees the event.
    map.scrollWheelZoom.disable();
    map.getContainer().parentElement.addEventListener('wheel', (e) => {
        if (e.ctrlKey || e.metaKey) {
            map.scrollWheelZoom.enable();
        } else {
            map.scrollWheelZoom.disable();
        }
    }, { capture: true, passive: true });

    routeLayerGroup = L.layerGroup().addTo(map);
    plantLayerGroup = L.layerGroup().addTo(map);
    landLayerGroup = L.layerGroup().addTo(map);
    vesselLayerGroup = L.layerGroup().addTo(map);
    aircraftLayerGroup = L.layerGroup().addTo(map);
    trafficLayerGroup = L.layerGroup().addTo(map);

    // Ensure full map tile canvas renders without any dark bottom strip on flex/grid resize
    [100, 350, 800, 1500].forEach(delay => {
        setTimeout(() => {
            if (map) map.invalidateSize();
        }, delay);
    });
    // The map card also changes height with the side column and the page layout.
    new ResizeObserver(() => map.invalidateSize()).observe(map.getContainer());
    map.on('popupopen', centrePopup);
}

// Limits a popup to the map height and moves the map so the popup sits in the middle.
function centrePopup({ popup }) {
    popup.options.maxHeight = Math.max(140, map.getSize().y - 90);
    popup.update();
    const point = map.project(popup.getLatLng());
    point.y -= popup.getElement().offsetHeight / 2;
    map.panTo(map.unproject(point), { duration: 0.4 });
}

// "Sade" follows the page theme, "Karayolu" shows the detailed road map.
let mapBases = null;
let activeMapBase = 'plain';

function applyMapBase() {
    if (!map || !mapBases) return;
    const dark = document.documentElement.dataset.theme === 'dark';
    const wanted = activeMapBase === 'road' ? 'road' : dark ? 'dark' : 'light';
    Object.entries(mapBases).forEach(([name, layer]) => {
        if (name === wanted) layer.addTo(map);
        else map.removeLayer(layer);
    });
}

function setMapBase(name) {
    activeMapBase = name;
    document.querySelectorAll('[data-base]').forEach(button => {
        button.setAttribute('aria-pressed', String(button.dataset.base === name));
    });
    applyMapBase();
}

// The highlight slides under the selected filter.
function moveMapSegment() {
    const segment = document.getElementById('map-seg');
    const active = segment?.querySelector('[aria-pressed="true"]');
    if (!active || active.offsetWidth === 0) return;
    const pill = segment.querySelector('.seg-pill');
    pill.style.left = `${active.offsetLeft}px`;
    pill.style.width = `${active.offsetWidth}px`;
}

function setMapFilter(filter) {
    activeRadarFilter = filter;
    ['all', 'plants', 'land', 'vessels', 'aircraft'].forEach(f => {
        document.getElementById(`filter-btn-${f}`)?.setAttribute('aria-pressed', String(f === filter));
    });
    moveMapSegment();

    if (!map) return;

    if (routeLayerGroup) map.removeLayer(routeLayerGroup);
    if (plantLayerGroup) map.removeLayer(plantLayerGroup);
    if (landLayerGroup) map.removeLayer(landLayerGroup);
    if (vesselLayerGroup) map.removeLayer(vesselLayerGroup);
    if (aircraftLayerGroup) map.removeLayer(aircraftLayerGroup);

    if ((filter === 'all' || filter === 'land') && routeLayerGroup) routeLayerGroup.addTo(map);
    if ((filter === 'all' || filter === 'plants') && plantLayerGroup) plantLayerGroup.addTo(map);
    if ((filter === 'all' || filter === 'land') && landLayerGroup) landLayerGroup.addTo(map);
    if ((filter === 'all' || filter === 'vessels') && vesselLayerGroup) vesselLayerGroup.addTo(map);
    if ((filter === 'all' || filter === 'aircraft') && aircraftLayerGroup) aircraftLayerGroup.addTo(map);
    applyTrafficVisibility();
}

function applyTrafficVisibility() {
    if (!map || !trafficLayerGroup) return;
    const visible = showAirTraffic && (activeRadarFilter === 'all' || activeRadarFilter === 'aircraft');
    if (visible) trafficLayerGroup.addTo(map);
    else map.removeLayer(trafficLayerGroup);
}

function toggleAirTraffic() {
    showAirTraffic = !showAirTraffic;
    document.getElementById('traffic-toggle').setAttribute('aria-pressed', String(showAirTraffic));
    applyTrafficVisibility();
}

// Focus requested while the map was on a hidden page; applied when it becomes visible.
let pendingMapFocus = null;

function isMapVisible() {
    return Boolean(map && map.getContainer().offsetParent !== null);
}

// Passive focus (after an event): never leaves the current page.
function focusMapOn(lat, lng, zoom = 9) {
    if (!map) return;
    // Leaflet cannot animate a zero-sized (hidden) map.
    if (!isMapVisible()) {
        pendingMapFocus = [lat, lng, zoom];
        return;
    }
    map.flyTo([lat, lng], zoom, { duration: 1.0 });
}

function applyPendingFocus() {
    if (!pendingMapFocus || !isMapVisible()) return;
    const [lat, lng, zoom] = pendingMapFocus;
    pendingMapFocus = null;
    map.setView([lat, lng], zoom);
}

// Explicit "show me" click: opens the map page if the map is not on screen.
function showOnMap(lat, lng, zoom = 9) {
    if (isMapVisible()) {
        focusMapOn(lat, lng, zoom);
        return;
    }
    pendingMapFocus = [lat, lng, zoom];
    navigateTo('harita');
}

// ==========================================
// 3. TESİS ARASI GERÇEK ROTA HESAPLAYICI (İZMİR, BURSA, KOCAELİ)
// ==========================================
function resolvePlantKey(plantObj, fallbackId) {
    if (plantObj) {
        const code = (plantObj.code || '').toUpperCase();
        const city = (plantObj.city || '').toLocaleLowerCase('tr-TR');
        const name = (plantObj.name || '').toLocaleLowerCase('tr-TR');
        if (code === 'PLANT-C' || city.includes('izmir') || name.includes('izmir')) return 'PLANT-C';
        if (code === 'PLANT-B' || city.includes('bursa') || name.includes('bursa')) return 'PLANT-B';
        if (code === 'PLANT-A' || city.includes('kocaeli') || name.includes('kocaeli')) return 'PLANT-A';
    }
    if (currentState && currentState.plants && fallbackId) {
        const found = currentState.plants.find(p => p.id === fallbackId);
        if (found) return resolvePlantKey(found, null);
    }
    if (fallbackId === 3) return 'PLANT-C';
    if (fallbackId === 2) return 'PLANT-B';
    return 'PLANT-A';
}

function resolvePlantCity(plantObj, fallbackId) {
    if (plantObj?.city) return plantObj.city;
    const key = resolvePlantKey(plantObj, fallbackId);
    if (key === 'PLANT-C') return 'İzmir (Çiğli)';
    if (key === 'PLANT-B') return 'Bursa (Nilüfer)';
    return 'Kocaeli (Gebze)';
}

function getPlantRouteWaypoints(fromPlant, toPlant, fromPlantId, toPlantId) {
    const fromKey = resolvePlantKey(fromPlant, fromPlantId);
    const toKey = resolvePlantKey(toPlant, toPlantId);

    // İzmir (PLANT-C) -> Kocaeli (PLANT-A) O-5 Highway Corridor
    const izmirToKocaeli = [
        [38.5020, 27.0250], // İzmir Çiğli (Tesis C)
        [38.6500, 27.3800], // Manisa
        [39.1200, 27.7200], // Akhisar / Soma
        [39.6484, 27.8826], // Balıkesir
        [40.0200, 28.2200], // Susurluk
        [40.1800, 28.6000], // Karacabey
        [40.2500, 29.0600], // Bursa Kuzey
        [40.4800, 29.2500], // Orhangazi / Gemlik
        [40.6800, 29.4600], // Osmangazi Köprüsü
        [40.8028, 29.4307]  // Kocaeli Gebze (Tesis A)
    ];

    // İzmir (PLANT-C) -> Bursa (PLANT-B)
    const izmirToBursa = [
        [38.5020, 27.0250], // İzmir Çiğli (Tesis C)
        [38.6500, 27.3800], // Manisa
        [39.1200, 27.7200], // Akhisar
        [39.6484, 27.8826], // Balıkesir
        [40.0200, 28.2200], // Susurluk
        [40.1800, 28.6000], // Karacabey
        [40.2110, 28.9320]  // Bursa Nilüfer (Tesis B)
    ];

    // Bursa (PLANT-B) -> Kocaeli (PLANT-A)
    const bursaToKocaeli = [
        [40.2110, 28.9320], // Bursa Nilüfer (Tesis B)
        [40.4300, 29.1500], // Gemlik
        [40.6800, 29.4600], // Osmangazi Köprüsü
        [40.8028, 29.4307]  // Kocaeli Gebze (Tesis A)
    ];

    if (fromKey === 'PLANT-C' && toKey === 'PLANT-A') return izmirToKocaeli;
    if (fromKey === 'PLANT-A' && toKey === 'PLANT-C') return [...izmirToKocaeli].reverse();

    if (fromKey === 'PLANT-C' && toKey === 'PLANT-B') return izmirToBursa;
    if (fromKey === 'PLANT-B' && toKey === 'PLANT-C') return [...izmirToBursa].reverse();

    if (fromKey === 'PLANT-B' && toKey === 'PLANT-A') return bursaToKocaeli;
    if (fromKey === 'PLANT-A' && toKey === 'PLANT-B') return [...bursaToKocaeli].reverse();

    return bursaToKocaeli;
}

// ==========================================
// 4. HARİTA ÜZERİNDE TESİS, ARAÇ VE ROTA ÇİZİMİ
// ==========================================
// Thin-line icon set shared by the markers and the legend (24 px grid).
const MAP_ICONS = {
    plant: '<path d="M3 21V10l6 4v-4l6 4V4h6v17z"/><path d="M7 18h2M12 18h2M17 18h1"/>',
    truck: '<path d="M2 6h12v10H2zM14 10h4l3 3v3h-7z"/><circle cx="6" cy="17.5" r="1.8"/><circle cx="17" cy="17.5" r="1.8"/>',
    van: '<path d="M3 17V7h12l5 5v5z"/><path d="M8 7v5h12M13 7v5"/><circle cx="7" cy="17.5" r="1.8"/><circle cx="16" cy="17.5" r="1.8"/>',
    ship: '<path d="M3 14h18l-2.5 5h-13z"/><path d="M6 14v-4h12v4M10 10V6h4v4"/>',
    plane: '<path class="solid" d="M12 2c.8 0 1.4.8 1.4 2v5l8 4.6v2l-8-2.4v4.6l2.4 1.8V21l-3.8-1-3.8 1v-1.4l2.4-1.8v-4.6l-8 2.4v-2l8-4.6V4c0-1.2.6-2 1.4-2z"/>'
};

function mapSvg(kind) {
    return `<svg viewBox="0 0 24 24" aria-hidden="true">${MAP_ICONS[kind]}</svg>`;
}

// Round vehicle marker. `label` is trusted markup: callers escape the text inside it.
function unitIcon(kind, colour, state = '', label = '') {
    return L.divIcon({
        className: '',
        html: `<div class="unit ${state}" style="--c:${colour}">${mapSvg(kind)}</div>${label}`,
        iconSize: [24, 24],
        iconAnchor: [12, 12]
    });
}
function renderPlantMarkers(plants) {
    if (!plantLayerGroup) return;
    plantLayerGroup.clearLayers();
    plantMarkers = {};

    plants.forEach(plant => {
        const isCrit = plant.status === 'Critical';
        const colour = isCrit ? 'var(--bad)' : plant.status === 'Warning' ? 'var(--warn)' : 'var(--accent)';
        const shortCity = (plant.city || '').split(' ')[0];

        const icon = L.divIcon({
            className: '',
            html: `<div class="pin ${isCrit ? 'alert' : ''}" style="--c:${colour}"><b>${mapSvg('plant')}</b>
                    <span>${escapeHtml(shortCity)} · %${plant.activeCapacityPercent.toFixed(0)}</span></div>`,
            iconSize: [22, 22],
            iconAnchor: [11, 11]
        });

        const marker = L.marker([plant.latitude, plant.longitude], { icon, zIndexOffset: 500 }).addTo(plantLayerGroup);

        const invList = (plant.inventoryItems || []).map(i =>
            `<div class="flex justify-between gap-3 py-1 border-b border-white/[0.06] text-xs">
                <span class="text-zinc-300">${escapeHtml(i.materialName)}</span>
                <span class="font-mono font-semibold ${i.timeToSurviveDays < CRITICAL_STOCK_DAYS ? 'text-rose-400' : 'text-emerald-400'}">${i.quantity} ${escapeHtml(i.unit)} (${i.timeToSurviveDays}g)</span>
             </div>`
        ).join('');

        marker.bindPopup(`
            <div>
                <div class="flex items-center justify-between border-b border-white/[0.08] pb-1.5 mb-2">
                    <span class="font-semibold text-white text-[13px]">${escapeHtml(plant.name)}</span>
                </div>
                <div class="grid grid-cols-2 gap-2 mb-2 text-xs">
                    <div class="bg-zinc-900 p-1.5 rounded-md border border-white/[0.06]">
                        <div class="text-zinc-400 text-[11px]">Üretim Yükü</div>
                        <div class="font-semibold font-mono text-white">%${plant.activeCapacityPercent.toFixed(1)}</div>
                    </div>
                    <div class="bg-zinc-900 p-1.5 rounded-md border border-white/[0.06]">
                        <div class="text-zinc-400 text-[11px]">Personel Kadrosu</div>
                        <div class="font-semibold font-mono text-white">${plant.currentWorkerCount}/${plant.requiredWorkerCount} Kişi</div>
                    </div>
                </div>
                <div class="text-[11px] uppercase font-semibold text-zinc-400 mb-1">Emniyet Stok Durumu</div>
                ${invList}
            </div>
        `, { autoPan: false, minWidth: 240, maxWidth: 280 });

        plantMarkers[plant.id] = marker;
    });
}

function renderRadarOnMap(radar) {
    if (!radar || !vesselLayerGroup || !aircraftLayerGroup || !landLayerGroup) return;

    const hasActiveAnimatedMat = (currentState?.materialTransfers || []).some(m => m.status === 'InTransit');
    const hasActiveAnimatedWkr = (currentState?.workerTransfers || []).some(w => w.status === 'InTransit');

    // 1. Kara Taşıma Araçları
    landLayerGroup.clearLayers();
    (radar.landVehicles || []).forEach(lv => {
        if ((lv.vehicleCode || '').startsWith('ACİL-SEVKIYAT-') && lv.status === 'EmergencyActive' && hasActiveAnimatedMat) return;
        if ((lv.vehicleCode || '').startsWith('SERVIS-IK-') && hasActiveAnimatedWkr) return;

        const isEmerg = lv.status === 'EmergencyActive' || lv.status === 'WorkerShuttle';
        const kind = lv.status === 'WorkerShuttle' ? 'van' : 'truck';
        const icon = unitIcon(kind, 'var(--ok)', isEmerg ? 'moving' : '');

        const m = L.marker([lv.latitude, lv.longitude], { icon }).addTo(landLayerGroup);
        m.bindTooltip(`${escapeHtml(lv.plateNumber)} · ${escapeHtml(lv.eta)}`, { direction: 'top', offset: [0, -8] });
        m.on('click', () => openVehicleDetailModal('land', lv.vehicleCode));
    });

    // 2. Deniz Konteyner Gemileri
    vesselLayerGroup.clearLayers();
    (radar.vessels || []).forEach(v => {
        const isStrike = v.status === 'StrikeAlert';
        const label = isStrike ? `<span class="map-tag">${escapeHtml(v.vesselName)}</span>` : '';
        const icon = unitIcon('ship', 'var(--sea)', isStrike ? 'alert' : '', label);

        const m = L.marker([v.latitude, v.longitude], { icon }).addTo(vesselLayerGroup);
        m.bindTooltip(`${escapeHtml(v.vesselName)} · ${escapeHtml(v.eta)}`, { direction: 'top', offset: [0, -8] });
        m.on('click', () => openVehicleDetailModal('sea', v.mmsi));
    });

    // 3. Hava Kargo Uçakları
    aircraftLayerGroup.clearLayers();
    trafficLayerGroup.clearLayers();
    (radar.aircraft || []).forEach(a => {
        const callsign = a.callsign || '';
        const isCrit = a.status === 'Critical';
        const isCargo = Boolean(a.isCompanyFleet);

        const colour = isCrit ? 'var(--bad)' : isCargo ? 'var(--air)' : 'var(--ink)';
        const label = isCrit ? `<span class="map-tag">${escapeHtml(callsign)}</span>` : '';

        const icon = L.divIcon({
            className: '',
            html: `<div class="plane" style="--c:${colour};transform:rotate(${Number(a.heading) || 0}deg)">
                    ${mapSvg('plane')}</div>${label}`,
            iconSize: [22, 22],
            iconAnchor: [11, 11]
        });

        const m = L.marker([a.latitude, a.longitude], { icon }).addTo(isCargo ? aircraftLayerGroup : trafficLayerGroup);
        m.bindTooltip(`${escapeHtml(callsign)} · ${escapeHtml(a.eta)}`, { direction: 'top', offset: [0, -6] });
        m.on('click', () => openVehicleDetailModal('air', callsign));
    });
}

function renderActiveRoutes(materialTransfers, workerTransfers) {
    if (!routeLayerGroup) return;
    routeLayerGroup.clearLayers();
    activeTruckTimers.forEach(t => clearInterval(t));
    activeTruckTimers = [];

    // 1. Malzeme Transfer Rotaları (İzmir ➔ Kocaeli, Bursa ➔ Kocaeli vb. birebir doğru çizilir)
    (materialTransfers || []).forEach(m => {
        if (m.status !== 'Proposed' && m.status !== 'InTransit') return;

        const isApproved = m.status === 'InTransit';
        const waypoints = getPlantRouteWaypoints(m.fromPlant, m.toPlant, m.fromPlantId, m.toPlantId);
        const fromCity = resolvePlantCity(m.fromPlant, m.fromPlantId);
        const toCity = resolvePlantCity(m.toPlant, m.toPlantId);

        const poly = L.polyline(waypoints, {
            className: isApproved ? 'route-moving flow' : 'route-proposed',
            weight: isApproved ? 3 : 2,
            opacity: 0.9,
            dashArray: isApproved ? null : '2, 8'
        }).addTo(routeLayerGroup);

        poly.bindTooltip(escapeHtml(`${fromCity} ➔ ${toCity}: ${m.quantity} ${m.unit} ${m.materialName}`), { sticky: true });

        if (isApproved) {
            animateVehicleOnPath(
                waypoints,
                'truck',
                'emerald',
                escapeHtml(`${fromCity} ➔ ${toCity}: ${m.quantity} ${m.unit} ${m.materialName} (Sevkiyat Yolda)`),
                `ACİL-SEVKIYAT-${m.id}`
            );
        }
    });

    // 2. Personel Transfer Rotaları (Hangi fabrikadan hangi fabrikaya ise o rotayı çizer!)
    const activeWorkerOrders = (workerTransfers || []).filter(w => w.status === 'InTransit' || w.status === 'Proposed');
    const groupedRoutes = {};

    activeWorkerOrders.forEach(w => {
        const fromKey = resolvePlantKey(w.fromPlant, w.fromPlantId);
        const toKey = resolvePlantKey(w.toPlant, w.toPlantId);
        const routeKey = `${fromKey}_${toKey}_${w.status}`;
        if (!groupedRoutes[routeKey]) {
            groupedRoutes[routeKey] = {
                order: w,
                workers: []
            };
        }
        groupedRoutes[routeKey].workers.push(w.worker?.fullName || 'Uzman Operatör');
    });

    Object.values(groupedRoutes).forEach(group => {
        const w = group.order;
        const isApproved = w.status === 'InTransit';
        const workerWaypoints = getPlantRouteWaypoints(w.fromPlant, w.toPlant, w.fromPlantId, w.toPlantId);
        const fromCity = resolvePlantCity(w.fromPlant, w.fromPlantId);
        const toCity = resolvePlantCity(w.toPlant, w.toPlantId);

        const poly = L.polyline(workerWaypoints, {
            className: isApproved ? 'route-staff flow' : 'route-staff',
            weight: isApproved ? 3 : 2,
            opacity: 0.9,
            dashArray: isApproved ? null : '2, 8'
        }).addTo(routeLayerGroup);

        poly.bindTooltip(escapeHtml(`${fromCity} ➔ ${toCity} Personel Transferi: ${group.workers.join(', ')}`), { sticky: true });

        if (isApproved) {
            animateVehicleOnPath(
                workerWaypoints,
                'van',
                'cyan',
                escapeHtml(`${fromCity} ➔ ${toCity}: ${group.workers.join(', ')} (Transfer Aracı Yolda)`),
                `SERVIS-IK-${w.id}`
            );
        }
    });
}

function animateVehicleOnPath(waypoints, kind, colorName, tooltipText, vehicleCode = null) {
    const icon = unitIcon(kind, colorName === 'emerald' ? 'var(--accent)' : 'var(--staff)', 'moving');

    const marker = L.marker(waypoints[0], { icon }).addTo(routeLayerGroup);
    marker.bindTooltip(tooltipText, { permanent: false, direction: 'top' });
    if (vehicleCode) {
        marker.on('click', () => openVehicleDetailModal('land', vehicleCode));
    }

    let step = 0;
    const totalSteps = 140;
    const timer = setInterval(() => {
        step = (step + 1) % totalSteps;
        const progress = step / totalSteps;
        const segments = waypoints.length - 1;
        const segIdx = Math.floor(progress * segments);
        const segProg = (progress * segments) - segIdx;

        const p1 = waypoints[segIdx];
        const p2 = waypoints[Math.min(segIdx + 1, segments)];

        const lat = p1[0] + (p2[0] - p1[0]) * segProg;
        const lng = p1[1] + (p2[1] - p1[1]) * segProg;
        marker.setLatLng([lat, lng]);
    }, 100);

    activeTruckTimers.push(timer);
}
