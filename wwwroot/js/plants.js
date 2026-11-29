// Plant cards and threshold checks.

function getThresholdBreaches(plants) {
    const formatTr = (n) => Number(n).toLocaleString('tr-TR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
    return (plants || []).flatMap(plant => {
        const city = (plant.city || plant.name || '').split(' ')[0];
        const breaches = [];
        if (plant.activeCapacityPercent > MAX_LINE_LOAD_PERCENT) {
            breaches.push(`${city}: hat yükü %${formatTr(plant.activeCapacityPercent)} (sınır %${MAX_LINE_LOAD_PERCENT})`);
        }
        (plant.inventoryItems || [])
            .filter(item => item.timeToSurviveDays < CRITICAL_STOCK_DAYS)
            .forEach(item => breaches.push(
                `${city}: ${item.materialName} stoğu ${formatTr(item.timeToSurviveDays)} gün (eşik ${formatTr(CRITICAL_STOCK_DAYS)})`));
        return breaches;
    });
}

function switchPlantSubTab(plantCode, tabName) {
    plantSubTabs[plantCode] = tabName;
    if (currentState && currentState.plants) {
        renderPlantCards(currentState.plants);
    }
}

function getVehiclesForPlant(plantCode) {
    const land = (currentRadar?.landVehicles || []).filter(v => v.targetPlantCode === plantCode || v.sourcePlantCode === plantCode);
    const sea = (currentRadar?.vessels || []).filter(v => v.targetPlantCode === plantCode);
    const air = (currentRadar?.aircraft || []).filter(a => a.targetPlantCode === plantCode);
    return { land, sea, air, total: land.length + sea.length + air.length };
}

function getWorkersForPlant(plant) {
    const allWorkers = currentState?.mobileWorkers || workforceData?.workers || [];
    return allWorkers.filter(w => w.currentPlantId === plant.id || w.homePlantId === plant.id);
}

function renderPlantCards(plants) {
    const container = document.getElementById('plant-cards-container');
    if (!container) return;

    // The cards are rebuilt on every radar refresh: remember where each list was scrolled.
    const scrollPositions = new Map(
        [...container.querySelectorAll('[data-scroll-key]')].map(el => [el.dataset.scrollKey, el.scrollTop]));
    const focusedHandler = container.contains(document.activeElement)
        ? document.activeElement.getAttribute('onclick')
        : null;

    container.innerHTML = plants.map(plant => {
        const plantCode = plant.code || 'PLANT-A';
        const activeSubTab = plantSubTabs[plantCode] || 'vehicles';

        const isCrit = plant.status === 'Critical';
        const isWarn = plant.status === 'Warning';

        const statusBadge = isCrit
            ? `<span class="px-2 py-0.5 rounded-md text-[11px] font-semibold bg-rose-500/15 text-rose-300 border border-rose-500/30 whitespace-nowrap">KRİTİK RİSK</span>`
            : isWarn
            ? `<span class="px-2 py-0.5 rounded-md text-[11px] font-semibold bg-amber-500/15 text-amber-300 border border-amber-500/30 whitespace-nowrap">UYARI</span>`
            : `<span class="px-2 py-0.5 rounded-md text-[11px] font-semibold bg-emerald-500/10 text-emerald-400 border border-emerald-500/25 whitespace-nowrap">DENGELİ</span>`;

        const capPercent = Math.min(100, plant.activeCapacityPercent);
        const capBarColor = plant.activeCapacityPercent > 100 ? 'bg-rose-500' : plant.activeCapacityPercent > 85 ? 'bg-amber-400' : 'bg-sky-400';

        const fleet = getVehiclesForPlant(plantCode);
        const plantWorkers = getWorkersForPlant(plant);
        const activeWorkersInPlant = plantWorkers.filter(w => w.currentPlantId === plant.id);

        // Active in-transit worker transfers for this specific plant
        const incomingTransfers = (currentState?.workerTransfers || []).filter(
            t => t.toPlantId === plant.id && t.status === 'InTransit'
        );
        const outgoingTransfers = (currentState?.workerTransfers || []).filter(
            t => t.fromPlantId === plant.id && t.status === 'InTransit'
        );
        const proposedIncoming = (currentState?.workerTransfers || []).filter(
            t => t.toPlantId === plant.id && t.status === 'Proposed'
        );

        let transferBannerHtml = '';
        if (incomingTransfers.length > 0 || outgoingTransfers.length > 0 || proposedIncoming.length > 0) {
            const inBadges = incomingTransfers.map(t => {
                const fromCity = escapeHtml(t.fromPlant?.city || 'Diğer Tesis');
                return `
                    <div class="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-sky-950/90 border border-sky-500/60 text-sky-200 text-xs">
                        <div class="flex items-center gap-1.5 min-w-0">
                            <i class="fa-solid fa-van-shuttle text-sky-400"></i>
                            <span class="font-semibold text-white truncate">${escapeHtml(t.worker?.fullName || 'Uzman')}</span>
                            <span class="text-[11px] opacity-90 truncate">${fromCity} tesisinden görevde</span>
                        </div>
                        <button data-needs="operator" onclick="recallWorker(${Number(t.id)})" class="px-2 py-0.5 rounded bg-zinc-900 hover:bg-zinc-800 text-[11px] text-sky-300 border border-sky-700 shrink-0 cursor-pointer">
                            Geri Döndür
                        </button>
                    </div>
                `;
            }).join('');

            const propBadges = proposedIncoming.map(t => {
                const fromCity = escapeHtml(t.fromPlant?.city || 'Diğer Tesis');
                return `
                    <div class="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-amber-950/90 border border-amber-500/60 text-amber-200 text-xs">
                        <div class="flex items-center gap-1.5 min-w-0">
                            <i class="fa-solid fa-user-clock text-amber-400"></i>
                            <span class="font-semibold text-white truncate">${escapeHtml(t.worker?.fullName || 'Uzman')}</span>
                            <span class="text-[11px] opacity-90 truncate">${fromCity} tesisinden öneriliyor</span>
                        </div>
                        <button data-needs="operator" onclick="approveWorkerTransfer(${Number(t.id)})" class="px-2 py-0.5 rounded bg-amber-500 hover:bg-amber-400 text-zinc-950 font-semibold text-[11px] shrink-0 cursor-pointer">
                            Onayla
                        </button>
                    </div>
                `;
            }).join('');

            const outBadges = outgoingTransfers.map(t => {
                const toCity = escapeHtml(t.toPlant?.city || 'Diğer Tesis');
                return `
                    <div class="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-violet-950/70 border border-violet-500/50 text-violet-200 text-xs">
                        <div class="flex items-center gap-1.5 min-w-0">
                            <i class="fa-solid fa-route text-violet-400"></i>
                            <span class="font-semibold text-white truncate">${escapeHtml(t.worker?.fullName || 'Uzman')}</span>
                            <span class="text-[11px] opacity-90 truncate">${toCity} tesisinde</span>
                        </div>
                    </div>
                `;
            }).join('');

            transferBannerHtml = `
                <div class="mb-3 p-2.5 rounded-xl bg-zinc-950/95 border border-sky-500/40 space-y-1.5">
                    <div class="text-[11px] font-semibold uppercase tracking-wider text-sky-400 flex items-center gap-1.5">
                        <span class="w-2 h-2 rounded-full bg-sky-400 animate-ping"></span>
                        Görevlendirmeler
                    </div>
                    ${inBadges}
                    ${propBadges}
                    ${outBadges}
                </div>
            `;
        }

        // Sub-tab Content Builder
        let subTabContentHtml = '';

        if (activeSubTab === 'vehicles') {
            const landRows = fleet.land.map(lv => {
                const isEmerg = lv.status === 'EmergencyActive' || lv.status === 'WorkerShuttle';
                return `
                    <div role="button" tabindex="0" onclick="openVehicleDetailModal('land', ${escapeAttrArg(lv.vehicleCode)})"
                         class="p-2.5 rounded-lg bg-zinc-900/70 hover:bg-zinc-900 border ${isEmerg ? 'border-emerald-500/40' : 'border-white/[0.06]'} flex items-center justify-between gap-2 cursor-pointer transition-colors">
                        <div class="flex items-center gap-2.5 min-w-0">
                            <div class="w-7 h-7 rounded-md bg-emerald-500/10 border border-emerald-500/25 flex items-center justify-center text-emerald-400 shrink-0">
                                <i class="fa-solid ${lv.status === 'WorkerShuttle' ? 'fa-van-shuttle' : 'fa-truck-fast'} text-xs"></i>
                            </div>
                            <div class="min-w-0">
                                <div class="flex items-center gap-1.5">
                                    <span class="text-[11px] font-mono font-semibold px-1.5 py-0.2 rounded bg-zinc-800 text-emerald-400">KARA</span>
                                    <span class="font-medium text-[13px] text-zinc-100 truncate">${escapeHtml(lv.plateNumber)} · ${escapeHtml(lv.vehicleType)}</span>
                                </div>
                                <div class="text-xs text-zinc-400 truncate mt-0.5">${escapeHtml(lv.cargoDescription)} (${escapeHtml(lv.quantityText)})</div>
                            </div>
                        </div>
                        <div class="text-right shrink-0">
                            <span class="px-2 py-0.5 rounded text-[11px] font-mono bg-zinc-950 text-emerald-400 border border-white/[0.06] block">
                                ${escapeHtml(lv.eta)}
                            </span>
                        </div>
                    </div>
                `;
            }).join('');

            const airRows = fleet.air.map(a => {
                const isCritFlight = a.status === 'Critical';
                return `
                    <div role="button" tabindex="0" onclick="openVehicleDetailModal('air', ${escapeAttrArg(a.callsign)})"
                         class="p-2.5 rounded-lg bg-zinc-900/70 hover:bg-zinc-900 border ${isCritFlight ? 'border-rose-500/40' : 'border-white/[0.06]'} flex items-center justify-between gap-2 cursor-pointer transition-colors">
                        <div class="flex items-center gap-2.5 min-w-0">
                            <div class="w-7 h-7 rounded-md ${isCritFlight ? 'bg-rose-500/15 border-rose-500/35 text-rose-400' : 'bg-amber-500/10 border-amber-500/25 text-amber-400'} border flex items-center justify-center shrink-0">
                                <i class="fa-solid fa-plane-up text-xs"></i>
                            </div>
                            <div class="min-w-0">
                                <div class="flex items-center gap-1.5">
                                    <span class="text-[11px] font-mono font-semibold px-1.5 py-0.2 rounded bg-zinc-800 text-amber-400">HAVA</span>
                                    <span class="font-medium text-[13px] text-zinc-100 truncate">${escapeHtml(a.callsign)}</span>
                                </div>
                                <div class="text-xs text-zinc-400 truncate mt-0.5">${escapeHtml(a.cargoType)}</div>
                            </div>
                        </div>
                        <div class="text-right shrink-0">
                            <span class="px-2 py-0.5 rounded text-[11px] font-mono ${isCritFlight ? 'bg-rose-950/80 text-rose-300 border-rose-500/40' : 'bg-zinc-950 text-zinc-300 border-white/[0.06]'} border block">
                                ${escapeHtml(a.eta)}
                            </span>
                        </div>
                    </div>
                `;
            }).join('');

            const seaRows = fleet.sea.map(v => {
                const isStrike = v.status === 'StrikeAlert';
                return `
                    <div role="button" tabindex="0" onclick="openVehicleDetailModal('sea', ${escapeAttrArg(v.mmsi)})"
                         class="p-2.5 rounded-lg bg-zinc-900/70 hover:bg-zinc-900 border ${isStrike ? 'border-rose-500/40' : 'border-white/[0.06]'} flex items-center justify-between gap-2 cursor-pointer transition-colors">
                        <div class="flex items-center gap-2.5 min-w-0">
                            <div class="w-7 h-7 rounded-md ${isStrike ? 'bg-rose-500/15 border-rose-500/35 text-rose-400' : 'bg-blue-500/10 border-blue-500/25 text-blue-400'} border flex items-center justify-center shrink-0">
                                <i class="fa-solid fa-ship text-xs"></i>
                            </div>
                            <div class="min-w-0">
                                <div class="flex items-center gap-1.5">
                                    <span class="text-[11px] font-mono font-semibold px-1.5 py-0.2 rounded bg-zinc-800 text-blue-400">DENİZ</span>
                                    <span class="font-medium text-[13px] text-zinc-100 truncate">${escapeHtml(v.vesselName)}</span>
                                </div>
                                <div class="text-xs text-zinc-400 truncate mt-0.5">${escapeHtml(v.cargoManifest)}</div>
                            </div>
                        </div>
                        <div class="text-right shrink-0">
                            <span class="px-2 py-0.5 rounded text-[11px] font-mono ${isStrike ? 'bg-rose-950/80 text-rose-300 border-rose-500/40' : 'bg-zinc-950 text-zinc-300 border-white/[0.06]'} border block">
                                ${escapeHtml(v.eta)}
                            </span>
                        </div>
                    </div>
                `;
            }).join('');

            subTabContentHtml = `
                <div data-scroll-key="${escapeHtml(plantCode)}:vehicles" class="space-y-1.5 max-h-[320px] overflow-y-auto pr-1">
                    <div class="text-[11px] text-zinc-400 flex items-center justify-between px-0.5 pb-1">
                        <span>Detay için araca tıklayın</span>
                        <span class="font-mono text-zinc-400">${fleet.land.length} Kara · ${fleet.air.length} Hava · ${fleet.sea.length} Deniz</span>
                    </div>
                    ${landRows}
                    ${airRows}
                    ${seaRows}
                </div>
            `;
        } else if (activeSubTab === 'workers') {
            const sortedWorkers = [...plantWorkers].sort((a, b) => {
                const aIn = a.homePlantId !== a.currentPlantId && a.currentPlantId === plant.id ? 1 : 0;
                const bIn = b.homePlantId !== b.currentPlantId && b.currentPlantId === plant.id ? 1 : 0;
                return bIn - aIn;
            });

            const workerRows = sortedWorkers.map(w => {
                const isRotational = w.isMobilityAccepted;
                const isTransferredHere = w.homePlantId !== w.currentPlantId && w.currentPlantId === plant.id;
                const isDispatchedAway = w.homePlantId === plant.id && w.currentPlantId !== plant.id;
                const isInTransit = w.status === 'InTransit';

                const statusTag = isDispatchedAway
                    ? `<span class="text-[11px] px-1.5 py-0.5 rounded bg-violet-500/15 text-violet-300 border border-violet-500/30 font-medium">${escapeHtml(w.currentPlant?.city || 'Diğer Fabrika')} Tesisine Transfer</span>`
                    : isTransferredHere
                    ? `<span class="text-[11px] px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300 border border-sky-500/30 font-medium">${escapeHtml(w.homePlant?.city || 'Diğer Fabrika')} Tesisinden Görevde</span>`
                    : isRotational
                    ? `<span class="text-[11px] px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-400 border border-emerald-500/25">Rotasyona Uygun (€${w.mobilityAllowanceRate}/gün)</span>`
                    : `<span class="text-[11px] px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-400 border border-white/[0.06]">Sabit Kadro</span>`;

                const dispatchBtn = isRotational && !isDispatchedAway && !isTransferredHere && !isInTransit
                    ? `<button data-needs="operator" onclick="openDispatchModal(${Number(w.id)})"
                               class="px-2.5 py-1 rounded-md bg-zinc-100 hover:bg-white text-zinc-950 font-semibold text-[11px] flex items-center gap-1 cursor-pointer shrink-0">
                            <i class="fa-solid fa-paper-plane text-[11px]"></i> Görevlendir
                       </button>`
                    : isTransferredHere || isInTransit
                    ? `<span class="text-[11px] font-medium text-sky-400 shrink-0">Görevde</span>`
                    : isDispatchedAway
                    ? `<span class="text-[11px] font-medium text-violet-400 shrink-0">Transferde</span>`
                    : `<button onclick="attemptLockedWorkerDispatch(${escapeAttrArg(w.fullName)})"
                               class="px-2 py-1 rounded-md bg-zinc-900 border border-white/[0.06] text-zinc-400 text-[11px] cursor-not-allowed shrink-0">
                            <i class="fa-solid fa-lock text-[11px]"></i> Sabit
                       </button>`;

                return `
                    <div class="p-2.5 rounded-lg ${isTransferredHere ? 'bg-sky-950/20 border-sky-500/35' : isDispatchedAway ? 'bg-zinc-900/40 border-white/[0.05] opacity-75' : 'bg-zinc-900/70 border-white/[0.06]'} border flex items-center justify-between gap-2 text-[13px]">
                        <div class="min-w-0">
                            <div class="flex items-center gap-2">
                                <span class="font-medium text-zinc-100">${escapeHtml(w.fullName)}</span>
                                <span class="text-[11px] font-mono text-zinc-400">${w.skillScore}/100</span>
                            </div>
                            <div class="text-xs text-zinc-400 mt-0.5">${escapeHtml(w.roleOrSkill)}</div>
                            <div class="mt-1">${statusTag}</div>
                        </div>
                        ${dispatchBtn}
                    </div>
                `;
            }).join('');

            subTabContentHtml = `
                <div data-scroll-key="${escapeHtml(plantCode)}:workers" class="space-y-1.5 max-h-[320px] overflow-y-auto pr-1">
                    <div class="flex items-center justify-between text-[11px] text-zinc-400 px-0.5 pb-1">
                        <span>Aktif Görev Yapan: <strong class="text-zinc-200">${activeWorkersInPlant.length} Uzman</strong></span>
                        <span class="text-emerald-400 font-medium">Hedef Kadro: ${plant.requiredWorkerCount}</span>
                    </div>
                    ${workerRows}
                </div>
            `;
        } else {
            const itemsHtml = (plant.inventoryItems || []).map(item => {
                const ttsCrit = item.timeToSurviveDays < CRITICAL_STOCK_DAYS;
                return `
                    <div class="p-2.5 rounded-lg bg-zinc-900/70 border ${ttsCrit ? 'border-rose-500/35' : 'border-white/[0.06]'} flex items-center justify-between text-[13px]">
                        <div class="pr-2 min-w-0">
                            <div class="font-medium text-zinc-100 truncate">${escapeHtml(item.materialName)}</div>
                            <div class="text-[11px] text-zinc-400 mt-0.5 font-mono">${escapeHtml(item.materialCode)} · ${item.dailyConsumptionRate} ${escapeHtml(item.unit)}/gün</div>
                            <div class="text-[11px] text-zinc-400">Eşik: ${item.safetyStockThreshold} ${escapeHtml(item.unit)}</div>
                        </div>
                        <div class="text-right shrink-0">
                            <div class="font-mono font-semibold text-[13px] text-white">${Number(item.quantity).toLocaleString('tr-TR')} ${escapeHtml(item.unit)}</div>
                            <div class="text-[11px] font-medium mt-0.5 ${ttsCrit ? 'text-rose-400' : 'text-emerald-400'}">
                                ${item.timeToSurviveDays} Gün
                            </div>
                        </div>
                    </div>
                `;
            }).join('');

            subTabContentHtml = `
                <div data-scroll-key="${escapeHtml(plantCode)}:stock" class="space-y-1.5 max-h-[320px] overflow-y-auto pr-1">
                    <div class="text-[11px] text-zinc-400 px-0.5 pb-1">Emniyet Stokları</div>
                    ${itemsHtml}
                </div>
            `;
        }

        return `
            <div class="surface-card rounded-xl p-4 border ${isCrit ? 'border-rose-500/40' : isWarn ? 'border-amber-500/35' : 'border-white/[0.08]'} flex flex-col justify-between">
                <div>
                    <div class="flex items-start justify-between gap-2 mb-3">
                        <div role="button" tabindex="0" title="Haritada göster" onclick="showOnMap(${Number(plant.latitude)}, ${Number(plant.longitude)}, 9)" class="cursor-pointer group">
                            <span class="text-[11px] font-mono uppercase tracking-wider text-zinc-400 group-hover:text-sky-400 transition-colors">
                                ${escapeHtml(plant.city)}
                            </span>
                            <h3 class="font-semibold text-sm text-white group-hover:text-sky-300 transition-colors mt-0.5">${escapeHtml(plant.name)}</h3>
                        </div>
                        ${statusBadge}
                    </div>

                    <div class="grid grid-cols-2 gap-2 mb-3">
                        <div class="bg-zinc-900/80 p-2.5 rounded-lg border border-white/[0.06]">
                            <div class="flex justify-between text-xs text-zinc-400 mb-1.5">
                                <span>Hat Yükü</span>
                                <span class="font-mono font-semibold text-white">%${plant.activeCapacityPercent.toFixed(1)}</span>
                            </div>
                            <div class="w-full h-1 bg-zinc-800 rounded-full overflow-hidden">
                                <div class="${capBarColor} h-full rounded-full transition-all duration-500" style="width: ${capPercent}%"></div>
                            </div>
                        </div>
                        <div class="bg-zinc-900/80 p-2.5 rounded-lg border border-white/[0.06]">
                            <div class="flex justify-between text-xs text-zinc-400 mb-1">
                                <span>Kadro</span>
                                <span class="font-mono font-semibold text-white">${activeWorkersInPlant.length}/${plant.requiredWorkerCount}</span>
                            </div>
                            <div class="text-[11px] ${activeWorkersInPlant.length > plant.requiredWorkerCount ? 'text-emerald-400' : 'text-zinc-400'} truncate">
                                ${activeWorkersInPlant.length > plant.requiredWorkerCount
                                    ? `+${activeWorkersInPlant.length - plant.requiredWorkerCount} Destek Verebilir`
                                    : 'Vardiya Dengede'}
                            </div>
                        </div>
                    </div>

                    ${transferBannerHtml}

                    <div class="grid grid-cols-3 gap-1 bg-zinc-900/90 p-1 rounded-lg border border-white/[0.06] mb-3">
                        <button type="button" aria-pressed="${activeSubTab === 'vehicles'}" onclick="switchPlantSubTab('${plantCode}', 'vehicles')"
                                class="py-1.5 px-2 rounded-md text-xs font-medium flex items-center justify-center gap-1 transition-colors cursor-pointer ${activeSubTab === 'vehicles' ? 'bg-zinc-800 text-white' : 'text-zinc-400 hover:text-zinc-200'}">
                            Filo (${fleet.total})
                        </button>
                        <button type="button" aria-pressed="${activeSubTab === 'workers'}" onclick="switchPlantSubTab('${plantCode}', 'workers')"
                                class="py-1.5 px-2 rounded-md text-xs font-medium flex items-center justify-center gap-1 transition-colors cursor-pointer ${activeSubTab === 'workers' ? 'bg-zinc-800 text-white' : 'text-zinc-400 hover:text-zinc-200'}">
                            İşçiler (${activeWorkersInPlant.length})
                        </button>
                        <button type="button" aria-pressed="${activeSubTab === 'stock'}" onclick="switchPlantSubTab('${plantCode}', 'stock')"
                                class="py-1.5 px-2 rounded-md text-xs font-medium flex items-center justify-center gap-1 transition-colors cursor-pointer ${activeSubTab === 'stock' ? 'bg-zinc-800 text-white' : 'text-zinc-400 hover:text-zinc-200'}">
                            Stok (${(plant.inventoryItems || []).length})
                        </button>
                    </div>

                    ${subTabContentHtml}
                </div>
            </div>
        `;
    }).join('');

    container.querySelectorAll('[data-scroll-key]').forEach(el => {
        el.scrollTop = scrollPositions.get(el.dataset.scrollKey) || 0;
    });
    findByHandler(focusedHandler, container)?.focus({ preventScroll: true });
}
