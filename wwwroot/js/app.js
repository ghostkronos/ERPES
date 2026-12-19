// ERPES Kontrol Kulesi — dashboard state and boot.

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
// Codes of the plants opened on the plants page and in the overview list.
const openPlants = new Set();
const openOverviewPlants = new Set();

// ==========================================
// 5. EKRAN GÜNCELLEME (KPI, KARAR MERKEZİ, FABRİKA KARTLARI)
// ==========================================
// Applies one state snapshot: KPIs, map markers, plant cards, decision center and the other pages.
function updateUI(state) {
    if (!state) return;
    currentState = state;
    stateVersion += 1;
    setDataError('state', false);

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
        document.getElementById('kpi-tts-consumption').textContent = `${formatNumber(lowest.item.dailyConsumptionRate)} ${lowest.item.unit}/gün`;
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
    refreshStaffing();
    refreshStock();
}

// ==========================================
// 10. VERİ AKIŞI VE GERÇEK ZAMANLI GÜNCELLEME
// ==========================================
let stateVersion = 0;   // counts applied states, pushed or loaded
let radarRequest = 0;

// Loads the full state over REST and redraws the UI.
async function fetchState() {
    const version = stateVersion;
    try {
        const res = await apiFetch('/api/v1/operations/state');
        if (res.ok) {
            const state = await res.json();
            // A state applied while this one was on its way is newer.
            if (version === stateVersion) updateUI(state);
        } else if (version === stateVersion) {
            setDataError('state', true);
        }
    } catch (e) {
        console.error("State fetch error:", e);
        if (version === stateVersion) setDataError('state', true);
    }
}

const dataErrors = { state: false, radar: false };

// Records a failed or recovered source ('state' or 'radar') and shows or hides the banner.
function setDataError(source, failed) {
    dataErrors[source] = failed;
    document.getElementById('data-error').classList.toggle('hidden', !dataErrors.state && !dataErrors.radar);
    const nothingLoaded = dataErrors.state && !currentState;
    document.body.classList.toggle('load-failed', nothingLoaded);
    document.getElementById('data-error-text').textContent = nothingLoaded
        ? 'Veriler alınamadı. Otomatik olarak yeniden deneniyor.'
        : dataErrors.state ? 'Güncel veriler alınamadı. Gösterilen bilgiler eski olabilir.'
        : 'Araç konumları alınamadı. Haritadaki konumlar eski olabilir.';
    if (nothingLoaded) {
        document.getElementById('hero-title').textContent = 'Operasyon verisi alınamadı.';
        document.getElementById('crisis-counter').textContent = 'Veri yok';
    }
}

// Loads the fleet radar, redraws the map layers and updates the counters.
async function fetchRadar() {
    const request = ++radarRequest;
    try {
        const res = await apiFetch('/api/v1/operations/radar');
        if (!res.ok) {
            if (request === radarRequest) setDataError('radar', true);
        } else {
            const radar = await res.json();
            if (request !== radarRequest) return; // a newer reading is on its way
            setDataError('radar', false);
            currentRadar = radar;
            renderRadarOnMap(radar);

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
                renderOverviewPlants();
            }
        }
    } catch (e) {
        console.error("Radar fetch error:", e);
        if (request === radarRequest) setDataError('radar', true);
    }
}

// Updates every live-stream indicator (header and crisis page).
function setLiveStreamStatus(status, label) {
    document.querySelectorAll('[data-live]').forEach(el => {
        el.dataset.status = status;
        el.querySelector('[data-live-label]').textContent = label;
    });
}

// Waiting times between connection attempts; the last one repeats until the server answers.
const LIVE_RETRY_DELAYS = [0, 2000, 5000, 10000, 20000];
const liveRetryDelay = (attempt) => LIVE_RETRY_DELAYS[Math.min(attempt, LIVE_RETRY_DELAYS.length - 1)];

// Starts the connection and keeps trying; data missed meanwhile is loaded over REST.
async function startLiveStream(attempt = 0) {
    try {
        await connection.start();
        setLiveStreamStatus('connected', 'Canlı');
        if (attempt > 0) {
            fetchState();
            fetchRadar();
        }
    } catch (err) {
        console.error('Live connection error:', err);
        setLiveStreamStatus('disconnected', 'Çevrimdışı');
        setTimeout(() => startLiveStream(attempt + 1), liveRetryDelay(attempt + 1));
    }
}

// Opens the SignalR connection and registers the server event handlers.
function setupLiveStream() {
    connection = new signalR.HubConnectionBuilder()
        .withUrl('/hubs/control-tower')
        .withAutomaticReconnect({ nextRetryDelayInMilliseconds: ({ previousRetryCount }) => liveRetryDelay(previousRetryCount) })
        .build();

    // Connection confirmed.
    connection.on('ConnectedConfirmation', () => {
        setLiveStreamStatus('connected', 'Canlı');
    });

    // Full state push: redraw and refresh the radar.
    connection.on('ReceiveStateUpdate', (state) => {
        updateUI(state);
        fetchRadar();
    });

    // Telemetry alert: sound and toast by severity.
    connection.on('ReceiveTelemetryAlert', (alert) => {
        if (!alert) return;
        clearScenarioToast();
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
        setLiveStreamStatus('reconnecting', 'Bağlanıyor…');
    });

    connection.onreconnected(() => {
        setLiveStreamStatus('connected', 'Canlı');
        fetchState();
        fetchRadar();
    });

    // The server closed the connection for good (for example after a password change).
    connection.onclose(() => {
        setLiveStreamStatus('disconnected', 'Çevrimdışı');
        setTimeout(() => startLiveStream(1), 2000);
    });

    startLiveStream();
}

document.addEventListener('DOMContentLoaded', () => {
    // Boot: map, live stream and first data load.
    initMap();
    setupLiveStream();
    fetchState();
    fetchRadar();

    // Refresh the fleet every 10 s, and the state too while nothing is pushed.
    setInterval(() => {
        fetchRadar();
        if (!isLiveStreamConnected() || dataErrors.state) fetchState();
    }, 10000);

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
    document.getElementById('dispatch-form').addEventListener('submit', confirmDirectWorkerDispatch);
    document.getElementById('stock-form').addEventListener('submit', submitStockShipment);
    document.getElementById('stock-form').addEventListener('input', updateStockForm);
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
            closeRecallModal();
            toggleDemoPanel(false);
        }
    });
});
