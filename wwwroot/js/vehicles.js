// Vehicle detail panel.

// Waiting state and its reason, shown on top of an affected unit's panel.
function holdNotice(unit) {
    if (!isAffectedUnit(unit)) return '';
    const now = demoNow();
    const from = Date.parse(unit.heldFrom);
    const until = Date.parse(unit.heldUntil);
    const state = !until ? 'Olaydan etkileniyor'
        : now < from ? `${formatDemoSpan(from - now)} sonra beklemeye girecek`
        : now < until ? `Beklemede · ${formatDemoSpan(until - now)} kaldı`
        : 'Bekleme sona erdi';
    const reasons = (currentRadar?.events || [])
        .filter(e => (e.affectedUnitCodes || []).includes(unitCode(unit)))
        .map(e => `${cleanTitle(e.title)} · ${e.locationName}`);
    return `
        <div class="item-card" data-tone="critical">
            <div class="text-[13px] font-semibold text-rose-400">${state}</div>
            ${(reasons.length > 0 ? reasons : [unit.eta]).map(r => `<div class="text-xs muted mt-1">${escapeHtml(r)}</div>`).join('')}
        </div>`;
}

// ==========================================
// 6. TAŞIMA ARACI DETAY MODALI (KARA / HAVA / DENİZ)
// ==========================================
// Fills the detail dialog for a land, air, sea or live-sea unit found in the current radar data.
function openVehicleDetailModal(type, code) {
    const modal = document.getElementById('vehicle-detail-modal');
    const iconBox = document.getElementById('veh-modal-icon-box');
    const iconEl = document.getElementById('veh-modal-icon');
    const catEl = document.getElementById('veh-modal-category');
    const titleEl = document.getElementById('veh-modal-title');
    const bodyEl = document.getElementById('veh-modal-body');
    const focusBtn = document.getElementById('veh-modal-focus-btn');

    if (!modal || !bodyEl) return;
    let unit = null;

    // Land vehicle: header styling, detail body and the map focus button.
    if (type === 'land') {
        const lv = (currentRadar?.landVehicles || []).find(x => x.vehicleCode === code);
        if (!lv) return;
        unit = lv;

        iconBox.className = 'w-10 h-10 rounded-xl bg-emerald-500/20 border border-emerald-500/40 flex items-center justify-center text-emerald-300 text-lg';
        iconEl.className = `fa-solid ${isShuttleUnit(lv) ? 'fa-van-shuttle' : 'fa-truck-fast'}`;
        catEl.className = 'text-[11px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded bg-emerald-950 text-emerald-300 border border-emerald-700';
        catEl.innerText = 'KARA LOJİSTİK VE TAŞIMA ARACI';
        titleEl.innerText = `${lv.plateNumber} — ${lv.vehicleType}`;

        bodyEl.innerHTML = `
            <div class="grid grid-cols-2 gap-2.5 bg-zinc-950 p-3 rounded-xl border border-zinc-800">
                <div>
                    <div class="text-[11px] text-zinc-400">Araç Kodu / Plaka</div>
                    <div class="font-semibold text-white font-mono">${escapeHtml(lv.vehicleCode)} • ${escapeHtml(lv.plateNumber)}</div>
                </div>
                <div>
                    <div class="text-[11px] text-zinc-400">Sürücü & İletişim</div>
                    <div class="font-semibold text-white">${escapeHtml(lv.driverName)}</div>
                    <div class="text-[11px] text-sky-300 font-mono">${escapeHtml(lv.driverPhone)}</div>
                </div>
            </div>
            <div class="p-3 rounded-xl bg-zinc-950 border border-zinc-800 space-y-2">
                <div>
                    <div class="text-[11px] text-zinc-400">Taşınan Kaynak / Yük</div>
                    <div class="font-semibold text-sky-300 text-sm">${escapeHtml(lv.cargoDescription)}</div>
                    <div class="text-[13px] text-white font-mono mt-0.5">Miktar: ${escapeHtml(lv.quantityText)}</div>
                </div>
                <div class="pt-2 border-t border-zinc-800/80 grid grid-cols-2 gap-2">
                    <div>
                        <div class="text-[11px] text-zinc-400">Çıkış Noktası</div>
                        <div class="font-semibold text-zinc-200">${escapeHtml(lv.originLocation)}</div>
                    </div>
                    <div>
                        <div class="text-[11px] text-zinc-400">Varış tesisi</div>
                        <div class="font-semibold text-white">${escapeHtml(lv.destinationLocation)}</div>
                    </div>
                </div>
            </div>
            <div class="grid grid-cols-3 gap-2 text-center bg-zinc-950 p-2.5 rounded-xl border border-zinc-800">
                <div>
                    <div class="text-[11px] text-zinc-400">Anlık Hız</div>
                    <div class="font-mono font-semibold text-white">${Number(lv.speedKmh)} km/s</div>
                </div>
                <div class="border-x border-zinc-800">
                    <div class="text-[11px] text-zinc-400">Konum Koordinatı</div>
                    <div class="font-mono font-semibold text-zinc-200">${Number(lv.latitude).toFixed(3)}, ${Number(lv.longitude).toFixed(3)}</div>
                </div>
                <div>
                    <div class="text-[11px] text-zinc-400">Tahmini Varış</div>
                    <div class="font-semibold ${isAffectedUnit(lv) ? 'text-rose-400' : 'text-emerald-400'}">${escapeHtml(lv.eta)}</div>
                </div>
            </div>
            ${lv.traffic ? `<div class="text-xs muted text-center">${escapeHtml(lv.traffic)}</div>` : ''}
        `;

        focusBtn.onclick = () => {
            closeVehicleDetailModal();
            showOnMap(lv.latitude, lv.longitude, 9);
        };
    } else if (type === 'air') {
        // Aircraft: supply flight panel (outside carriers), replaced by a facts list for unrelated traffic.
        const a = (currentRadar?.aircraft || []).find(x => x.callsign === code);
        if (!a) return;
        unit = a;

        iconBox.className = 'w-10 h-10 rounded-xl bg-amber-500/20 border border-amber-500/40 flex items-center justify-center text-amber-300 text-lg';
        iconEl.className = 'fa-solid fa-plane-up';
        catEl.className = 'text-[11px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded bg-amber-950 text-amber-300 border border-amber-700';
        catEl.innerText = 'HAVA KARGO TAŞIMA ARACI';
        titleEl.innerText = `${a.callsign} — Hava Kargo Seferi`;

        bodyEl.innerHTML = `
            <div class="grid grid-cols-2 gap-2.5 bg-zinc-950 p-3 rounded-xl border border-zinc-800">
                <div>
                    <div class="text-[11px] text-zinc-400">Uçuş Kodu / Kayıt</div>
                    <div class="font-semibold text-white font-mono">${escapeHtml(a.callsign)} (${escapeHtml(a.icao24)})</div>
                </div>
                <div>
                    <div class="text-[11px] text-zinc-400">Taşıyıcı ve kaptan</div>
                    <div class="font-semibold text-white">${escapeHtml(a.pilotOrOperator || 'Hava kargo firması')}</div>
                    <div class="text-[11px] text-amber-300">${escapeHtml(a.originCountry)}</div>
                </div>
            </div>
            <div class="p-3 rounded-xl bg-zinc-950 border border-zinc-800 space-y-2">
                <div>
                    <div class="text-[11px] text-zinc-400">Taşınan Kritik Komponent</div>
                    <div class="font-semibold text-sky-300 text-sm">${escapeHtml(a.cargoType)}</div>
                </div>
                <div class="pt-2 border-t border-zinc-800/80 grid grid-cols-2 gap-2">
                    <div>
                        <div class="text-[11px] text-zinc-400">Kalkış Havalimanı</div>
                        <div class="font-semibold text-zinc-200">${escapeHtml(a.originAirport || 'Avrupa Kargo Hub')}</div>
                    </div>
                    <div>
                        <div class="text-[11px] text-zinc-400">Hedef Tesis & Havalimanı</div>
                        <div class="font-semibold text-white">${escapeHtml(a.destinationAirport)}</div>
                        <div class="text-[11px] text-sky-400">${escapeHtml(a.targetPlantName)}</div>
                    </div>
                </div>
            </div>
            <div class="grid grid-cols-3 gap-2 text-center bg-zinc-950 p-2.5 rounded-xl border border-zinc-800">
                <div>
                    <div class="text-[11px] text-zinc-400">Seyir İrtifası</div>
                    <div class="font-mono font-semibold text-white">${Number(a.altitudeMeters)} m</div>
                </div>
                <div class="border-x border-zinc-800">
                    <div class="text-[11px] text-zinc-400">Hız / Yön</div>
                    <div class="font-mono font-semibold text-zinc-200">${Number(a.velocityKnots)} kn (${Number(a.heading)}°)</div>
                </div>
                <div>
                    <div class="text-[11px] text-zinc-400">Sevkiyat Durumu</div>
                    <div class="font-semibold ${a.status === 'Critical' ? 'text-rose-400' : 'text-emerald-400'}">${escapeHtml(a.eta)}</div>
                </div>
            </div>
        `;

        // A live cargo flight has flight data only: no load, plant or destination.
        if (!a.isCompanyFleet) {
            catEl.innerText = 'CANLI KARGO UÇUŞU';
            titleEl.innerText = `${a.callsign} — ${a.operatorName || 'Kargo uçuşu'}`;
            const facts = [
                ['Uçuş kodu', `${a.callsign} (${a.icao24})`],
                ['Kargo operatörü', a.operatorName || '—'],
                ['Uçak tipi', a.aircraftType || '—'],
                ['Kuyruk tescili', a.registration || '—'],
                ['İrtifa', `${Number(a.altitudeMeters)} m`],
                ['Hız / yön', `${Number(a.velocityKnots)} kn (${Number(a.heading)}°)`]
            ];
            bodyEl.innerHTML = `
                <dl class="grid grid-cols-2 gap-3 bg-zinc-950 p-3 rounded-xl border border-zinc-800">
                    ${facts.map(([label, value]) => `<div><dt class="text-xs text-zinc-400">${label}</dt><dd class="font-semibold text-white font-mono">${escapeHtml(value)}</dd></div>`).join('')}
                </dl>
                <p class="text-xs text-zinc-400 leading-relaxed">Açık ADS-B verisi; uçuş, çağrı kodundan kargo seferi olarak tanınır. Tedarik ağımızın parçası değildir; yük ve rota bilgisi yoktur.</p>`;
        }

        focusBtn.onclick = () => {
            closeVehicleDetailModal();
            showOnMap(a.latitude, a.longitude, 8);
        };
    } else if (type === 'sea') {
        // Outside carrier's container ship bringing stock.
        const v = (currentRadar?.vessels || []).find(x => x.mmsi === code);
        if (!v) return;
        unit = v;

        iconBox.className = 'w-10 h-10 rounded-xl bg-blue-500/20 border border-blue-500/40 flex items-center justify-center text-blue-300 text-lg';
        iconEl.className = 'fa-solid fa-ship';
        catEl.className = 'text-[11px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded bg-blue-950 text-blue-300 border border-blue-700';
        catEl.innerText = 'DENİZ KONTEYNER GEMİSİ';
        titleEl.innerText = `${v.vesselName} (${v.flag})`;

        bodyEl.innerHTML = `
            <div class="grid grid-cols-2 gap-2.5 bg-zinc-950 p-3 rounded-xl border border-zinc-800">
                <div>
                    <div class="text-[11px] text-zinc-400">Gemi Adı & Deniz Kodu</div>
                    <div class="font-semibold text-white font-mono">${escapeHtml(v.vesselName)} • ${escapeHtml(v.mmsi)}</div>
                </div>
                <div>
                    <div class="text-[11px] text-zinc-400">Taşıyıcı ve kaptan</div>
                    <div class="font-semibold text-white">${escapeHtml(v.captainOrAgency || 'Deniz Lojistik Hattı')}</div>
                </div>
            </div>
            <div class="p-3 rounded-xl bg-zinc-950 border border-zinc-800 space-y-2">
                <div>
                    <div class="text-[11px] text-zinc-400">Konteyner Yük Manifestosu</div>
                    <div class="font-semibold text-sky-300 text-sm">${escapeHtml(v.cargoManifest)}</div>
                </div>
                <div class="pt-2 border-t border-zinc-800/80 grid grid-cols-2 gap-2">
                    <div>
                        <div class="text-[11px] text-zinc-400">Çıkış Limanı</div>
                        <div class="font-semibold text-zinc-200">${escapeHtml(v.originPort)}</div>
                    </div>
                    <div>
                        <div class="text-[11px] text-zinc-400">Varış limanı ve tesisi</div>
                        <div class="font-semibold text-white">${escapeHtml(v.destinationPort)}</div>
                        <div class="text-[11px] text-sky-400">${escapeHtml(v.targetPlantName)}</div>
                    </div>
                </div>
            </div>
            <div class="grid grid-cols-3 gap-2 text-center bg-zinc-950 p-2.5 rounded-xl border border-zinc-800">
                <div>
                    <div class="text-[11px] text-zinc-400">Gemi Hızı</div>
                    <div class="font-mono font-semibold text-white">${Number(v.speedKnots)} Deniz Mili/s</div>
                </div>
                <div class="border-x border-zinc-800">
                    <div class="text-[11px] text-zinc-400">Rota Açısı</div>
                    <div class="font-mono font-semibold text-zinc-200">${Number(v.course)}°</div>
                </div>
                <div>
                    <div class="text-[11px] text-zinc-400">Tahmini Varış (ETA)</div>
                    <div class="font-semibold ${v.status === 'StrikeAlert' ? 'text-rose-400' : 'text-emerald-400'}">${escapeHtml(v.eta)}</div>
                </div>
            </div>
        `;

        focusBtn.onclick = () => {
            closeVehicleDetailModal();
            showOnMap(v.latitude, v.longitude, 9);
        };
    } else if (type === 'live-sea') {
        // A live ship has AIS data only: no load, plant or ETA.
        const v = (currentRadar?.liveVessels || []).find(x => x.mmsi === code);
        if (!v) return;
        unit = v;

        iconBox.className = 'w-10 h-10 rounded-xl bg-blue-500/20 border border-blue-500/40 flex items-center justify-center text-blue-300 text-lg';
        iconEl.className = 'fa-solid fa-ship';
        catEl.className = 'text-[11px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded bg-blue-950 text-blue-300 border border-blue-700';
        catEl.innerText = 'CANLI GEMİ';
        titleEl.innerText = v.vesselName || `MMSI ${v.mmsi}`;

        const number = (value, suffix) => (value == null ? '—' : `${Number(value)}${suffix}`);
        // AIS time is real time, not the demo clock.
        const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(v.seenAt)) / 60000));
        const seen = Number.isNaN(minutes) ? '—'
            : minutes < 1 ? 'Az önce'
            : minutes < 60 ? `${minutes} dk önce`
            : `${Math.floor(minutes / 60)} sa ${minutes % 60} dk önce`;
        const facts = [
            ['Gemi adı', v.vesselName || '—'],
            ['MMSI', v.mmsi || '—'],
            ['Bayrak', v.flag || '—'],
            ['Uzunluk', number(v.lengthMeters, ' m')],
            ['Hız', number(v.speedKnots, ' kn')],
            ['Rota açısı', number(v.course, '°')],
            ['Bildirilen varış', v.destination || '—'],
            ['Son görülme', seen]
        ];
        bodyEl.innerHTML = `
            <dl class="grid grid-cols-2 gap-3 bg-zinc-950 p-3 rounded-xl border border-zinc-800">
                ${facts.map(([label, value]) => `<div class="min-w-0"><dt class="text-xs text-zinc-400">${label}</dt><dd class="font-semibold text-white font-mono break-words">${escapeHtml(value)}</dd></div>`).join('')}
            </dl>
            <p class="text-xs text-zinc-400 leading-relaxed">Açık AIS verisi; varış bilgisi geminin kendi bildirimidir. Tedarik ağımızın parçası değildir.</p>`;

        focusBtn.onclick = () => {
            closeVehicleDetailModal();
            showOnMap(v.latitude, v.longitude, 9);
        };
    }

    // Affected units get a hold notice and their route is highlighted on the map.
    if (unit) {
        bodyEl.insertAdjacentHTML('afterbegin', holdNotice(unit));
        selectUnitRoute(code);
    }
    setModalOpen('vehicle-detail-modal', true);
}

// Closes the vehicle detail dialog.
function closeVehicleDetailModal() {
    setModalOpen('vehicle-detail-modal', false);
}
