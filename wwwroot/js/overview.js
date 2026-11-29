// Overview page summaries and the pending-recommendation badge.
// Uses currentState (app.js), escapeHtml (core.js) and getThresholdBreaches (plants.js).

// One recommendation per proposed shipment, plus one per target plant with proposed workers.
function countPendingRecommendations(state) {
    const shipments = (state.materialTransfers || []).filter(m => m.status === 'Proposed').length;
    const crews = new Set((state.workerTransfers || []).filter(w => w.status === 'Proposed').map(w => w.toPlantId)).size;
    return shipments + crews;
}

function renderOverview(state) {
    const pending = countPendingRecommendations(state);

    const badge = document.getElementById('nav-pending-badge');
    badge.textContent = pending;
    badge.classList.toggle('hidden', pending === 0);

    const stats = [
        { label: 'Aktif risk', value: Number(state.kpis?.activeCrisisCount ?? 0), tone: 'text-rose-400' },
        { label: 'Onay bekleyen', value: pending, tone: 'text-sky-400' },
        { label: 'Eşik uyarısı', value: getThresholdBreaches(state.plants).length, tone: 'text-amber-400' }
    ];
    document.getElementById('overview-status').innerHTML = stats.map(s => `
        <a href="#/kriz" class="rounded-lg bg-zinc-900/80 border border-white/[0.06] hover:border-white/[0.18] p-2.5 text-center">
            <span class="block text-xl font-semibold font-mono tabular-nums ${s.value > 0 ? s.tone : 'text-zinc-400'}">${s.value}</span>
            <span class="block text-xs text-zinc-400 mt-0.5">${s.label}</span>
        </a>`).join('');

    const statusStyles = {
        Critical: ['KRİTİK RİSK', 'bg-rose-500/15 text-rose-300 border-rose-500/30'],
        Warning: ['UYARI', 'bg-amber-500/15 text-amber-300 border-amber-500/30'],
        Normal: ['DENGELİ', 'bg-emerald-500/10 text-emerald-400 border-emerald-500/25']
    };
    document.getElementById('overview-plants').innerHTML = (state.plants || []).map(plant => {
        const [label, style] = statusStyles[plant.status] || statusStyles.Normal;
        const load = Number(plant.activeCapacityPercent);
        const bar = load > MAX_LINE_LOAD_PERCENT ? 'bg-rose-500' : load > 85 ? 'bg-amber-400' : 'bg-sky-400';
        return `
            <a href="#/tesisler" class="block rounded-lg bg-zinc-900/80 border border-white/[0.06] hover:border-white/[0.18] p-2.5">
                <span class="flex items-center justify-between gap-2">
                    <span class="text-[13px] font-medium text-zinc-100 truncate">${escapeHtml(plant.city)}</span>
                    <span class="px-2 py-0.5 rounded-md text-[11px] font-semibold border whitespace-nowrap ${style}">${label}</span>
                </span>
                <span class="flex justify-between text-xs text-zinc-400 mt-1.5">
                    <span>Hat yükü %${load.toFixed(1)}</span>
                    <span>Kadro ${Number(plant.currentWorkerCount)}/${Number(plant.requiredWorkerCount)}</span>
                </span>
                <span class="block w-full h-1 bg-zinc-800 rounded-full overflow-hidden mt-1">
                    <span class="block h-full ${bar}" style="width: ${Math.min(100, load)}%"></span>
                </span>
            </a>`;
    }).join('');
}
