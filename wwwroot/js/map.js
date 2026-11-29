// Leaflet map: layers, plant routes, markers.

// ==========================================
// 2. HARİTA VE FİLO KATMANLARI
// ==========================================
function initMap() {
    map = L.map('map', {
        zoomControl: true,
        attributionControl: false
    }).setView([39.75, 28.25], 7);

    const esriDark = L.layerGroup([
        L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}', {
            maxZoom: 16
        }),
        L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}', {
            maxZoom: 16
        })
    ]);

    const osmDark = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        className: 'osm-dark-tiles'
    });

    esriDark.addTo(map);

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

    L.control.layers({
        "Koyu Operasyon Haritası (Önerilen)": esriDark,
        "Detaylı Karayolu Haritası": osmDark
    }, null, { position: 'bottomright' }).addTo(map);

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
    window.addEventListener('resize', () => {
        if (map) map.invalidateSize();
    });
}

function setMapFilter(filter) {
    activeRadarFilter = filter;
    ['all', 'plants', 'land', 'vessels', 'aircraft'].forEach(f => {
        const btn = document.getElementById(`filter-btn-${f}`);
        if (btn) {
            btn.setAttribute('aria-pressed', String(f === filter));
            if (f === filter) {
                btn.className = 'px-2.5 py-1 rounded-md text-xs font-semibold bg-zinc-800 text-white transition-colors cursor-pointer';
            } else {
                btn.className = 'px-2.5 py-1 rounded-md text-xs font-medium text-zinc-400 hover:text-zinc-200 transition-colors cursor-pointer';
            }
        }
    });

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
function renderPlantMarkers(plants) {
    if (!plantLayerGroup) return;
    plantLayerGroup.clearLayers();
    plantMarkers = {};

    plants.forEach(plant => {
        const isCrit = plant.status === 'Critical';
        const isWarn = plant.status === 'Warning';

        const ringColor = isCrit
            ? 'border-rose-500 bg-zinc-950 text-rose-400 radar-ping'
            : isWarn
            ? 'border-amber-400 bg-zinc-950 text-amber-400'
            : 'border-sky-400 bg-zinc-950 text-sky-400';

        const shortCity = (plant.city || '').split(' ')[0];
        const html = `
            <div class="relative flex flex-col items-center">
                <div class="w-8 h-8 rounded-lg border-2 flex items-center justify-center shadow-xl ${ringColor}">
                    <i class="fa-solid fa-industry text-[13px]"></i>
                </div>
                <div class="mt-1 px-2 py-0.5 rounded-md bg-zinc-950/95 border border-white/15 text-[11px] font-semibold font-mono text-zinc-100 whitespace-nowrap shadow-md">
                    ${escapeHtml(shortCity)} · %${plant.activeCapacityPercent.toFixed(0)}
                </div>
            </div>
        `;

        const icon = L.divIcon({
            className: '',
            html: html,
            iconSize: [72, 52],
            iconAnchor: [36, 20]
        });

        const marker = L.marker([plant.latitude, plant.longitude], { icon }).addTo(plantLayerGroup);

        const invList = (plant.inventoryItems || []).map(i =>
            `<div class="flex justify-between gap-3 py-1 border-b border-white/[0.06] text-xs">
                <span class="text-zinc-300">${escapeHtml(i.materialName)}</span>
                <span class="font-mono font-semibold ${i.timeToSurviveDays < CRITICAL_STOCK_DAYS ? 'text-rose-400' : 'text-emerald-400'}">${i.quantity} ${escapeHtml(i.unit)} (${i.timeToSurviveDays}g)</span>
             </div>`
        ).join('');

        marker.bindPopup(`
            <div class="p-1 min-w-[235px]">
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
        `);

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
        const iconClass = lv.status === 'WorkerShuttle' ? 'fa-van-shuttle' : 'fa-truck-fast';
        const pinStyle = isEmerg
            ? 'bg-emerald-950 border-emerald-400 text-emerald-300'
            : 'bg-zinc-900/95 border-emerald-500/70 text-emerald-400';

        const icon = L.divIcon({
            className: '',
            html: `<div class="w-6 h-6 rounded-full border flex items-center justify-center shadow-lg ${pinStyle}">
                    <i class="fa-solid ${iconClass} text-[11px]"></i>
                   </div>`,
            iconSize: [24, 24],
            iconAnchor: [12, 12]
        });

        const m = L.marker([lv.latitude, lv.longitude], { icon }).addTo(landLayerGroup);
        m.bindTooltip(`${escapeHtml(lv.plateNumber)} · ${escapeHtml(lv.eta)}`, { direction: 'top', offset: [0, -8] });
        m.on('click', () => openVehicleDetailModal('land', lv.vehicleCode));
    });

    // 2. Deniz Konteyner Gemileri
    vesselLayerGroup.clearLayers();
    (radar.vessels || []).forEach(v => {
        const isStrike = v.status === 'StrikeAlert';
        const pinStyle = isStrike
            ? 'bg-rose-950 border-rose-500 text-rose-400 radar-ping'
            : 'bg-zinc-900/95 border-blue-400/70 text-blue-400';

        const html = `
            <div class="relative flex flex-col items-center">
                <div class="w-6 h-6 rounded-full border flex items-center justify-center shadow-lg ${pinStyle}">
                    <i class="fa-solid fa-ship text-[11px]"></i>
                </div>
                ${isStrike ? `<div class="mt-0.5 px-1.5 py-0.2 rounded bg-rose-950/95 border border-rose-500/70 text-rose-200 text-[11px] font-mono font-semibold whitespace-nowrap">${escapeHtml(v.vesselName)}</div>` : ''}
            </div>
        `;

        const icon = L.divIcon({
            className: '',
            html,
            iconSize: [26, 26],
            iconAnchor: [13, 13]
        });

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

        const planeColor = isCrit
            ? 'text-rose-400 drop-shadow-[0_0_6px_rgba(244,63,94,0.85)]'
            : isCargo
            ? 'text-amber-400 drop-shadow-[0_0_6px_rgba(245,158,11,0.7)]'
            : 'text-zinc-400 opacity-75';

        const html = `
            <div class="relative flex flex-col items-center">
                <div style="transform: rotate(${Number(a.heading) || 0}deg);" class="transition-transform duration-500">
                    <i class="fa-solid fa-plane-up ${isCargo || isCrit ? 'text-sm' : 'text-xs'} ${planeColor}"></i>
                </div>
                ${isCrit ? `
                <div class="mt-0.5 px-1 rounded bg-rose-950/95 border border-rose-500/70 text-rose-200 text-[11px] font-mono font-semibold whitespace-nowrap">
                    ${escapeHtml(callsign)}
                </div>` : ''}
            </div>
        `;

        const icon = L.divIcon({
            className: '',
            html,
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
            color: isApproved ? '#10b981' : '#f59e0b',
            weight: isApproved ? 4 : 3,
            opacity: 0.92,
            dashArray: isApproved ? null : '8, 8'
        }).addTo(routeLayerGroup);

        poly.bindTooltip(escapeHtml(`${fromCity} ➔ ${toCity}: ${m.quantity} ${m.unit} ${m.materialName}`), { sticky: true });

        if (isApproved) {
            animateVehicleOnPath(
                waypoints,
                'fa-truck-fast',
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
            color: isApproved ? '#06b6d4' : '#a855f7',
            weight: isApproved ? 4 : 3,
            opacity: 0.9,
            dashArray: isApproved ? null : '6, 6'
        }).addTo(routeLayerGroup);

        poly.bindTooltip(escapeHtml(`${fromCity} ➔ ${toCity} Personel Transferi: ${group.workers.join(', ')}`), { sticky: true });

        if (isApproved) {
            animateVehicleOnPath(
                workerWaypoints,
                'fa-van-shuttle',
                'cyan',
                escapeHtml(`${fromCity} ➔ ${toCity}: ${group.workers.join(', ')} (Transfer Aracı Yolda)`),
                `SERVIS-IK-${w.id}`
            );
        }
    });
}

function animateVehicleOnPath(waypoints, iconClass, colorName, tooltipText, vehicleCode = null) {
    const badgeClass = colorName === 'emerald'
        ? 'bg-emerald-950 border-emerald-400 text-emerald-300 shadow-emerald-500/50'
        : 'bg-sky-950 border-sky-400 text-sky-300 shadow-sky-500/50';

    const icon = L.divIcon({
        className: '',
        html: `<div class="w-8 h-8 rounded-full border-2 ${badgeClass} shadow-lg flex items-center justify-center">
                <i class="fa-solid ${iconClass} text-[13px]"></i>
               </div>`,
        iconSize: [32, 32],
        iconAnchor: [16, 16]
    });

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
