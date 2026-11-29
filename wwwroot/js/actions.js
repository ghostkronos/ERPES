// Simulations, approvals and reset.

// ==========================================
// 8. SİMÜLASYON VE ONAY AKSİYONLARI
// ==========================================
async function triggerRotterdamSimulation() {
    try {
        const res = await apiFetch('/api/v1/operations/simulate/rotterdam-crisis', { method: 'POST' });
        if (res.ok) {
            const data = await res.json();
            playAlertTone('critical');
            showToast('Deniz Lojistik Krizi Başlatıldı', data.scenarioTitle || 'Deniz sevkiyat gecikmesi tespit edildi. Alternatif stok aranıyor...', 'critical');
            if (!isLiveStreamConnected()) {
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

async function triggerAirCargoSimulation() {
    try {
        const res = await apiFetch('/api/v1/operations/simulate/air-cargo-delay', { method: 'POST' });
        if (res.ok) {
            const data = await res.json();
            playAlertTone('critical');
            showToast('Hava Kargo Rötarı Başlatıldı', data.scenarioTitle || 'Hava kargo sevkiyatı gecikti. En yakın fabrika emniyet stoğu analiz ediliyor...', 'warning');
            if (!isLiveStreamConnected()) {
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

async function triggerWorkforceSimulation() {
    try {
        const res = await apiFetch('/api/v1/operations/simulate/workforce-bottleneck', { method: 'POST' });
        if (res.ok) {
            const data = await res.json();
            playAlertTone('critical');
            showToast('Personel Darboğazı Başlatıldı', data.scenarioTitle || 'Üretim hattı için rotasyona uygun uzman personel taranıyor...', 'warning');
            if (!isLiveStreamConnected()) {
                setTimeout(() => {
                    fetchState();
                    fetchWorkforceOverview();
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

async function triggerRandomCrisisSimulation() {
    try {
        const res = await apiFetch('/api/v1/operations/simulate/random-crisis', { method: 'POST' });
        if (res.ok) {
            const data = await res.json();
            playAlertTone('critical');
            showToast('Rastgele Kriz Senaryosu Başlatıldı', data.scenarioTitle || 'Yeni operasyonel kriz tespit edildi, çözüm önerisi hazırlandı.', 'critical');
            if (!isLiveStreamConnected()) {
                setTimeout(() => {
                    fetchState();
                    fetchWorkforceOverview();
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
            playAlertTone('success');
            const isIzmirRoute =
                fromCity.toLocaleLowerCase('tr-TR').includes('izmir') ||
                toCity.toLocaleLowerCase('tr-TR').includes('izmir');
            showToast(
                'Sevkiyat Emri Onaylandı',
                `${fromCity || 'Donör Fabrika'} ➔ ${toCity || 'Kocaeli'} güzergahında ekspres taşıma aracı yola çıktı!`,
                'success'
            );
            if (!isLiveStreamConnected()) {
                await fetchState();
                await fetchRadar();
            }
            if (isIzmirRoute) {
                focusMapOn(39.65, 28.25, 7);
            } else {
                focusMapOn(40.52, 29.22, 9);
            }
        } else {
            playAlertTone('critical');
            showToast('Onay Hatası', await parseApiError(res, 'Malzeme transferi onaylanamadı.'), 'critical');
        }
    } catch (e) {
        console.error(e);
        showToast('Bağlantı Hatası', 'Sunucuya ulaşılamadı.', 'critical');
    }
}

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
            playAlertTone('success');
            showToast('Personel Görevlendirme Onaylandı', 'Uzman operatör ekibi hedef fabrikaya sevk edildi.', 'success');
            if (!isLiveStreamConnected()) {
                await fetchState();
                await fetchWorkforceOverview();
                await fetchRadar();
            }
            focusMapOn(39.9, 28.6, 7);
        } else {
            playAlertTone('critical');
            showToast('Onay Hatası', await parseApiError(res, 'Personel görevlendirme onaylanamadı.'), 'critical');
        }
    } catch (e) {
        console.error(e);
        showToast('Bağlantı Hatası', 'Sunucuya ulaşılamadı.', 'critical');
    }
}

function openResetConfirmModal() {
    const modal = document.getElementById('reset-confirm-modal');
    if (!modal) return;
    modal.classList.remove('hidden');
    modal.classList.add('flex');
    // Focus the safe choice so Enter never resets by accident.
    document.getElementById('reset-cancel-btn')?.focus();
}

function closeResetConfirmModal() {
    const modal = document.getElementById('reset-confirm-modal');
    if (!modal) return;
    modal.classList.add('hidden');
    modal.classList.remove('flex');
}

async function triggerResetSystem() {
    closeResetConfirmModal();
    try {
        const res = await apiFetch('/api/v1/operations/reset', { method: 'POST' });
        if (res.ok) {
            playAlertTone('info');
            showToast('Operasyon Sıfırlandı', 'Tüm fabrikalar, stoklar, taşıma filosu ve personel kadroları başlangıç durumuna döndürüldü.', 'info');
            if (!isLiveStreamConnected()) {
                await fetchState();
                await fetchWorkforceOverview();
                await fetchRadar();
            }
            focusMapOn(39.75, 28.25, 7);
        } else {
            showToast('Sıfırlama Hatası', await parseApiError(res, 'Sistem sıfırlanamadı.'), 'critical');
        }
    } catch (e) {
        console.error(e);
        showToast('Bağlantı Hatası', 'Sunucuya ulaşılamadı.', 'critical');
    }
}
