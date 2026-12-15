// ERPES Operasyon Kulesi — dashboard state and boot.

let map;
let plantLayerGroup;
let landLayerGroup;
let vesselLayerGroup;
let aircraftLayerGroup;
let trafficLayerGroup;
let showAirTraffic = true; // live cargo flights outside the company fleet
let liveVesselLayerGroup;
let showLiveVessels = true; // live AIS ships outside the company fleet
let routeLayerGroup;

let plantMarkers = {};

let currentState = null;
let currentRadar = null;
let workforceData = null;
let activeRadarFilter = 'all'; // 'all', 'plants', 'land', 'vessels', 'aircraft'
let connection = null;

// Dashboard thresholds: a breach is shown even when there is no open alert.
const CRITICAL_STOCK_DAYS = 3.0;
const MAX_LINE_LOAD_PERCENT = 100;

// Per-plant active tab state: 'vehicles' | 'workers' | 'stock'
let plantSubTabs = {};

// ==========================================
// 5. EKRAN GÜNCELLEME (KPI, KARAR MERKEZİ, FABRİKA KARTLARI)
// ==========================================
// Applies one state snapshot: KPIs, map markers, plant cards, decision center and the other pages.
function updateUI(state) {
    if (!state) return;
    currentState = state;
    setDataError(false);

    // Keep worker cache synchronized with latest state so plant cards never render stale IDs
    if (Array.isArray(state.mobileWorkers)) {
        workforceData = { workers: state.mobileWorkers, plants: state.plants || [] };
    }

    // 1. Üst KPI Kartları
    const kpis = state.kpis || {};
    const oneDecimal = (n) => n.toLocaleString('tr-TR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
    animateNumber(document.getElementById('kpi-otif'), kpis.otifPercent ?? 100, n => `%${oneDecimal(n)}`);
    animateNumber(document.getElementById('kpi-tts'), kpis.averageTimeToSurviveDays ?? 0, n => `${oneDecimal(n)} gün`);
    animateNumber(document.getElementById('kpi-variance'), kpis.multiPlantWorkloadVariance ?? 0, n => `%${oneDecimal(n)}`);
    animateNumber(document.getElementById('kpi-savings'), kpis.totalAvoidedPenaltyEur ?? 0, n => formatEur(Math.round(n)));
    document.getElementById('kpi-cost').textContent = `Acil operasyon maliyeti: ${formatEur(kpis.totalEmergencyLogisticsCostEur)}`;

    // OTIF detail line and target status (95%).
    const otifValue = Number(kpis.otifPercent ?? 100);
    const total = Number(state.disruptionCount ?? 0);
    document.getElementById('kpi-otif-detail').textContent = total === 0
        ? 'Kayıtlı aksama yok'
        : `Karşılanan aksama: ${Number(state.coveredDisruptionCount ?? 0)} / ${total}`;
    const otifStatusEl = document.getElementById('kpi-otif-status');
    otifStatusEl.textContent = otifValue >= 95 ? 'Hedefte · %95' : 'Hedef altı · %95';
    otifStatusEl.className = otifValue >= 95 ? 'text-emerald-400 whitespace-nowrap' : 'text-rose-400 whitespace-nowrap';

    // Update dynamic TTS subtitle from most critical inventory item
    const allItems = (state.plants || []).flatMap(p => (p.inventoryItems || []).map(i => ({ plant: p, item: i })));
    if (allItems.length > 0) {
        allItems.sort((a, b) => (a.item.timeToSurviveDays ?? 99) - (b.item.timeToSurviveDays ?? 99));
        const lowest = allItems[0];
        document.getElementById('kpi-tts-material').textContent = `${lowest.plant.city} — ${lowest.item.materialName}`;
        document.getElementById('kpi-tts-consumption').textContent = `${lowest.item.dailyConsumptionRate} ${lowest.item.unit}/gün`;
    }

    // Plant counts follow the data, never a fixed number
    const plantCount = (state.plants || []).length;
    document.getElementById('plant-count').textContent = plantCount;
    document.getElementById('kpi-variance-count').textContent = `${plantCount} Tesis`;

    renderKpiMeters(state);

    const crisisEl = document.getElementById('crisis-counter');
    const count = Number(kpis.activeCrisisCount ?? 0);
    const breachCount = getThresholdBreaches(state.plants).length;
    crisisEl.dataset.tone = count > 0 ? 'bad' : breachCount > 0 ? 'warn' : 'ok';
    crisisEl.textContent = count > 0
        ? `${count} aktif risk`
        : breachCount > 0 ? `${breachCount} eşik uyarısı` : 'Operasyon stabil';

    // 2. Harita Katmanları
    if (isMapVisible()) {
        setTimeout(() => map.invalidateSize(), 50);
    }
    renderPlantMarkers(state.plants || []);

    // 3. Fabrika Bazlı Kaynak, Taşıma Filosu ve İşçi Listesi Kartları
    renderPlantCards(state.plants || []);

    // 4. Kriz Çözüm ve Kaynak Dengeleme Merkezi
    renderPrescriptiveDecisionCenter(state.materialTransfers || [], state.workerTransfers || [], state.activeAlerts || []);

    // 5. Aktif Operasyon Özeti
    renderActiveOperationsSummary(state.materialTransfers || [], state.workerTransfers || []);

    refreshAuditLog();
    refreshReports();

    // 6. Genel bakış ve personel sayfası
    renderOverview(state);
    populateMatcherOptions();
    renderWorkerDirectory();
    refreshSkillMatrix();
}

// ==========================================
// 10. VERİ AKIŞI VE GERÇEK ZAMANLI GÜNCELLEME
// ==========================================
// Loads the full state over REST and redraws the UI.
async function fetchState() {
    try {
        const res = await apiFetch('/api/v1/operations/state');
        if (res.ok) {
            const state = await res.json();
            updateUI(state);
            setDataError(false);
        } else {
            setDataError(true);
        }
    } catch (e) {
        console.error("State fetch error:", e);
        setDataError(true);
    }
}

// Shows or hides the data-error banner.
function setDataError(visible) {
    document.getElementById('data-error').classList.toggle('hidden', !visible);
}

// Loads the fleet radar, redraws map layers and the cargo list, and updates the counters.
async function fetchRadar() {
    try {
        const res = await apiFetch('/api/v1/operations/radar');
        if (res.ok) {
            const radar = await res.json();
            currentRadar = radar;
            renderRadarOnMap(radar);
            renderCargoFlights(radar);

            // Header counters and data-source labels.
            const landCountEl = document.getElementById('live-land-count');
            const flightCountEl = document.getElementById('live-flight-count');
            const vesselCountEl = document.getElementById('live-vessel-count');
            const sourceBadgeEl = document.getElementById('radar-source-badge');

            if (landCountEl) landCountEl.innerText = (radar.landVehicles || []).length;
            const companyFlights = (radar.aircraft || []).filter(a => a.isCompanyFleet);
            if (flightCountEl) flightCountEl.innerText = companyFlights.length;
            document.getElementById('live-traffic-count').innerText = (radar.aircraft || []).length - companyFlights.length;
            // The link next to this text already names adsb.fi.
            document.getElementById('flight-source').textContent =
                (radar.flightDataSource || '').replace(/ \(kaynak: adsb\.fi\)|: adsb\.fi$/, '');
            if (vesselCountEl) vesselCountEl.innerText = (radar.vessels || []).length;
            document.getElementById('live-ship-count').innerText = (radar.liveVessels || []).length;
            // The credit link beside it already names the service.
            document.getElementById('vessel-source').textContent = (radar.liveVesselStatus || 'Canlı gemi verisi yok')
                .replace(/ \(kaynak: Open Waters AIS\)|: Open Waters AIS$/, '');
            if (sourceBadgeEl) {
                const totalVehicles = (radar.landVehicles || []).length + companyFlights.length + (radar.vessels || []).length;
                sourceBadgeEl.innerText = `Şirket filosu: ${totalVehicles} araç`;
            }
            // New counts change the width of the filter buttons.
            moveMapSegment();

            if (currentState && currentState.plants) {
                renderPlantCards(currentState.plants);
            }
        }
    } catch (e) {
        console.error("Radar fetch error:", e);
    }
}

// Updates the live-stream badge status and label.
function setLiveStreamStatus(status, label) {
    document.getElementById('live-stream').dataset.status = status;
    document.getElementById('live-stream-badge').textContent = label;
}

// Opens the SignalR connection and registers the server event handlers.
function setupLiveStream() {
    connection = new signalR.HubConnectionBuilder()
        .withUrl('/hubs/control-tower')
        .withAutomaticReconnect([0, 2000, 5000, 10000])
        .build();

    // Connection confirmed.
    connection.on('ConnectedConfirmation', () => {
        setLiveStreamStatus('connected', 'Canlı Veri Akışı Aktif');
    });

    // Full state push: redraw and refresh the radar.
    connection.on('ReceiveStateUpdate', (state) => {
        updateUI(state);
        fetchRadar();
    });

    // Telemetry alert: sound and toast by severity.
    connection.on('ReceiveTelemetryAlert', (alert) => {
        if (!alert) return;
        const tone = alert.severity === 'Critical' ? 'critical' : 'warning';
        playAlertTone(tone);
        showToast(cleanTitle(alert.title) || 'Yeni operasyon uyarısı', alert.description || '', tone);
    });

    // Approval confirmation broadcast.
    connection.on('ReceiveActionApproved', (payload) => {
        if (!payload?.message) return;
        playAlertTone('success');
        showToast('Karar onaylandı', cleanTitle(payload.message), 'success');
    });

    // Delivery notice.
    connection.on('ReceiveDelivery', (payload) => {
        if (!payload?.message) return;
        showToast('Teslimat', payload.message, 'success');
    });

    // Demo clock change: resync the local clock and the radar.
    connection.on('ReceiveClockUpdate', (clock) => {
        syncDemoClock(clock);
        fetchRadar();
    });

    // Rejection confirmation broadcast.
    connection.on('ReceiveActionRejected', (payload) => {
        if (!payload?.message) return;
        showToast('Karar kaydedildi', payload.message, 'info');
    });

    // Reconnect lifecycle: update the badge and reload data once back.
    connection.onreconnecting(() => {
        setLiveStreamStatus('reconnecting', 'Yeniden Bağlanıyor...');
    });

    connection.onreconnected(() => {
        setLiveStreamStatus('connected', 'Canlı Veri Akışı Aktif');
        fetchState();
        fetchRadar();
    });

    // After a final disconnect, try one manual restart after 5 s.
    connection.onclose(() => {
        setLiveStreamStatus('disconnected', 'Bağlantı Kesildi');
        setTimeout(() => {
            if (connection && window.signalR && connection.state === signalR.HubConnectionState.Disconnected) {
                connection.start()
                    .then(() => {
                        setLiveStreamStatus('connected', 'Canlı Veri Akışı Aktif');
                        fetchState();
                        fetchRadar();
                    })
                    .catch(err => console.error('Live reconnect error:', err));
            }
        }, 5000);
    });

    // Initial connection.
    connection.start().then(() => {
        setLiveStreamStatus('connected', 'Canlı Veri Akışı Aktif');
    }).catch(err => {
        console.error('Live connection error:', err);
        setLiveStreamStatus('disconnected', 'Canlı Bağlantı Beklemede');
    });
}

document.addEventListener('DOMContentLoaded', () => {
    // Boot: map, live stream and first data load.
    initMap();
    setupLiveStream();
    fetchState();
    fetchRadar();

    // Her 10 saniyede bir canlı filo konumlarını yenile
    setInterval(fetchRadar, 10000);

    // Canlı Saat
    // Marker colours differ between themes.
    window.addEventListener('themechange', () => applyMapBase());

    // Wall-clock display in the header.
    const updateClock = () => {
        const el = document.getElementById('live-clock');
        if (el) el.innerText = new Date().toLocaleTimeString('tr-TR');
    };
    updateClock();
    setInterval(updateClock, 1000);

    // Page controls
    document.getElementById('reject-form').addEventListener('submit', submitRejection);
    document.getElementById('matcher-form').addEventListener('submit', (e) => {
        e.preventDefault();
        runWorkforceOptimizer();
    });
    document.getElementById('worker-search').addEventListener('input', renderWorkerDirectory);
    ['ledger-kind', 'ledger-status', 'ledger-search'].forEach(id => {
        document.getElementById(id).addEventListener('input', applyLedgerFilter);
    });

    // Escape key closes any active modal
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            closeVehicleDetailModal();
            closeDispatchModal();
            closeResetConfirmModal();
            closeRejectModal();
        }
    });
});
