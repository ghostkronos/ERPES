// Simulations, approvals and reset.

// ==========================================
// 8. SİMÜLASYON VE ONAY AKSİYONLARI
// ==========================================
// Starts the sea-logistics crisis scenario; without the live stream it refreshes state manually.
async function triggerRotterdamSimulation() {
    try {
        const res = await apiFetch('/api/v1/operations/simulate/rotterdam-crisis', { method: 'POST' });
        if (res.ok) {
            const data = await res.json();
            playAlertTone('critical');
            if (isLiveStreamConnected()) showToast('Senaryo işleniyor', 'Öneri hazırlanıyor…', 'info');
            if (!isLiveStreamConnected()) {
                showToast('Deniz Lojistik Krizi Başlatıldı', data.scenarioTitle || 'Deniz sevkiyat gecikmesi tespit edildi. Alternatif stok aranıyor...', 'critical');
                setTimeout(() => {
                    fetchState();
                    fetchRadar();
                }, 350);
            }
            focusMapOn(40.55, 28.9, 8);
        } else {
            showToast('Senaryo Başlatılamadı', await parseApiError(res, 'Deniz krizi başlatılırken hata oluştu.'), 'critical');
        }
    } catch (e) {
        console.error(e);
        showToast('Bağlantı Hatası', 'Sunucuya ulaşılamadı.', 'critical');
    }
}

// Starts the air-cargo delay scenario.
async function triggerAirCargoSimulation() {
    try {
        const res = await apiFetch('/api/v1/operations/simulate/air-cargo-delay', { method: 'POST' });
        if (res.ok) {
            const data = await res.json();
            playAlertTone('critical');
            if (isLiveStreamConnected()) showToast('Senaryo işleniyor', 'Öneri hazırlanıyor…', 'info');
            if (!isLiveStreamConnected()) {
                showToast('Hava Kargo Rötarı Başlatıldı', data.scenarioTitle || 'Hava kargo sevkiyatı gecikti. En yakın fabrika emniyet stoğu analiz ediliyor...', 'warning');
                setTimeout(() => {
                    fetchState();
                    fetchRadar();
                }, 350);
            }
            focusMapOn(39.55, 28.1, 7);
        } else {
            showToast('Senaryo Başlatılamadı', await parseApiError(res, 'Hava kargo krizi başlatılırken hata oluştu.'), 'critical');
        }
    } catch (e) {
        console.error(e);
        showToast('Bağlantı Hatası', 'Sunucuya ulaşılamadı.', 'critical');
    }
}

// Starts the workforce bottleneck scenario.
async function triggerWorkforceSimulation() {
    try {
        const res = await apiFetch('/api/v1/operations/simulate/workforce-bottleneck', { method: 'POST' });
        if (res.ok) {
            const data = await res.json();
            playAlertTone('critical');
            if (isLiveStreamConnected()) showToast('Senaryo işleniyor', 'Öneri hazırlanıyor…', 'info');
            if (!isLiveStreamConnected()) {
                showToast('Personel Darboğazı Başlatıldı', data.scenarioTitle || 'Üretim hattı için rotasyona uygun uzman personel taranıyor...', 'warning');
                setTimeout(() => {
                    fetchState();
                }, 350);
            }
        } else {
            showToast('Senaryo Başlatılamadı', await parseApiError(res, 'Personel darboğazı başlatılırken hata oluştu.'), 'critical');
        }
    } catch (e) {
        console.error(e);
        showToast('Bağlantı Hatası', 'Sunucuya ulaşılamadı.', 'critical');
    }
}

// Starts a random crisis scenario.
async function triggerRandomCrisisSimulation() {
    try {
        const res = await apiFetch('/api/v1/operations/simulate/random-crisis', { method: 'POST' });
        if (res.ok) {
            const data = await res.json();
            playAlertTone('critical');
            if (isLiveStreamConnected()) showToast('Senaryo işleniyor', 'Öneri hazırlanıyor…', 'info');
            if (!isLiveStreamConnected()) {
                showToast('Rastgele Kriz Senaryosu Başlatıldı', data.scenarioTitle || 'Yeni operasyonel kriz tespit edildi, çözüm önerisi hazırlandı.', 'critical');
                setTimeout(() => {
                    fetchState();
                    fetchRadar();
                }, 350);
            }
            focusMapOn(39.75, 28.35, 7);
        } else {
            showToast('Senaryo Başlatılamadı', await parseApiError(res, 'Rastgele kriz başlatılırken hata oluştu.'), 'critical');
        }
    } catch (e) {
        console.error(e);
        showToast('Bağlantı Hatası', 'Sunucuya ulaşılamadı.', 'critical');
    }
}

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
            showToast('Onay Hatası', await parseApiError(res, 'Malzeme transferi onaylanamadı.'), 'critical');
        }
    } catch (e) {
        console.error(e);
        showToast('Bağlantı Hatası', 'Sunucuya ulaşılamadı.', 'critical');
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
                showToast('Görevlendirme iptal edildi', 'Seçilen personel veya donör tesisin kadro fazlası artık uygun değil.', 'warning');
            } else {
                playAlertTone('success');
                celebrateApproval();
            }
            if (!isLiveStreamConnected()) {
                if (result.order?.status !== 'Cancelled') showToast('Görevlendirme onaylandı', 'Ekip hedef fabrikaya sevk edildi.', 'success');
                await fetchState();
                await fetchRadar();
            }
            focusNetwork();
        } else {
            playAlertTone('critical');
            showToast('Onay Hatası', await parseApiError(res, 'Personel görevlendirme onaylanamadı.'), 'critical');
        }
    } catch (e) {
        console.error(e);
        showToast('Bağlantı Hatası', 'Sunucuya ulaşılamadı.', 'critical');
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
        }
    } catch (e) {
        console.error(e);
        showToast('Bağlantı Hatası', 'Sunucuya ulaşılamadı.', 'critical');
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
    closeResetConfirmModal();
    try {
        const res = await apiFetch('/api/v1/operations/reset', { method: 'POST' });
        if (res.ok) {
            playAlertTone('info');
            showToast('Operasyon Sıfırlandı', 'Tüm fabrikalar, stoklar, taşıma filosu ve personel kadroları başlangıç durumuna döndürüldü.', 'info');
            if (!isLiveStreamConnected()) {
                await fetchState();
                await fetchRadar();
            }
            focusNetwork();
        } else {
            showToast('Sıfırlama Hatası', await parseApiError(res, 'Sistem sıfırlanamadı.'), 'critical');
        }
    } catch (e) {
        console.error(e);
        showToast('Bağlantı Hatası', 'Sunucuya ulaşılamadı.', 'critical');
    }
}
