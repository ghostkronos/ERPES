// Crisis centre, alerts and the operations ledger.

// ==========================================
// 7. KRİZ ÇÖZÜM MERKEZİ & AKTİF OPERASYON ÖZETİ
// ==========================================
function renderPrescriptiveDecisionCenter(materialTransfers, workerTransfers, alerts) {
    const container = document.getElementById('prescriptive-action-container');
    if (!container) return;

    const proposedMaterials = materialTransfers.filter(m => m.status === 'Proposed');
    const inTransitMaterials = materialTransfers.filter(m => m.status === 'InTransit');
    const proposedWorkers = workerTransfers.filter(w => w.status === 'Proposed');
    const inTransitWorkers = workerTransfers.filter(w => w.status === 'InTransit');

    let cardsHtml = '';

    // 1. Önerilen Malzeme Sevkiyat Kararları
    proposedMaterials.forEach(m => {
        const netRoi = m.preventedPenaltyAmount - m.estimatedCost;
        const fromCity = resolvePlantCity(m.fromPlant, m.fromPlantId);
        const toCity = resolvePlantCity(m.toPlant, m.toPlantId);

        cardsHtml += `
            <div class="glass-panel rounded-2xl p-4 border-2 border-rose-500/80 shadow-xl shadow-rose-950/40 relative overflow-hidden">
                <div class="flex items-center justify-between mb-2">
                    <span class="px-2.5 py-0.5 rounded-full text-[10px] font-extrabold bg-rose-950 text-rose-300 border border-rose-500 uppercase tracking-wider flex items-center gap-1.5">
                        <span class="w-2 h-2 rounded-full bg-rose-400 animate-ping"></span>
                        Acil Kaynak Kaydırma Önerisi
                    </span>
                    <span class="text-[11px] font-mono text-slate-400">SEVKİYAT #${Number(m.id)}</span>
                </div>

                <h4 class="font-bold text-sm text-white mb-1">
                    ${escapeHtml(m.materialName)} (${escapeHtml(m.materialCode)}) — Fabrikalar Arası Sevkiyat
                </h4>
                <p class="text-xs text-slate-300 mb-3 leading-relaxed">
                    Dış tedarik gecikmesi nedeniyle <strong>${escapeHtml(m.toPlant?.name || toCity)}</strong> üretim hattında duruş riski tespit edildi.
                    En uygun emniyet stoğu <strong>${escapeHtml(m.fromPlant?.name || fromCity)}</strong> deposunda belirlendi.
                </p>

                <div class="grid grid-cols-3 gap-2 mb-3 text-center bg-slate-950/80 p-2.5 rounded-xl border border-slate-800">
                    <div>
                        <div class="text-[10px] text-slate-400">Sevk Miktarı</div>
                        <div class="text-xs font-extrabold font-mono text-cyan-300">${Number(m.quantity).toLocaleString('tr-TR')} ${escapeHtml(m.unit)}</div>
                    </div>
                    <div class="border-x border-slate-800">
                        <div class="text-[10px] text-slate-400">Nakliye Maliyeti</div>
                        <div class="text-xs font-extrabold font-mono text-amber-400">€${Number(m.estimatedCost).toLocaleString('tr-TR')}</div>
                    </div>
                    <div>
                        <div class="text-[10px] text-slate-400">Önlenen Ceza</div>
                        <div class="text-xs font-extrabold font-mono text-emerald-400">€${Number(m.preventedPenaltyAmount).toLocaleString('tr-TR')}</div>
                    </div>
                </div>

                <div class="flex items-center justify-between text-[11px] text-slate-300 mb-3 px-1">
                    <span class="font-bold text-cyan-300"><i class="fa-solid fa-route mr-1"></i> Güzergah: ${escapeHtml(fromCity)} ➔ ${escapeHtml(toCity)}</span>
                    <span class="text-emerald-400 font-bold">Net Tasarruf: +€${Number(netRoi).toLocaleString('tr-TR')}</span>
                </div>

                <button data-needs="operator" onclick="approveMaterialTransfer(${Number(m.id)}, ${escapeAttrArg(fromCity)}, ${escapeAttrArg(toCity)})"
                        class="w-full py-2.5 px-4 rounded-xl bg-gradient-to-r from-emerald-600 via-emerald-500 to-teal-500 hover:from-emerald-500 hover:to-teal-400 text-white font-extrabold text-xs uppercase tracking-wider flex items-center justify-center gap-2 shadow-lg shadow-emerald-950 transition-all cursor-pointer">
                    <i class="fa-solid fa-truck-fast"></i> Sevkiyatı Onayla ve Ekspres Aracı Yola Çıkar
                </button>
            </div>
        `;
    });

    // 2. Önerilen İş Gücü Görevlendirme Kararları (Hedef fabrikaya göre ayrı kartlar)
    if (proposedWorkers.length > 0) {
        const workersByTarget = {};
        proposedWorkers.forEach(w => {
            const key = w.toPlantId || 1;
            if (!workersByTarget[key]) workersByTarget[key] = [];
            workersByTarget[key].push(w);
        });

        Object.values(workersByTarget).forEach(group => {
            const primary = group[0];
            const targetPlantName = primary.toPlant?.name || 'Hedef Fabrika';
            const targetCityName = resolvePlantCity(primary.toPlant, primary.toPlantId);
            const roleName = primary.worker?.roleOrSkill || 'Uzman Operatör';
            const totalCost = group.reduce((acc, w) => acc + Number(w.estimatedCost || 0), 0);
            const totalSaved = group.reduce((acc, w) => acc + Number(w.preventedPenaltyAmount || 0), 0);
            const workerBadges = group.map(w =>
                `<span class="px-2 py-1 rounded-lg bg-slate-900 border border-amber-500/40 text-[11px] text-amber-200 font-medium flex items-center gap-1.5">
                    <i class="fa-solid fa-user-check text-amber-400"></i> ${escapeHtml(w.worker?.fullName || 'Uzman Operatör')}
                    <span class="text-[10px] font-mono text-cyan-300">(${escapeHtml(w.fromPlant?.city || resolvePlantCity(w.fromPlant, w.fromPlantId))} • Skor: ${Number(w.worker?.skillScore || 90)})</span>
                 </span>`
            ).join('');

            cardsHtml += `
                <div class="glass-panel rounded-2xl p-4 border-2 border-amber-500/80 shadow-xl shadow-amber-950/30">
                    <div class="flex items-center justify-between mb-2">
                        <span class="px-2.5 py-0.5 rounded-full text-[10px] font-extrabold bg-amber-950 text-amber-300 border border-amber-500 uppercase tracking-wider flex items-center gap-1.5">
                            <i class="fa-solid fa-users-gear"></i>
                            Fabrikalar Arası Uzman Personel Takviyesi
                        </span>
                        <span class="text-[11px] font-mono text-slate-400">${group.length} UZMAN PERSONEL</span>
                    </div>

                    <h4 class="font-bold text-sm text-white mb-1">
                        ${escapeHtml(targetPlantName)} — ${escapeHtml(roleName)} Görevlendirmesi
                    </h4>
                    <p class="text-xs text-slate-300 mb-2.5">
                        <strong>${escapeHtml(targetCityName)}</strong> tesisindeki iş gücü darboğazını çözmek için rotasyona uygun sözleşmesi bulunan en yüksek yetkinlikli uzmanlar belirlendi:
                    </p>

                    <div class="flex flex-wrap gap-1.5 mb-3">
                        ${workerBadges}
                    </div>

                    <div class="grid grid-cols-2 gap-2 mb-3 text-center bg-slate-950/80 p-2 rounded-xl border border-slate-800 text-xs">
                        <div>
                            <span class="text-slate-400 text-[10px] block">7 Günlük Görevlendirme & Ulaşım</span>
                            <span class="font-mono font-bold text-amber-400">€${totalCost.toLocaleString('tr-TR')}</span>
                        </div>
                        <div class="border-l border-slate-800">
                            <span class="text-slate-400 text-[10px] block">Önlenen Teslimat Cezası</span>
                            <span class="font-mono font-bold text-emerald-400">€${totalSaved.toLocaleString('tr-TR')}</span>
                        </div>
                    </div>

                    <button data-needs="operator" onclick="approveWorkerTransfer(${Number(primary.id)})"
                            class="w-full py-2.5 px-4 rounded-xl bg-gradient-to-r from-amber-600 to-orange-500 hover:from-amber-500 hover:to-orange-400 text-white font-extrabold text-xs uppercase tracking-wider flex items-center justify-center gap-2 shadow-lg transition-all cursor-pointer">
                        <i class="fa-solid fa-user-check"></i> ${group.length} Uzman Personelin Görevlendirmesini Onayla
                    </button>
                </div>
            `;
        });
    }

    // 3. Aktif Yoldaki Sevkiyatlar
    inTransitMaterials.forEach(m => {
        const fromCity = resolvePlantCity(m.fromPlant, m.fromPlantId);
        const toCity = resolvePlantCity(m.toPlant, m.toPlantId);
        cardsHtml += `
            <div class="glass-panel rounded-2xl p-3.5 border border-emerald-500/60 bg-emerald-950/15">
                <div class="flex items-center justify-between mb-1">
                    <span class="text-[10px] font-bold uppercase px-2 py-0.5 rounded bg-emerald-950 text-emerald-300 border border-emerald-500/50">
                        <i class="fa-solid fa-truck-fast mr-1"></i> EKSPRES SEVKİYAT YOLDA
                    </span>
                    <span class="text-xs font-mono font-bold text-emerald-400">+€${Number(m.preventedPenaltyAmount).toLocaleString('tr-TR')} Korundu</span>
                </div>
                <div class="text-xs font-bold text-white">
                    ${escapeHtml(fromCity)} ➔ ${escapeHtml(toCity)}: ${m.quantity} ${escapeHtml(m.unit)} ${escapeHtml(m.materialName)}
                </div>
                <div class="text-[11px] text-slate-300 mt-0.5">
                    Taşıma aracı harita üzerinde <strong>${escapeHtml(fromCity)} ➔ ${escapeHtml(toCity)}</strong> güzergahında canlı takip ediliyor.
                </div>
            </div>
        `;
    });

    if (inTransitWorkers.length > 0) {
        const sourceCities = [...new Set(inTransitWorkers.map(w => resolvePlantCity(w.fromPlant, w.fromPlantId)))].join(' / ');
        const targetCities = [...new Set(inTransitWorkers.map(w => resolvePlantCity(w.toPlant, w.toPlantId)))].join(' / ');

        cardsHtml += `
            <div class="glass-panel rounded-2xl p-3.5 border border-cyan-500/60 bg-cyan-950/15">
                <div class="flex items-center justify-between mb-1">
                    <span class="text-[10px] font-bold uppercase px-2 py-0.5 rounded bg-cyan-950 text-cyan-300 border border-cyan-500/50">
                        <i class="fa-solid fa-van-shuttle mr-1"></i> PERSONEL TRANSFERİ AKTİF
                    </span>
                    <span class="text-xs font-mono font-bold text-cyan-300">${inTransitWorkers.length} Uzman Görevde</span>
                </div>
                <div class="text-xs font-bold text-white">
                    ${escapeHtml(sourceCities)} ➔ ${escapeHtml(targetCities)}: Uzman Operatör Ekibi Görevlendirildi
                </div>
            </div>
        `;
    }

    // Listed under any in-transit cards too, so the header warning always has its details.
    const breaches = getThresholdBreaches(currentState?.plants);
    if (proposedMaterials.length === 0 && proposedWorkers.length === 0 && breaches.length > 0) {
        cardsHtml += `
            <div class="rounded-lg p-4 border border-amber-500/30 bg-amber-500/[0.06]">
                <h4 class="font-medium text-xs text-amber-200 flex items-center gap-2">
                    <i class="fa-solid fa-circle-exclamation text-amber-400"></i> Eşik Dışı Değerler
                </h4>
                <ul class="mt-2 space-y-1 text-[11px] text-zinc-300 leading-relaxed list-disc pl-4">
                    ${breaches.map(b => `<li>${escapeHtml(b)}</li>`).join('')}
                </ul>
                <p class="text-[11px] text-zinc-400 mt-2 leading-relaxed">Bu değerler için henüz açık bir transfer önerisi yok.</p>
            </div>
        `;
    }

    if (!cardsHtml) {
        cardsHtml = `
            <div class="rounded-lg p-5 text-center border border-white/[0.06] bg-zinc-900/50">
                <div class="w-9 h-9 rounded-lg bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center mx-auto mb-2.5 text-emerald-400 text-sm">
                    <i class="fa-solid fa-shield-halved"></i>
                </div>
                <h4 class="font-medium text-xs text-zinc-100">Tüm Tesisler ve Tedarik Hatları Dengede</h4>
                <p class="text-[11px] text-zinc-400 mt-1 leading-relaxed">
                    Sevkiyatlar planlanan takvimde ilerliyor. <span data-needs="admin">Senaryo denemek için <a href="#/simulasyon" class="text-sky-400 hover:text-sky-300">Simülasyon</a> sayfasını açın.</span>
                </p>
            </div>
        `;
    }

    container.innerHTML = cardsHtml;

    // Bildirim Akışı
    const alertsEl = document.getElementById('recent-alerts-list');
    if (alertsEl) {
        if (!alerts || alerts.length === 0) {
            alertsEl.innerHTML = `<div class="text-xs text-slate-500 text-center py-4">Henüz aktif operasyon uyarısı bulunmuyor.</div>`;
        } else {
            alertsEl.innerHTML = alerts.slice(0, 8).map(a => {
                const isCrit = a.severity === 'Critical';
                const badge = a.isResolved
                    ? `<span class="text-[9px] font-bold px-1.5 py-0.5 rounded bg-emerald-950 text-emerald-400 border border-emerald-700">ÇÖZÜLDÜ</span>`
                    : `<span class="text-[9px] font-bold px-1.5 py-0.5 rounded ${isCrit ? 'bg-rose-950 text-rose-300 border border-rose-600' : 'bg-amber-950 text-amber-300 border border-amber-600'}">AKTİF</span>`;

                return `
                    <div class="p-3 rounded-xl bg-slate-950/70 border ${a.isResolved ? 'border-slate-800/70 opacity-75' : isCrit ? 'border-rose-500/50' : 'border-amber-500/50'} text-xs transition-all">
                        <div class="flex items-center justify-between gap-2 mb-1">
                            <span class="font-bold text-slate-100 truncate">${escapeHtml(a.title)}</span>
                            <div class="flex items-center gap-1.5 shrink-0">
                                ${badge}
                                <span class="text-[10px] font-mono text-slate-500">${new Date(a.createdAt).toLocaleTimeString('tr-TR')}</span>
                            </div>
                        </div>
                        <p class="text-[11px] text-slate-400 leading-snug">${escapeHtml(a.description)}</p>
                    </div>
                `;
            }).join('');
        }
    }
}

function renderActiveOperationsSummary(materialTransfers, workerTransfers) {
    const container = document.getElementById('active-operations-summary');
    if (!container) return;

    const rows = [];

    (materialTransfers || []).forEach(m => {
        const fromCity = resolvePlantCity(m.fromPlant, m.fromPlantId);
        const toCity = resolvePlantCity(m.toPlant, m.toPlantId);
        const isProp = m.status === 'Proposed';

        rows.push(`
            <div data-ledger-kind="material" data-ledger-status="${m.status === 'Delivered' ? 'Completed' : escapeHtml(m.status)}" class="p-3 rounded-xl bg-slate-950/80 border ${isProp ? 'border-amber-500/60' : 'border-emerald-500/50'} flex flex-wrap items-center justify-between gap-3 text-xs">
                <div class="flex items-center gap-3">
                    <div class="w-9 h-9 rounded-xl ${isProp ? 'bg-amber-500/20 text-amber-400' : 'bg-emerald-500/20 text-emerald-400'} flex items-center justify-center">
                        <i class="fa-solid fa-truck-fast"></i>
                    </div>
                    <div>
                        <div class="font-bold text-white flex items-center gap-2">
                            <span>Malzeme Sevkiyatı: ${escapeHtml(m.materialName)} (${Number(m.quantity)} ${escapeHtml(m.unit)})</span>
                            <span class="text-[10px] font-bold px-2 py-0.5 rounded bg-slate-900 text-cyan-300 border border-slate-700">
                                ${escapeHtml(fromCity)} ➔ ${escapeHtml(toCity)}
                            </span>
                        </div>
                        <div class="text-[11px] text-slate-400 mt-0.5">
                            Sevkiyat Maliyeti: €${Number(m.estimatedCost).toLocaleString('tr-TR')} • Önlenen Gecikme Cezası: €${Number(m.preventedPenaltyAmount).toLocaleString('tr-TR')}
                        </div>
                    </div>
                </div>
                <div>
                    ${isProp ? `
                        <button data-needs="operator" onclick="approveMaterialTransfer(${Number(m.id)}, ${escapeAttrArg(fromCity)}, ${escapeAttrArg(toCity)})"
                                class="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs cursor-pointer">
                            <i class="fa-solid fa-check mr-1"></i> Onayla & Başlat
                        </button>
                    ` : `
                        <span class="px-2.5 py-1 rounded-lg bg-emerald-950 text-emerald-300 border border-emerald-600/50 font-bold text-[11px]">
                            <i class="fa-solid fa-route mr-1"></i> Araç Yolda (${escapeHtml(fromCity)} ➔ ${escapeHtml(toCity)})
                        </span>
                    `}
                </div>
            </div>
        `);
    });

    (workerTransfers || []).forEach(o => {
        if (o.status === 'Cancelled') return;
        const fromCity = resolvePlantCity(o.fromPlant, o.fromPlantId);
        const toCity = resolvePlantCity(o.toPlant, o.toPlantId);
        const isProp = o.status === 'Proposed';
        const isActive = o.status === 'InTransit';

        rows.push(`
            <div data-ledger-kind="worker" data-ledger-status="${escapeHtml(o.status)}" class="p-3 rounded-xl bg-slate-950/80 border ${isProp ? 'border-amber-500/60' : isActive ? 'border-cyan-500/50' : 'border-slate-800'} flex flex-wrap items-center justify-between gap-3 text-xs">
                <div class="flex items-center gap-3">
                    <div class="w-9 h-9 rounded-xl ${isProp ? 'bg-amber-500/20 text-amber-400' : isActive ? 'bg-cyan-500/20 text-cyan-400' : 'bg-slate-800 text-slate-400'} flex items-center justify-center">
                        <i class="fa-solid fa-user-check"></i>
                    </div>
                    <div>
                        <div class="font-bold text-white flex items-center gap-2">
                            <span>Personel Görevlendirme: ${escapeHtml(o.worker?.fullName || 'Uzman Operatör')} (${escapeHtml(o.worker?.roleOrSkill || 'Uzman')})</span>
                            <span class="text-[10px] font-bold px-2 py-0.5 rounded bg-slate-900 text-cyan-300 border border-slate-700">
                                ${escapeHtml(fromCity)} ➔ ${escapeHtml(toCity)}
                            </span>
                        </div>
                        <div class="text-[11px] text-slate-400 mt-0.5">${escapeHtml(o.reason)}</div>
                    </div>
                </div>
                <div class="flex items-center gap-2">
                    ${isProp ? `
                        <button data-needs="operator" onclick="approveWorkerTransfer(${Number(o.id)})" class="px-3 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-extrabold text-xs cursor-pointer">
                            <i class="fa-solid fa-check mr-1"></i> Onayla & Görevlendir
                        </button>
                    ` : isActive ? `
                        <button data-needs="operator" onclick="recallWorker(${Number(o.id)})" class="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-cyan-700 text-slate-200 border border-slate-700 font-bold text-xs cursor-pointer">
                            <i class="fa-solid fa-rotate-left mr-1"></i> Görevi Tamamla & Ana Fabrikaya Döndür
                        </button>
                    ` : `
                        <span class="px-2.5 py-1 rounded-lg bg-slate-900 text-slate-400 font-semibold text-[11px]">TAMAMLANDI</span>
                    `}
                </div>
            </div>
        `);
    });

    if (rows.length === 0) {
        container.innerHTML = `<div class="text-xs text-slate-500 text-center py-4">Henüz aktif malzeme sevkiyatı veya geçici personel görevlendirmesi bulunmuyor.</div>`;
    } else {
        container.innerHTML = rows.join('');
    }
    applyLedgerFilter();
}

// Rows are re-rendered on every state update, so the filter is re-applied after each render.
function applyLedgerFilter() {
    const kind = document.getElementById('ledger-kind').value;
    const status = document.getElementById('ledger-status').value;
    const query = document.getElementById('ledger-search').value.trim().toLocaleLowerCase('tr-TR');
    const rows = [...document.querySelectorAll('#active-operations-summary [data-ledger-kind]')];

    let visible = 0;
    rows.forEach(row => {
        const show = (kind === 'all' || row.dataset.ledgerKind === kind) &&
            (status === 'all' || row.dataset.ledgerStatus === status) &&
            (!query || row.textContent.toLocaleLowerCase('tr-TR').includes(query));
        row.classList.toggle('hidden', !show);
        if (show) visible++;
    });
    document.getElementById('ledger-no-match').classList.toggle('hidden', rows.length === 0 || visible > 0);
}

async function parseApiError(res, fallback) {
    try {
        const data = await res.json();
        return data?.error || data?.message || fallback;
    } catch (_) {
        return `${fallback} (HTTP ${res.status})`;
    }
}

function isLiveStreamConnected() {
    return Boolean(connection && window.signalR && connection.state === signalR.HubConnectionState.Connected);
}
