// Simulations, approvals and reset.

// ==========================================
// 8. SİMÜLASYON VE ONAY AKSİYONLARI
// ==========================================
let scenarioToast = null;
let lastAlertAt = 0;

// The alert of a scenario replaces its "being prepared" notice.
function clearScenarioToast() {
    lastAlertAt = Date.now();
    scenarioToast?.remove();
    scenarioToast = null;
}

// Starts a scenario; without the live stream it announces the result and refreshes by itself.
async function runScenario(name, { title, text, tone, focus }) {
    const startedAt = Date.now();
    try {
        const res = await apiFetch(`/api/v1/operations/simulate/${name}`, { method: 'POST' });
        if (!res.ok) {
            showToast('Senaryo başlatılamadı', await parseApiError(res, 'Senaryo başlatılırken hata oluştu.'), 'critical');
            return;
        }
        const data = await res.json();
        playAlertTone('critical');
        if (!isLiveStreamConnected()) {
            showToast(title, data.scenarioTitle || text, tone);
            setTimeout(() => {
                fetchState();
                fetchRadar();
            }, 350);
        } else if (lastAlertAt < startedAt) { // the alert can arrive before this answer
            scenarioToast = showToast('Senaryo işleniyor', 'Öneri hazırlanıyor…', 'info');
        }
        if (focus) focusMapOn(...focus);
    } catch (e) {
        console.error(e);
        showToast('Bağlantı hatası', 'Sunucuya ulaşılamadı.', 'critical');
    }
}

const triggerRotterdamSimulation = () => runScenario('rotterdam-crisis', {
    title: 'Deniz krizi başlatıldı', text: 'Deniz sevkiyatı gecikti, alternatif stok aranıyor.', tone: 'critical', focus: [40.55, 28.9, 8] });
const triggerAirCargoSimulation = () => runScenario('air-cargo-delay', {
    title: 'Hava kargo rötarı başlatıldı', text: 'Hava kargo sevkiyatı gecikti, komşu tesislerin stoğu inceleniyor.', tone: 'warning', focus: [39.55, 28.1, 7] });
const triggerWorkforceSimulation = () => runScenario('workforce-bottleneck', {
    title: 'Personel darboğazı başlatıldı', text: 'Rotasyona uygun uzman personel aranıyor.', tone: 'warning' });
const triggerRandomCrisisSimulation = () => runScenario('random-crisis', {
    title: 'Rastgele kriz başlatıldı', text: 'Yeni kriz algılandı, çözüm önerisi hazırlandı.', tone: 'critical', focus: [39.75, 28.35, 7] });

// A refused decision usually means the order changed meanwhile: show its current state.
const isStaleOrder = (res) => res.status === 404 || res.status === 409;

// Approves a proposed shipment, then focuses the map on its route.
async function approveMaterialTransfer(orderId, fromCity = '', toCity = '') {
    try {
        const res = await apiFetch('/api/v1/operations/approve-action', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                actionType: 'MaterialTransfer',
                orderId: orderId
            })
        });
        if (res.ok) {
            const result = await res.json();
            if (result.order?.status === 'Rejected') {
                showToast('Onaylanamadı', 'Bu öneri daha önce reddedilmiş.', 'warning');
                await fetchState();
                return;
            }
            playAlertTone('success');
            celebrateApproval();
            if (!isLiveStreamConnected()) {
                showToast('Sevkiyat onaylandı', `${fromCity} ➔ ${toCity}`, 'success');
                await fetchState();
                await fetchRadar();
            }
            focusRoute(fromCity, toCity);
        } else {
            playAlertTone('critical');
            showToast('Onaylanamadı', await parseApiError(res, 'Malzeme transferi onaylanamadı.'), 'critical');
            if (isStaleOrder(res)) await fetchState();
        }
    } catch (e) {
        console.error(e);
        showToast('Bağlantı hatası', 'Sunucuya ulaşılamadı.', 'critical');
    }
}

// Centres the map between the two ends of a shipment, zoomed to fit their distance.
function focusRoute(fromCity, toCity) {
    const ends = (currentState?.plants || []).filter(p => p.city === fromCity || p.city === toCity);
    if (ends.length < 2) return;
    const [a, b] = ends;
    const span = Math.max(Math.abs(a.latitude - b.latitude), Math.abs(a.longitude - b.longitude));
    const zoom = span > 5 ? 6 : span > 2.5 ? 7 : span > 1 ? 8 : 9;
    focusMapOn((a.latitude + b.latitude) / 2, (a.longitude + b.longitude) / 2, zoom);
}

// Approves a proposed worker dispatch; a stale proposal comes back as Cancelled.
async function approveWorkerTransfer(orderId) {
    try {
        const res = await apiFetch('/api/v1/operations/approve-action', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                actionType: 'WorkerTransfer',
                orderId: orderId
            })
        });
        if (res.ok) {
            // Approval re-checks eligibility: a stale proposal is cancelled and the server sends no confirmation.
            const result = await res.json();
            if (result.order?.status === 'Rejected') {
                showToast('Onaylanamadı', 'Bu öneri daha önce reddedilmiş.', 'warning');
                await fetchState();
                return;
            }
            if (result.order?.status === 'Cancelled') {
                playAlertTone('critical');
                showToast('Görevlendirme iptal edildi', 'Personel, gönderen tesisin fazlası veya hedefteki pozisyon açığı artık uygun değil.', 'warning');
            } else {
                playAlertTone('success');
                celebrateApproval();
            }
            if (!isLiveStreamConnected()) {
                if (result.order?.status !== 'Cancelled') showToast('Görevlendirme onaylandı', 'Ekip hedef tesise sevk edildi.', 'success');
                await fetchState();
                await fetchRadar();
            }
            focusNetwork();
        } else {
            playAlertTone('critical');
            showToast('Onaylanamadı', await parseApiError(res, 'Personel görevlendirme onaylanamadı.'), 'critical');
            if (isStaleOrder(res)) await fetchState();
        }
    } catch (e) {
        console.error(e);
        showToast('Bağlantı hatası', 'Sunucuya ulaşılamadı.', 'critical');
    }
}

// ------------------------------------------------------------------
// Rejecting a recommendation
// ------------------------------------------------------------------
let pendingRejection = null;

// Opens the rejection dialog for the given proposal.
function openRejectModal(actionType, orderId, label) {
    pendingRejection = { actionType, orderId };
    document.getElementById('reject-form').reset();
    document.getElementById('reject-target').textContent = label;
    setModalOpen('reject-modal', true);
}

// Closes the rejection dialog and forgets the pending proposal.
function closeRejectModal() {
    setModalOpen('reject-modal', false);
    pendingRejection = null;
}

// Sends the rejection; a reason of at least 3 characters is required.
async function submitRejection(event) {
    event.preventDefault();
    if (!pendingRejection) return;
    const reason = document.getElementById('reject-reason').value.trim();
    if (reason.length < 3) {
        showToast('Gerekçe gerekli', 'Red gerekçesi en az 3 karakter olmalıdır.', 'warning');
        return;
    }

    const submit = event.target.querySelector('button[type="submit"]');
    submit.disabled = true;
    try {
        const res = await apiFetch('/api/v1/operations/reject-action', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...pendingRejection, reason })
        });
        if (res.ok) {
            closeRejectModal();
            // The server broadcasts the confirmation over the live stream.
            if (!isLiveStreamConnected()) {
                showToast('Öneri reddedildi', reason, 'info');
                await fetchState();
                await fetchRadar();
            }
        } else {
            showToast('Reddedilemedi', await parseApiError(res, 'Öneri reddedilemedi.'), 'critical');
            // Already decided elsewhere: nothing is left to reject.
            if (isStaleOrder(res)) {
                closeRejectModal();
                await fetchState();
            }
        }
    } catch (e) {
        console.error(e);
        showToast('Bağlantı hatası', 'Sunucuya ulaşılamadı.', 'critical');
    } finally {
        submit.disabled = false;
    }
}

// The cancel button is the first control, so it receives focus and Enter never resets by accident.
function openResetConfirmModal() {
    setModalOpen('reset-confirm-modal', true);
}

// Closes the reset confirmation dialog.
function closeResetConfirmModal() {
    setModalOpen('reset-confirm-modal', false);
}

// Resets plants, stock, fleet and workforce to the starting state.
async function triggerResetSystem() {
    try {
        // The dialog stays open with a busy button until the server answers.
        const res = await apiFetch('/api/v1/operations/reset', { method: 'POST' });
        closeResetConfirmModal();
        if (res.ok) {
            playAlertTone('info');
            showToast('Operasyon sıfırlandı', 'Tüm tesisler, stoklar, taşıma filosu ve personel kadroları başlangıç durumuna döndürüldü.', 'info');
            if (!isLiveStreamConnected()) {
                await fetchState();
                await fetchRadar();
            }
            focusNetwork();
        } else {
            showToast('Sıfırlanamadı', await parseApiError(res, 'Sistem sıfırlanamadı.'), 'critical');
        }
    } catch (e) {
        console.error(e);
        showToast('Bağlantı hatası', 'Sunucuya ulaşılamadı.', 'critical');
    }
}
