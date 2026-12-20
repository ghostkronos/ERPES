// Leaflet map: layers, plant routes, markers.

// ==========================================
// 2. HARİTA VE FİLO KATMANLARI
// ==========================================
// Creates the Leaflet map, base tile layers, wheel-zoom guard and the layer groups.
function initMap() {
    map = L.map('map', { zoomControl: false }).setView(NETWORK_CENTRE, networkZoom());
    // Tile providers must be credited; the library credit is not needed.
    map.attributionControl.setPrefix(false);
    L.control.zoom({ position: 'bottomleft' }).addTo(map);

    // Esri gray basemap (base plus labels) and the OpenStreetMap road layer.
    const esri = (name) => L.layerGroup(['Base', 'Reference'].map(kind => L.tileLayer(
        `https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/${name}_${kind}/MapServer/tile/{z}/{y}/{x}`,
        { maxZoom: 16, attribution: 'Harita © Esri · Yol rotaları © OpenStreetMap' })));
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

    // One layer group per fleet category, added in drawing order.
    routeLayerGroup = L.layerGroup().addTo(map);
    plantLayerGroup = L.layerGroup().addTo(map);
    landLayerGroup = L.layerGroup().addTo(map);
    vesselLayerGroup = L.layerGroup().addTo(map);
    aircraftLayerGroup = L.layerGroup().addTo(map);
    trafficLayerGroup = L.layerGroup().addTo(map);
    liveVesselLayerGroup = L.layerGroup().addTo(map);
    overlayLayerGroup = L.layerGroup().addTo(map);
    eventLayerGroup = L.layerGroup().addTo(map);

    // Zoom-dependent marker detail and click-to-deselect.
    map.on('zoomend', updateMapDetail);
    map.on('click', () => selectUnitRoute(null));
    updateMapDetail();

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

let overlayLayerGroup = null; // corridors, affected and selected routes
let eventLayerGroup = null;
let onlyAffected = false;
let selectedUnitCode = null;

// Marker detail follows the zoom: dots on the world view, name tags only up close (style.css).
function updateMapDetail() {
    const zoom = map.getZoom();
    const detail = zoom <= 4 ? 'far' : zoom < 6 ? 'mid' : 'near';
    const container = map.getContainer();
    if (container.dataset.detail === detail) return;
    container.dataset.detail = detail;
    drawRouteOverlays();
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

// Shows the base layer that matches the choice and theme; removes the others.
function applyMapBase() {
    if (!map || !mapBases) return;
    const dark = document.documentElement.dataset.theme === 'dark';
    const wanted = activeMapBase === 'road' ? 'road' : dark ? 'dark' : 'light';
    Object.entries(mapBases).forEach(([name, layer]) => {
        if (name === wanted) layer.addTo(map);
        else map.removeLayer(layer);
    });
}

// Switches between the plain and road base and updates the toggle buttons.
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

// Shows only the layer groups of the chosen filter and clears the route selection.
function setMapFilter(filter) {
    activeRadarFilter = filter;
    ['all', 'plants', 'land', 'vessels', 'aircraft'].forEach(f => {
        document.getElementById(`filter-btn-${f}`)?.setAttribute('aria-pressed', String(f === filter));
    });
    moveMapSegment();

    if (!map) return;

    // Detach all category layers, then re-add those the filter allows.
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
    applyLiveVesselVisibility();
    selectUnitRoute(null);
}

// Toggles the affected-units-only view and redraws.
function toggleOnlyAffected() {
    onlyAffected = !onlyAffected;
    document.getElementById('affected-toggle').setAttribute('aria-pressed', String(onlyAffected));
    drawRadarUnits(currentRadar);
}

// The whole fleet with its routes, wherever it is.
function showWholeFleet() {
    const points = [...(currentState?.plants || []).map(p => [p.latitude, p.longitude])];
    [currentRadar?.landVehicles, currentRadar?.vessels, (currentRadar?.aircraft || []).filter(a => a.isCompanyFleet)]
        .forEach(units => (units || []).forEach(u => points.push(...(u.path || [[u.latitude, u.longitude]]))));
    if (map && points.length > 0) map.fitBounds(points, { padding: [24, 24] });
}

// Live flights show only under the "all" and "aircraft" filters when enabled.
function applyTrafficVisibility() {
    if (!map || !trafficLayerGroup) return;
    const visible = showAirTraffic && (activeRadarFilter === 'all' || activeRadarFilter === 'aircraft');
    if (visible) trafficLayerGroup.addTo(map);
    else map.removeLayer(trafficLayerGroup);
}

// Toggles live cargo flights.
function toggleAirTraffic() {
    showAirTraffic = !showAirTraffic;
    document.getElementById('traffic-toggle').setAttribute('aria-pressed', String(showAirTraffic));
    applyTrafficVisibility();
}

// Live ships show only under the "all" and "vessels" filters when enabled.
function applyLiveVesselVisibility() {
    if (!map || !liveVesselLayerGroup) return;
    const visible = showLiveVessels && (activeRadarFilter === 'all' || activeRadarFilter === 'vessels');
    if (visible) liveVesselLayerGroup.addTo(map);
    else map.removeLayer(liveVesselLayerGroup);
}

// Toggles live AIS ships.
function toggleLiveVessels() {
    showLiveVessels = !showLiveVessels;
    document.getElementById('ship-toggle').setAttribute('aria-pressed', String(showLiveVessels));
    applyLiveVesselVisibility();
}

// Focus requested while the map was on a hidden page: a function run when it becomes visible.
let pendingMapFocus = null;

// True when the map container is laid out on screen.
function isMapVisible() {
    return Boolean(map && map.getContainer().offsetParent !== null);
}

// The whole plant network, from Tekirdağ to Gaziantep.
const NETWORK_CENTRE = [39.2, 32.2];
const networkZoom = () => (window.innerWidth < 640 ? 5 : 6);
const focusNetwork = () => focusMapOn(...NETWORK_CENTRE, networkZoom());

// Passive focus (after an event): never leaves the current page.
function focusMapOn(lat, lng, zoom = 9) {
    if (!map) return;
    // Leaflet cannot animate a zero-sized (hidden) map.
    if (!isMapVisible()) {
        pendingMapFocus = () => map.setView([lat, lng], zoom);
        return;
    }
    map.flyTo([lat, lng], zoom, { duration: 1.0 });
}

// Applies a focus that was queued while the map was hidden.
function applyPendingFocus() {
    if (!pendingMapFocus || !isMapVisible()) return;
    const focus = pendingMapFocus;
    pendingMapFocus = null;
    focus();
}

// Explicit "show me" click: opens the map page if the map is not on screen.
function showOnMap(lat, lng, zoom = 9) {
    if (isMapVisible()) {
        focusMapOn(lat, lng, zoom);
        return;
    }
    pendingMapFocus = () => map.setView([lat, lng], zoom);
    navigateTo('harita');
}

// Explicit "show me" click on shipments or staff moves: fits their plants and road routes on the map.
function showOrdersOnMap(kind, orderIds) {
    const orders = ((kind === 'worker' ? currentState?.workerTransfers : currentState?.materialTransfers) || [])
        .filter(o => orderIds.includes(o.id));
    const plants = currentState?.plants || [];
    const points = [];
    const units = new Set();
    orders.forEach(order => {
        const from = plants.find(p => p.id === order.fromPlantId);
        const to = plants.find(p => p.id === order.toPlantId);
        [from, to].filter(Boolean).forEach(p => points.push([p.latitude, p.longitude]));
        // Staff on the same route share one shuttle.
        const unit = (currentRadar?.landVehicles || []).find(lv => kind === 'worker'
            ? isShuttleUnit(lv) && lv.sourcePlantCode === from?.code && lv.targetPlantCode === to?.code
            : lv.vehicleCode === `ACİL-SEVKIYAT-${order.id}`);
        if (unit) units.add(unit);
    });
    if (!map || points.length === 0) return;
    units.forEach(unit => points.push(...(unit.path || [])));

    // The routes must not stay hidden behind a map filter.
    if (onlyAffected) toggleOnlyAffected();
    if (activeRadarFilter !== 'all' && activeRadarFilter !== 'land') setMapFilter('all');
    selectUnitRoute(units.size === 1 ? unitCode([...units][0]) : null);

    const bounds = L.latLngBounds(points);
    const options = { padding: [50, 50], maxZoom: 9 };
    if (isMapVisible()) {
        map.flyToBounds(bounds, { ...options, duration: 1.0 });
        return;
    }
    pendingMapFocus = () => map.fitBounds(bounds, options);
    navigateTo('harita');
}

// ==========================================
// 3. TESİS ADI ÇÖZÜMLEYİCİ
// ==========================================
// City name of a plant object, else looked up by id in the current state.
function resolvePlantCity(plantObj, fallbackId) {
    if (plantObj?.city) return plantObj.city;
    return currentState?.plants?.find(p => p.id === fallbackId)?.city || 'Tesis';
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
    // Top view of a hull, bow up, so it can be rotated to the course.
    liveShip: '<path class="solid" d="M12 2c3 3 5 6 5 9v10H7V11c0-3 2-6 5-9z"/>',
    event: '<path d="M12 4 21 20H3z"/><path d="M12 10v4M12 17v.5"/>',
    plane: '<path class="solid" d="M12 2c.8 0 1.4.8 1.4 2v5l8 4.6v2l-8-2.4v4.6l2.4 1.8V21l-3.8-1-3.8 1v-1.4l2.4-1.8v-4.6l-8 2.4v-2l8-4.6V4c0-1.2.6-2 1.4-2z"/>'
};

// Inline SVG markup of a named icon.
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
// Div markers have no alternative text: screen readers get the name from this label.
function nameMarker(marker, text) {
    const apply = () => marker.getElement()?.setAttribute('aria-label', text);
    marker.on('add', apply);
    apply();
    return marker;
}

// Updates the plant pins in place (an open popup stays open), each with a popup of load, crew and stock.
function renderPlantMarkers(plants) {
    if (!plantLayerGroup) return;
    const ids = new Set(plants.map(plant => String(plant.id)));
    Object.keys(plantMarkers).filter(id => !ids.has(id)).forEach(id => {
        plantLayerGroup.removeLayer(plantMarkers[id]);
        delete plantMarkers[id];
    });

    plants.forEach(plant => {
        const isCrit = plant.status === 'Critical';
        const colour = isCrit ? 'var(--bad)' : plant.status === 'Warning' ? 'var(--warn)' : 'var(--accent)';
        const shortCity = (plant.city || '').split(' ')[0];

        const iconOptions = {
            className: '',
            html: `<div class="pin ${isCrit ? 'alert' : ''}" style="--c:${colour}"><b>${mapSvg('plant')}</b>
                    <span>${escapeHtml(shortCity)} · %${plant.activeCapacityPercent.toFixed(0)}</span></div>`,
            iconSize: [22, 22],
            iconAnchor: [11, 11]
        };

        // Stock rows for the popup.
        const invList = (plant.inventoryItems || []).map(i =>
            `<div class="flex justify-between gap-3 py-1 border-b border-white/[0.06] text-xs">
                <span class="text-zinc-300">${escapeHtml(i.materialName)}</span>
                <span class="font-mono font-semibold ${i.timeToSurviveDays < CRITICAL_STOCK_DAYS ? 'text-rose-400' : 'text-emerald-400'}">${formatNumber(i.quantity)} ${escapeHtml(i.unit)}${i.dailyConsumptionRate > 0 ? ` (${formatNumber(i.timeToSurviveDays)} gün)` : ''}</span>
             </div>`
        ).join('');

        const popupHtml = `
            <div>
                <div class="flex items-center justify-between border-b border-white/[0.08] pb-1.5 mb-2">
                    <span class="font-semibold text-white text-[13px]">${escapeHtml(plant.name)}</span>
                </div>
                <div class="grid grid-cols-2 gap-2 mb-2 text-xs">
                    <div class="bg-zinc-900 p-1.5 rounded-md border border-white/[0.06]">
                        <div class="text-zinc-400 text-[11px]">Hat yükü</div>
                        <div class="font-semibold font-mono text-white">%${formatNumber(plant.activeCapacityPercent)}</div>
                    </div>
                    <div class="bg-zinc-900 p-1.5 rounded-md border border-white/[0.06]">
                        <div class="text-zinc-400 text-[11px]">Kadro</div>
                        <div class="font-semibold font-mono text-white">${plant.currentWorkerCount}/${plant.requiredWorkerCount} kişi</div>
                    </div>
                </div>
                <div class="text-[11px] uppercase font-semibold text-zinc-400 mb-1">Emniyet stokları</div>
                ${invList}
            </div>
        `;

        const known = plantMarkers[plant.id];
        if (!known) {
            const marker = L.marker([plant.latitude, plant.longitude], { icon: L.divIcon(iconOptions), zIndexOffset: 500 })
                .bindPopup(popupHtml, { autoPan: false, minWidth: 240, maxWidth: 280 })
                .addTo(plantLayerGroup);
            plantMarkers[plant.id] = nameMarker(marker, `${plant.name}, tesis`);
        } else {
            if (known.options.icon.options.html !== iconOptions.html) known.setIcon(L.divIcon(iconOptions));
            if (known.getPopup().getContent() !== popupHtml) known.setPopupContent(popupHtml);
        }
    });
}

// Aircraft "Critical", vessel "StrikeAlert" and land "Delayed" are the affected statuses.
const AFFECTED_STATUSES = ['Critical', 'StrikeAlert', 'Delayed'];
const isAffectedUnit = (unit) => Boolean(unit.isAffected) || AFFECTED_STATUSES.includes(unit.status);
const unitCode = (unit) => unit.callsign || unit.mmsi || unit.vehicleCode;
// A delayed order vehicle loses its order status, so the code prefix identifies it too.
const isShuttleUnit = (lv) => lv.status.startsWith('Worker') || lv.vehicleCode.startsWith('SERVIS-');
const isOrderUnit = (lv) => isShuttleUnit(lv) || lv.status === 'Proposed' || lv.status === 'EmergencyActive'
    || lv.vehicleCode.startsWith('ACİL-');

// Syncs the demo clock from the radar reading, then draws the units.
function renderRadarOnMap(radar) {
    if (!radar || !vesselLayerGroup || !aircraftLayerGroup || !landLayerGroup || !routeLayerGroup) return;
    syncDemoClock(radar.clock);
    drawRadarUnits(radar);
}

// Redraws from a radar reading without touching the demo clock (used by the map toggles).
function drawRadarUnits(radar) {
    if (!radar || !landLayerGroup) return;
    movingUnits = [];
    const shown = (unit) => !onlyAffected || isAffectedUnit(unit);
    const tag = (text) => `<span class="map-tag">${escapeHtml(text)}</span>`;

    // 1. Kara Taşıma Araçları
    landLayerGroup.clearLayers();
    routeLayerGroup.clearLayers();
    (radar.landVehicles || []).filter(shown).forEach(lv => {
        const isShuttle = isShuttleUnit(lv);
        const isProposed = lv.status === 'Proposed' || lv.status === 'WorkerProposed';
        const isOrder = isOrderUnit(lv);
        const isMoving = isOrder && !isProposed;
        const affected = isAffectedUnit(lv);
        const colour = affected ? 'var(--bad)' : !isMoving ? 'var(--ok)' : isShuttle ? 'var(--staff)' : 'var(--accent)';

        // Only order routes are drawn; the fixed fleet would clutter the map.
        if (isOrder && lv.path) {
            L.polyline(lv.path, {
                className: !isMoving ? 'route-proposed' : isShuttle ? 'route-staff flow' : 'route-moving flow',
                weight: isMoving ? 3 : 2,
                opacity: 0.9,
                dashArray: isMoving ? null : '2, 8'
            }).bindTooltip(escapeHtml(`${lv.originLocation} ➔ ${lv.destinationLocation}: ${lv.cargoDescription}${lv.traffic ? ` · ${lv.traffic}` : ''}`), { sticky: true })
                .addTo(routeLayerGroup);
        }

        const state = affected ? 'alert' : isMoving ? 'moving' : '';
        const icon = unitIcon(isShuttle ? 'van' : 'truck', colour, state, affected ? tag(lv.plateNumber) : '');
        const m = L.marker([lv.latitude, lv.longitude], { icon }).addTo(landLayerGroup);
        m.bindTooltip(`${escapeHtml(lv.plateNumber)} · ${escapeHtml(lv.eta)}`, { direction: 'top', offset: [0, -8] });
        nameMarker(m, `${lv.plateNumber}, kara aracı`);
        m.on('click', () => openVehicleDetailModal('land', lv.vehicleCode));
        trackUnit(m, lv, !isOrder);
    });

    // 2. Deniz Konteyner Gemileri
    vesselLayerGroup.clearLayers();
    (radar.vessels || []).filter(shown).forEach(v => {
        const affected = isAffectedUnit(v);
        const icon = unitIcon('ship', affected ? 'var(--bad)' : 'var(--sea)', affected ? 'alert' : '', affected ? tag(v.vesselName) : '');

        const m = L.marker([v.latitude, v.longitude], { icon }).addTo(vesselLayerGroup);
        m.bindTooltip(`${escapeHtml(v.vesselName)} · ${escapeHtml(v.eta)}`, { direction: 'top', offset: [0, -8] });
        nameMarker(m, `${v.vesselName}, şirket gemisi`);
        m.on('click', () => openVehicleDetailModal('sea', v.mmsi));
        trackUnit(m, v, true);
    });

    // 3. Hava Kargo Uçakları
    aircraftLayerGroup.clearLayers();
    trafficLayerGroup.clearLayers();
    (radar.aircraft || []).filter(shown).forEach(a => {
        const callsign = a.callsign || '';
        const affected = isAffectedUnit(a);
        const isCargo = Boolean(a.isCompanyFleet);

        const colour = affected ? 'var(--bad)' : isCargo ? 'var(--air)' : 'var(--ink)';

        const icon = L.divIcon({
            className: '',
            html: `<div class="plane" style="--c:${colour};transform:rotate(${Number(a.heading) || 0}deg)">
                    ${mapSvg('plane')}</div>${affected ? tag(callsign) : ''}`,
            iconSize: [22, 22],
            iconAnchor: [11, 11]
        });

        const m = L.marker([a.latitude, a.longitude], { icon }).addTo(isCargo ? aircraftLayerGroup : trafficLayerGroup);
        m.bindTooltip(`${escapeHtml(callsign)} · ${escapeHtml(a.eta)}`, { direction: 'top', offset: [0, -6] });
        nameMarker(m, `${callsign}, ${isCargo ? 'şirket kargo uçağı' : 'canlı kargo uçuşu'}`);
        m.on('click', () => openVehicleDetailModal('air', callsign));
        trackUnit(m, a, true);
    });

    // 4. Live AIS ships: bare glyph in ink, like live flights. Never affected, no route or motion.
    liveVesselLayerGroup.clearLayers();
    (onlyAffected ? [] : radar.liveVessels || []).forEach(v => {
        const icon = L.divIcon({
            className: '',
            // "plane" is the shared bare-glyph marker style, including its zoom detail.
            html: `<div class="plane" style="--c:var(--ink);transform:rotate(${Number(v.course) || 0}deg)">${mapSvg('liveShip')}</div>`,
            iconSize: [22, 22],
            iconAnchor: [11, 11]
        });

        const m = L.marker([v.latitude, v.longitude], { icon }).addTo(liveVesselLayerGroup);
        m.bindTooltip(escapeHtml(v.vesselName || `MMSI ${v.mmsi}`), { direction: 'top', offset: [0, -6] });
        nameMarker(m, `${v.vesselName || `MMSI ${v.mmsi}`}, canlı gemi`);
        m.on('click', () => openVehicleDetailModal('live-sea', v.mmsi));
    });

    // Affected count, route overlays, event markers and the first marker move.
    document.getElementById('live-affected-count').textContent =
        [...(radar.landVehicles || []), ...(radar.vessels || []), ...(radar.aircraft || [])].filter(isAffectedUnit).length;
    drawRouteOverlays();
    drawEventMarkers();
    renderEventList();
    moveUnits();
}

// Highlights the route of the selected unit (null clears it).
function selectUnitRoute(code) {
    selectedUnitCode = code;
    drawRouteOverlays();
}

// Fixed-fleet routes appear on the world view, for affected units under their filter and for
// the unit last opened.
function drawRouteOverlays() {
    if (!overlayLayerGroup) return;
    overlayLayerGroup.clearLayers();
    const far = map.getContainer().dataset.detail === 'far';
    [['land', 'landVehicles'], ['vessels', 'vessels'], ['aircraft', 'aircraft']].forEach(([filter, key]) => {
        if (activeRadarFilter !== 'all' && activeRadarFilter !== filter) return;
        (currentRadar?.[key] || []).forEach(unit => {
            if (!unit.path) return;
            const selected = unitCode(unit) === selectedUnitCode;
            const affected = isAffectedUnit(unit);
            if (!selected && !(onlyAffected ? affected : far)) return;
            L.polyline(unit.path, {
                className: affected ? 'route-affected' : `route-${filter}`,
                weight: selected ? 3 : 1.5,
                opacity: selected ? 0.9 : 0.45,
                interactive: false
            }).addTo(overlayLayerGroup);
        });
    });
}

// ==========================================
// OLAYLAR (haritadaki olay noktaları ve listesi)
// ==========================================
// Events whose hold has not ended yet.
function activeEvents() {
    const now = demoNow();
    return (currentRadar?.events || []).filter(e => !(Date.parse(e.holdUntil) <= now));
}

const eventTone = (event) => (event.severity === 'Critical' ? 'critical' : 'warning');

// One marker per location; its tooltip lists every event there.
function drawEventMarkers() {
    if (!eventLayerGroup) return;
    eventLayerGroup.clearLayers();
    const places = new Map();
    activeEvents().forEach(e => {
        const key = e.locationCode || `${e.latitude},${e.longitude}`;
        if (!places.has(key)) places.set(key, []);
        places.get(key).push(e);
    });
    places.forEach(events => {
        const first = events[0];
        const critical = events.some(e => eventTone(e) === 'critical');
        const icon = L.divIcon({
            className: '',
            html: `<div class="event-mark" style="--c:var(${critical ? '--bad' : '--warn'})">${mapSvg('event')}</div>`,
            iconSize: [22, 22],
            iconAnchor: [11, 11]
        });
        nameMarker(L.marker([first.latitude, first.longitude], { icon, zIndexOffset: 400 }), `${first.locationName}, olay noktası`)
            .bindTooltip(`<strong>${escapeHtml(first.locationName)}</strong><br>${events.map(e => escapeHtml(cleanTitle(e.title))).join('<br>')}`,
                { direction: 'top', offset: [0, -10] })
            .on('click', () => focusMapOn(first.latitude, first.longitude, 7))
            .addTo(eventLayerGroup);
    });
}

// Remaining or upcoming time text for an event.
function eventTimeText(event, now) {
    const from = Date.parse(event.holdFrom);
    const until = Date.parse(event.holdUntil);
    if (from > now) return `${formatDemoSpan(from - now)} sonra başlar`;
    return until ? `${formatDemoSpan(until - now)} kaldı` : 'Sürüyor';
}

let eventListHtml = '';

// Event list beside the map; rebuilt only when the markup changes, keeping focus.
function renderEventList() {
    const list = document.getElementById('event-list');
    if (!list || !currentRadar) return;
    const now = demoNow();
    const events = activeEvents();
    document.getElementById('event-count').textContent = events.length;
    const html = events.length === 0
        ? stateBlock('fa-circle-check', 'Aktif olay yok',
            'Hiçbir araç olay nedeniyle beklemiyor.<span data-needs="admin"> Rastgele olayları <a href="#/simulasyon" class="text-sky-400">Simülasyon</a> sayfasından açabilirsiniz.</span>',
            'text-emerald-400')
        : events.map(e => `
            <button type="button" class="item-card event-item" data-tone="${eventTone(e)}" onclick="focusEvent(${escapeAttrArg(e.alertId)})">
                <span class="block text-[13px] font-medium">${escapeHtml(cleanTitle(e.title))}</span>
                <span class="block text-xs muted mt-0.5">${escapeHtml(e.locationName)}</span>
                <span class="flex justify-between gap-2 text-xs muted mt-1.5">
                    <span class="font-mono tabular-nums">${eventTimeText(e, now)}</span>
                    <span>${(e.affectedUnitCodes || []).length} araç etkileniyor</span>
                </span>
            </button>`).join('');
    if (html === eventListHtml) return;
    eventListHtml = html;
    const focused = list.contains(document.activeElement) ? document.activeElement.getAttribute('onclick') : null;
    list.innerHTML = html;
    findByHandler(focused, list)?.focus({ preventScroll: true });
}

// Shows the event's location on the map.
function focusEvent(alertId) {
    const event = (currentRadar?.events || []).find(e => String(e.alertId) === alertId);
    if (!event) return;
    // On narrow screens the list sits below the map.
    document.getElementById('map-shell').scrollIntoView({ block: 'nearest' });
    showOnMap(event.latitude, event.longitude, 7);
}
