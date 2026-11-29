// ERPES Operasyon Kulesi — dashboard state and boot.

let map;
let plantLayerGroup;
let landLayerGroup;
let vesselLayerGroup;
let aircraftLayerGroup;
let trafficLayerGroup;
let showAirTraffic = true; // surrounding (non-company) flights
let routeLayerGroup;

let plantMarkers = {};
let activeTruckTimers = [];

let currentState = null;
let currentRadar = null;
let workforceData = null;
let activeRadarFilter = 'all'; // 'all', 'plants', 'land', 'vessels', 'aircraft'
let connection = null;

// Dashboard thresholds: a breach is shown even when there is no open alert.
const CRITICAL_STOCK_DAYS = 3.0;
const MAX_LINE_LOAD_PERCENT = 100;

// Per-plant active tab state: 'vehicles' | 'workers' | 'stock'
let plantSubTabs = {
    'PLANT-A': 'vehicles',
    'PLANT-B': 'vehicles',
    'PLANT-C': 'vehicles'
};

// ==========================================
// 5. EKRAN GÜNCELLEME (KPI, KARAR MERKEZİ, FABRİKA KARTLARI)
// ==========================================
function updateUI(state) {
    if (!state) return;
    currentState = state;
    setDataError(false);

    // Keep worker cache synchronized with latest state so plant cards never render stale IDs
    if (Array.isArray(state.mobileWorkers)) {
        workforceData = workforceData
            ? { ...workforceData, workers: state.mobileWorkers, plants: state.plants || workforceData.plants }
            : { workers: state.mobileWorkers, plants: state.plants || [] };
    }

    // 1. Üst KPI Kartları
    const kpis = state.kpis || {};
    const otifEl = document.getElementById('kpi-otif');
    const ttsEl = document.getElementById('kpi-tts');
    const varEl = document.getElementById('kpi-variance');
    const savEl = document.getElementById('kpi-savings');
    const costEl = document.getElementById('kpi-cost');

    if (otifEl) otifEl.innerText = `%${Number(kpis.otifPercent ?? 100).toFixed(1)}`;
    if (ttsEl) ttsEl.innerText = `${Number(kpis.averageTimeToSurviveDays ?? 2.0).toFixed(1)} Gün`;
    if (varEl) varEl.innerText = `%${Number(kpis.multiPlantWorkloadVariance ?? 44.5).toFixed(1)}`;
    if (savEl) savEl.innerText = `€${Number(kpis.totalAvoidedPenaltyEur ?? 0).toLocaleString('tr-TR')}`;
    if (costEl) costEl.innerText = `Acil operasyon maliyeti: ${formatEur(kpis.totalEmergencyLogisticsCostEur)}`;

    const otifStatusEl = document.getElementById('kpi-otif-status');
    if (otifStatusEl) {
        const otifVal = Number(kpis.otifPercent ?? 100);
        const total = Number(state.disruptionCount ?? 0);
        document.getElementById('kpi-otif-detail').innerText = total === 0
            ? 'Kayıtlı aksama yok'
            : `Karşılanan aksama: ${Number(state.coveredDisruptionCount ?? 0)} / ${total}`;
        otifStatusEl.innerHTML = otifVal >= 95
            ? '<i class="fa-solid fa-arrow-trend-up mr-1"></i>Optimal'
            : '<i class="fa-solid fa-triangle-exclamation mr-1"></i>Hedef Altı';
        otifStatusEl.className = otifVal >= 95 ? 'text-emerald-400 font-medium whitespace-nowrap' : 'text-rose-400 font-medium whitespace-nowrap';
    }

    // Update dynamic TTS subtitle from most critical inventory item
    const allItems = (state.plants || []).flatMap(p => (p.inventoryItems || []).map(i => ({ plant: p, item: i })));
    if (allItems.length > 0) {
        allItems.sort((a, b) => (a.item.timeToSurviveDays ?? 99) - (b.item.timeToSurviveDays ?? 99));
        const lowest = allItems[0];
        const ttsMatEl = document.getElementById('kpi-tts-material');
        const ttsConsEl = document.getElementById('kpi-tts-consumption');
        if (ttsMatEl) ttsMatEl.innerText = `${lowest.plant.city} — ${lowest.item.materialName}`;
        if (ttsConsEl) ttsConsEl.innerText = `${lowest.item.dailyConsumptionRate} ${lowest.item.unit}/Gün`;
    }

    // Plant counts follow the data, never a fixed number
    const plantCount = (state.plants || []).length;
    const plantCountEl = document.getElementById('plant-count');
    const varCountEl = document.getElementById('kpi-variance-count');
    if (plantCountEl) plantCountEl.innerText = plantCount;
    if (varCountEl) varCountEl.innerText = `${plantCount} Tesis`;

    // Update dynamic plant load breakdown
    const varBreakEl = document.getElementById('kpi-variance-breakdown');
    if (varBreakEl && Array.isArray(state.plants) && state.plants.length > 0) {
        varBreakEl.innerText = state.plants
            .map(p => `${(p.city || p.name).split(' ')[0]} (%${Number(p.activeCapacityPercent).toFixed(1)})`)
            .join(' — ');
    }

    const crisisEl = document.getElementById('crisis-counter');
    if (crisisEl) {
        const count = Number(kpis.activeCrisisCount ?? 0);
        const breachCount = getThresholdBreaches(state.plants).length;
        const baseClass = 'px-2.5 py-1 text-xs font-semibold rounded-md border';
        if (count > 0) {
            crisisEl.innerHTML = `<i class="fa-solid fa-triangle-exclamation mr-1"></i>${count} AKTİF RİSK`;
            crisisEl.className = `${baseClass} bg-rose-500/15 border-rose-500/35 text-rose-300 animate-pulse`;
        } else if (breachCount > 0) {
            crisisEl.innerHTML = `<i class="fa-solid fa-circle-exclamation mr-1"></i>${breachCount} EŞİK UYARISI`;
            crisisEl.className = `${baseClass} bg-amber-500/15 border-amber-500/35 text-amber-300`;
        } else {
            crisisEl.innerHTML = `<i class="fa-solid fa-circle-check mr-1"></i>OPERASYON STABİL`;
            crisisEl.className = `${baseClass} bg-emerald-500/10 border-emerald-500/25 text-emerald-400`;
        }
    }

    // 2. Harita Katmanları
    if (isMapVisible()) {
        setTimeout(() => map.invalidateSize(), 50);
    }
    renderPlantMarkers(state.plants || []);
    renderActiveRoutes(state.materialTransfers || [], state.workerTransfers || []);

    // 3. Fabrika Bazlı Kaynak, Taşıma Filosu ve İşçi Listesi Kartları
    renderPlantCards(state.plants || []);

    // 4. Kriz Çözüm ve Kaynak Dengeleme Merkezi
    renderPrescriptiveDecisionCenter(state.materialTransfers || [], state.workerTransfers || [], state.activeAlerts || []);

    // 5. Aktif Operasyon Özeti
    renderActiveOperationsSummary(state.materialTransfers || [], state.workerTransfers || []);

    refreshAuditLog();

    // 6. Genel bakış ve personel sayfası
    renderOverview(state);
    populateMatcherOptions();
    renderWorkerDirectory();
}

// ==========================================
// 10. VERİ AKIŞI VE GERÇEK ZAMANLI GÜNCELLEME
// ==========================================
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

function setDataError(visible) {
    document.getElementById('data-error').classList.toggle('hidden', !visible);
}

async function fetchRadar() {
    try {
        const res = await apiFetch('/api/v1/operations/radar');
        if (res.ok) {
            const radar = await res.json();
            currentRadar = radar;
            renderRadarOnMap(radar);

            const landCountEl = document.getElementById('live-land-count');
            const flightCountEl = document.getElementById('live-flight-count');
            const vesselCountEl = document.getElementById('live-vessel-count');
            const sourceBadgeEl = document.getElementById('radar-source-badge');

            if (landCountEl) landCountEl.innerText = (radar.landVehicles || []).length;
            const companyFlights = (radar.aircraft || []).filter(a => a.isCompanyFleet);
            if (flightCountEl) flightCountEl.innerText = companyFlights.length;
            document.getElementById('live-traffic-count').innerText = (radar.aircraft || []).length - companyFlights.length;
            if (vesselCountEl) vesselCountEl.innerText = (radar.vessels || []).length;
            if (sourceBadgeEl) {
                const totalVehicles = (radar.landVehicles || []).length + companyFlights.length + (radar.vessels || []).length;
                sourceBadgeEl.innerText = `Şirket filosu: ${totalVehicles} araç`;
            }

            if (currentState && currentState.plants) {
                renderPlantCards(currentState.plants);
            }
        }
    } catch (e) {
        console.error("Radar fetch error:", e);
    }
}

function setLiveStreamStatus(status, label) {
    const statusEl = document.getElementById('live-stream-badge');
    const dotEl = document.getElementById('live-stream-dot');
    if (statusEl) {
        statusEl.innerText = label;
        statusEl.className = status === 'connected'
            ? 'text-emerald-400 text-[13px] font-semibold'
            : status === 'reconnecting'
            ? 'text-amber-300 text-[13px] font-semibold'
            : 'text-rose-400 text-[13px] font-semibold';
    }
    if (dotEl) {
        dotEl.className = status === 'connected'
            ? 'w-2 h-2 rounded-full bg-emerald-400 animate-ping'
            : status === 'reconnecting'
            ? 'w-2 h-2 rounded-full bg-amber-400 animate-pulse'
            : 'w-2 h-2 rounded-full bg-rose-500';
    }
}

function setupLiveStream() {
    connection = new signalR.HubConnectionBuilder()
        .withUrl('/hubs/control-tower')
        .withAutomaticReconnect([0, 2000, 5000, 10000])
        .build();

    connection.on('ConnectedConfirmation', () => {
        setLiveStreamStatus('connected', 'Canlı Veri Akışı Aktif');
    });

    connection.on('ReceiveStateUpdate', (state) => {
        updateUI(state);
        fetchRadar();
        fetchWorkforceOverview();
    });

    connection.on('ReceiveTelemetryAlert', (alert) => {
        if (!alert) return;
        const tone = alert.severity === 'Critical' ? 'critical' : 'warning';
        playAlertTone(tone);
        showToast(cleanTitle(alert.title) || 'Yeni operasyon uyarısı', alert.description || '', tone);
    });

    connection.on('ReceiveActionApproved', (payload) => {
        if (!payload?.message) return;
        playAlertTone('success');
        showToast('Karar onaylandı', cleanTitle(payload.message), 'success');
    });

    connection.on('ReceiveActionRejected', (payload) => {
        if (!payload?.message) return;
        showToast('Karar kaydedildi', payload.message, 'info');
    });

    connection.onreconnecting(() => {
        setLiveStreamStatus('reconnecting', 'Yeniden Bağlanıyor...');
    });

    connection.onreconnected(() => {
        setLiveStreamStatus('connected', 'Canlı Veri Akışı Aktif');
        fetchState();
        fetchRadar();
        fetchWorkforceOverview();
    });

    connection.onclose(() => {
        setLiveStreamStatus('disconnected', 'Bağlantı Kesildi');
        setTimeout(() => {
            if (connection && window.signalR && connection.state === signalR.HubConnectionState.Disconnected) {
                connection.start()
                    .then(() => {
                        setLiveStreamStatus('connected', 'Canlı Veri Akışı Aktif');
                        fetchState();
                        fetchRadar();
                        fetchWorkforceOverview();
                    })
                    .catch(err => console.error('Live reconnect error:', err));
            }
        }, 5000);
    });

    connection.start().then(() => {
        setLiveStreamStatus('connected', 'Canlı Veri Akışı Aktif');
    }).catch(err => {
        console.error('Live connection error:', err);
        setLiveStreamStatus('disconnected', 'Canlı Bağlantı Beklemede');
    });
}

document.addEventListener('DOMContentLoaded', () => {
    initMap();
    setupLiveStream();
    fetchState();
    fetchWorkforceOverview();
    fetchRadar();

    // Her 10 saniyede bir canlı filo konumlarını yenile
    setInterval(fetchRadar, 10000);

    // Canlı Saat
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
