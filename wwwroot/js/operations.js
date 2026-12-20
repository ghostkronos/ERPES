// Crisis centre, alerts and the operations ledger.

// ==========================================
// 7. KRİZ ÇÖZÜM MERKEZİ & AKTİF OPERASYON ÖZETİ
// ==========================================
// "From ➔ To" text for a transfer order.
function routeText(order) {
    const from = resolvePlantCity(order.fromPlant, order.fromPlantId);
    const to = resolvePlantCity(order.toPlant, order.toPlantId);
    return `${from} ➔ ${to}`;
}

// Renders [label, value, tone] triples as a metric row; callers pass already-safe markup.
function metricRow(metrics) {
    return `<dl class="metric-row">${metrics.map(([label, value, tone]) =>
        `<div><dt>${label}</dt><dd class="${tone || ''}">${value}</dd></div>`).join('')}</dl>`;
}

const TRANSPORT_LABELS = { ExpressTruck: 'Ekspres tır', ExpressVan: 'Ekspres panelvan' };
const DELAY_LABELS = { MarineLogistics: 'Deniz sevkiyatı gecikmesi', AirCargo: 'Hava kargo rötarı' };

// Cost as a share of the penalty it avoids.
function balanceBar(cost, penalty) {
    const share = penalty > 0 ? Math.min(100, cost / penalty * 100) : 100;
    return `<div class="balance" title="Maliyetin önlenen cezaya oranı" aria-hidden="true"><i style="--w:${share.toFixed(1)}%"></i></div>`;
}

// Decision card for a proposed shipment: cost, avoided penalty and approve/reject buttons.
function materialProposalCard(m, alert) {
    const fromCity = resolvePlantCity(m.fromPlant, m.fromPlantId);
    const toCity = resolvePlantCity(m.toPlant, m.toPlantId);
    const cause = DELAY_LABELS[alert?.sourceType] || 'Acil sevkiyat önerisi';
    const delay = Number(alert?.delayHours) > 0 ? ` · +${Number(alert.delayHours)} saat` : '';
    return `
        <article class="decision">
            <div class="flex items-center justify-between gap-2">
                <span class="badge badge-critical">${escapeHtml(cause)}${delay}</span>
                <span class="text-xs font-mono muted">#${Number(m.id)}</span>
            </div>
            <div class="route">
                <div><span class="eyebrow">Kaynak</span><strong>${escapeHtml(fromCity)}</strong></div>
                <span class="route-line" aria-hidden="true"></span>
                <div class="text-right"><span class="eyebrow">Hedef</span><strong>${escapeHtml(toCity)}</strong></div>
            </div>
            <h3 class="text-[13px]">${Number(m.quantity).toLocaleString('tr-TR')} ${escapeHtml(m.unit)} ${escapeHtml(m.materialName)}
                <span class="muted">· ${escapeHtml(TRANSPORT_LABELS[m.transportMode] || m.transportMode)}</span></h3>
            ${metricRow([
                ['Nakliye maliyeti', formatEur(m.estimatedCost), ''],
                ['Önlenen ceza', formatEur(m.preventedPenaltyAmount), 'text-emerald-400'],
                ['Net tasarruf', formatEur(m.preventedPenaltyAmount - m.estimatedCost),
                    m.preventedPenaltyAmount >= m.estimatedCost ? 'text-emerald-400' : 'text-rose-400']
            ])}
            ${balanceBar(Number(m.estimatedCost), Number(m.preventedPenaltyAmount))}
            ${decisionButtons(
                `<button onclick="approveMaterialTransfer(${Number(m.id)}, ${escapeAttrArg(fromCity)}, ${escapeAttrArg(toCity)})" class="btn btn-success">
                    Sevkiyatı onayla <i class="fa-solid fa-arrow-right arrow text-xs" aria-hidden="true"></i>
                </button>`,
                'MaterialTransfer', m.id, `${m.materialName} · ${routeText(m)}`, mapButton('material', [m]))}
        </article>`;
}

// One decision card per target plant, listing every proposed worker.
function workerProposalCard(group) {
    const primary = group[0];
    const targetCity = resolvePlantCity(primary.toPlant, primary.toPlantId);
    const total = (key) => group.reduce((sum, w) => sum + Number(w[key] || 0), 0);
    const people = group.map(w => `
        <li>
            <span class="text-[13px]">${escapeHtml(w.worker?.fullName || 'Uzman Operatör')}</span>
            <span class="text-xs muted">${escapeHtml(w.worker?.roleOrSkill || 'Uzman')} · ${escapeHtml(resolvePlantCity(w.fromPlant, w.fromPlantId))} · Yetkinlik ${Number(w.worker?.skillScore || 0)}</span>
        </li>`).join('');

    return `
        <article class="decision">
            <div class="flex items-center justify-between gap-2">
                <span class="badge badge-warning">Personel takviyesi önerisi</span>
                <span class="text-xs muted">${group.length} kişi</span>
            </div>
            <h3 class="text-[22px] font-light tracking-tight mt-4 mb-2">${escapeHtml(targetCity)} tesisine geçici görevlendirme</h3>
            <ul class="people">${people}</ul>
            ${metricRow([
                ['7 günlük maliyet', formatEur(total('estimatedCost')), ''],
                ['Önlenen ceza', formatEur(total('preventedPenaltyAmount')), 'text-emerald-400'],
                ['Net tasarruf', formatEur(total('preventedPenaltyAmount') - total('estimatedCost')), 'text-emerald-400']
            ])}
            ${balanceBar(total('estimatedCost'), total('preventedPenaltyAmount'))}
            ${decisionButtons(
                `<button onclick="approveWorkerTransfer(${Number(primary.id)})" class="btn btn-warning">
                    Görevlendirmeyi onayla <i class="fa-solid fa-arrow-right arrow text-xs" aria-hidden="true"></i>
                </button>`,
                'WorkerTransfer', primary.id, `${targetCity} tesisine ${group.length} kişilik görevlendirme`, mapButton('worker', group))}
        </article>`;
}

// Opens the map on the routes of the given orders; changes nothing, so every role can use it.
function mapButton(kind, orders) {
    return `<button type="button" onclick="showOrdersOnMap('${kind}', [${orders.map(o => Number(o.id)).join(', ')}])" class="btn btn-secondary">
                <i class="fa-solid fa-map-location-dot" aria-hidden="true"></i> Haritada göster
            </button>`;
}

// Approve and reject buttons (operators only), then the map button.
function decisionButtons(approveButton, actionType, orderId, label, mapControl) {
    return `
        <div class="flex flex-wrap items-center justify-between gap-2">
            <div data-needs="operator" class="flex flex-wrap gap-2">
                ${approveButton}
                <button onclick="openRejectModal(${escapeAttrArg(actionType)}, ${Number(orderId)}, ${escapeAttrArg(label)})" class="btn btn-secondary">
                    <i class="fa-solid fa-ban" aria-hidden="true"></i> Reddet
                </button>
            </div>
            ${mapControl}
        </div>`;
}

// Compact card for a shipment or crew that is already under way.
function inProgressCard(tone, badge, title, detail, mapControl = '') {
    return `
        <article class="item-card" data-tone="${tone}">
            <div class="flex flex-wrap items-center justify-between gap-2">
                <span class="badge badge-${tone}">${badge}</span>
                <span class="text-xs text-zinc-400">${escapeHtml(detail)}</span>
            </div>
            <div class="flex flex-wrap items-center justify-between gap-2 mt-2">
                <p class="text-[13px] font-medium text-white">${escapeHtml(title)}</p>
                ${mapControl}
            </div>
        </article>`;
}

// Builds the decision list: proposals first, then in-progress cards and threshold warnings.
function renderPrescriptiveDecisionCenter(materialTransfers, workerTransfers, alerts) {
    const container = document.getElementById('prescriptive-action-container');
    if (!container) return;

    const proposedMaterials = materialTransfers.filter(m => m.status === 'Proposed');
    const inTransitMaterials = materialTransfers.filter(m => m.status === 'InTransit');
    const proposedWorkers = workerTransfers.filter(w => w.status === 'Proposed');
    const inTransitWorkers = workerTransfers.filter(w => w.status === 'InTransit');

    // Pending decisions first: one card per shipment, one per target plant for staff.
    const cards = proposedMaterials.map(m =>
        materialProposalCard(m, (alerts || []).find(a => a.associatedMaterialTransferOrderId === m.id)));

    // Group proposed workers by target plant.
    const workersByTarget = new Map();
    proposedWorkers.forEach(w => {
        if (!workersByTarget.has(w.toPlantId)) workersByTarget.set(w.toPlantId, []);
        workersByTarget.get(w.toPlantId).push(w);
    });
    workersByTarget.forEach(group => cards.push(workerProposalCard(group)));

    // Shipments in transit.
    inTransitMaterials.forEach(m => cards.push(inProgressCard('success', 'Sevkiyat yolda',
        `${routeText(m)} · ${Number(m.quantity).toLocaleString('tr-TR')} ${m.unit} ${m.materialName}`,
        m.preventedPenaltyAmount > 0 ? `${formatEur(m.preventedPenaltyAmount)} ceza önlendi` : 'Elle gönderim', mapButton('material', [m]))));

    // Workers travelling or on site, grouped by route.
    [['Personel yolda', inTransitWorkers],
        ['Personel görevde', workerTransfers.filter(w => w.status === 'OnSite')]].forEach(([label, orders]) => {
        if (orders.length === 0) return;
        const routes = [...new Set(orders.map(routeText))].join(', ');
        cards.push(inProgressCard('info', label, routes, `${orders.length} kişi`,
            orders === inTransitWorkers ? mapButton('worker', orders) : '')); // people on site have no route
    });

    // Listed under any in-transit cards too, so the header warning always has its details.
    const breaches = getThresholdBreaches(currentState?.plants);
    if (proposedMaterials.length === 0 && proposedWorkers.length === 0 && breaches.length > 0) {
        cards.push(`
            <article class="item-card" data-tone="warning">
                <h3 class="text-sm font-semibold text-amber-200">Eşik dışı değerler</h3>
                <ul class="mt-2 space-y-1 text-[13px] text-zinc-300 leading-relaxed list-disc pl-4">
                    ${breaches.map(b => `<li>${escapeHtml(b)}</li>`).join('')}
                </ul>
                <p class="text-xs text-zinc-400 mt-2">Bu değerler için henüz açık bir transfer önerisi yok.</p>
            </article>`);
    }

    syncList(container, cards.length > 0 ? cards : [stateBlock('fa-shield-halved', 'Bekleyen karar yok',
            'Tüm tesisler ve tedarik hatları dengede.<span data-needs="admin"> Senaryo denemek için <a href="#/simulasyon" class="text-sky-400 hover:text-sky-300">Simülasyon</a> sayfasını açın.</span>',
            'text-emerald-400')]);

    renderAlertFeed(alerts);
}

// Latest 8 alerts as a feed.
function renderAlertFeed(alerts) {
    const list = document.getElementById('recent-alerts-list');
    if (!list) return;

    if (!alerts || alerts.length === 0) {
        syncList(list, [stateBlock('fa-bell-slash', 'Henüz bildirim yok')]);
        return;
    }

    syncList(list, alerts.slice(0, 8).map(a => {
        const tone = a.isResolved ? 'neutral' : a.severity === 'Critical' ? 'critical' : 'warning';
        return `
            <article class="event" data-tone="${tone}">
                <i aria-hidden="true"></i>
                <div class="min-w-0">
                    <h3 class="text-[13px]">${escapeHtml(cleanTitle(a.title))}</h3>
                    <p class="text-xs muted mt-1 mb-1.5 leading-relaxed">${escapeHtml(a.description)}</p>
                    <span class="badge badge-${tone}">${a.isResolved ? 'Kapatıldı' : 'Aktif'}</span>
                </div>
                <time class="text-xs font-mono muted">${formatAssignmentTime(a.createdAt)}</time>
            </article>`;
    }));
}

// Badge for a finished order status.
function closedBadge(status) {
    if (status === 'Rejected') return '<span class="badge badge-critical">Reddedildi</span>';
    const label = status === 'Delivered' ? 'Teslim edildi' : status === 'Recalled' ? 'Geri çağrıldı' : 'Tamamlandı';
    return `<span class="badge badge-neutral">${label}</span>`;
}

// One ledger row; kind and status are data attributes read by the filter.
function ledgerRow({ kind, status, tone, icon, title, detail, action }) {
    return `
        <div data-ledger-kind="${kind}" data-ledger-status="${escapeHtml(status)}"
             class="item-card flex flex-wrap items-center justify-between gap-3" data-tone="${tone}">
            <div class="flex items-start gap-3 min-w-0 flex-1 basis-64">
                <i class="fa-solid ${icon} text-zinc-400 mt-1 w-4 text-center" aria-hidden="true"></i>
                <div class="min-w-0">
                    <div class="text-[13px] font-semibold text-white">${escapeHtml(title)}</div>
                    <div class="text-xs text-zinc-400 mt-0.5">${escapeHtml(detail)}</div>
                </div>
            </div>
            <div class="flex flex-wrap items-center gap-2">${action}</div>
        </div>`;
}

// Waiting label plus the same decision buttons as the crisis page.
function ledgerDecision(approveCall, actionType, orderId, label) {
    return `<span class="badge badge-warning">Onay bekliyor</span>
        <button type="button" data-needs="operator" onclick="${approveCall}" class="btn btn-primary">Onayla</button>
        <button type="button" data-needs="operator" onclick="openRejectModal(${escapeAttrArg(actionType)}, ${Number(orderId)}, ${escapeAttrArg(label)})" class="btn btn-secondary">Reddet</button>`;
}

// Rebuilds the operations ledger from material and worker orders.
function renderActiveOperationsSummary(materialTransfers, workerTransfers) {
    const container = document.getElementById('active-operations-summary');
    if (!container) return;

    const rows = [];

    // Material orders.
    (materialTransfers || []).forEach(m => {
        const fromCity = resolvePlantCity(m.fromPlant, m.fromPlantId);
        const toCity = resolvePlantCity(m.toPlant, m.toPlantId);
        const isProposed = m.status === 'Proposed';
        const isMoving = m.status === 'InTransit';

        rows.push(ledgerRow({
            kind: 'material',
            status: m.status === 'Delivered' ? 'Completed' : m.status,
            tone: isProposed ? 'warning' : isMoving ? 'success' : 'neutral',
            icon: 'fa-truck-fast',
            title: `${m.materialName} · ${Number(m.quantity).toLocaleString('tr-TR')} ${m.unit}`,
            detail: `${routeText(m)} · Maliyet ${formatEur(m.estimatedCost)} · Önlenen ceza ${formatEur(m.preventedPenaltyAmount)}`,
            action: isProposed
                ? ledgerDecision(`approveMaterialTransfer(${Number(m.id)}, ${escapeAttrArg(fromCity)}, ${escapeAttrArg(toCity)})`,
                    'MaterialTransfer', m.id, `${m.materialName} · ${routeText(m)}`)
                : isMoving
                ? '<span class="badge badge-success">Yolda</span>'
                : closedBadge(m.status)
        }));
    });

    // Worker orders (cancelled ones are not listed).
    (workerTransfers || []).forEach(o => {
        if (o.status === 'Cancelled') return;
        const isProposed = o.status === 'Proposed';
        const isActive = OPEN_ASSIGNMENT_STATUSES.includes(o.status);
        const until = formatAssignmentTime(o.status === 'InTransit' ? o.arrivesAt : o.endDate);
        const progress = o.status === 'InTransit'
            ? `Yolda${until ? ` (varış ${until})` : ''}`
            : `Görevde${until ? ` (dönüş ${until})` : ''}`;

        rows.push(ledgerRow({
            kind: 'worker',
            status: o.status === 'Recalled' ? 'Completed' : o.status, // listed with the closed ones
            tone: isProposed ? 'warning' : isActive ? 'info' : 'neutral',
            icon: 'fa-user-check',
            title: `${o.worker?.fullName || 'Uzman Operatör'} · ${o.worker?.roleOrSkill || 'Uzman'}`,
            detail: `${routeText(o)} · ${o.reason}`,
            action: isProposed
                // A rejection covers every open proposal for that plant, so its label counts them.
                ? ledgerDecision(`approveWorkerTransfer(${Number(o.id)})`, 'WorkerTransfer', o.id,
                    `${resolvePlantCity(o.toPlant, o.toPlantId)} tesisine ${workerTransfers.filter(t => t.status === 'Proposed' && t.toPlantId === o.toPlantId).length} kişilik görevlendirme`)
                : isActive
                ? `<div class="flex flex-wrap items-center gap-2"><span class="badge badge-info">${escapeHtml(progress)}</span>${recallButton(o)}</div>`
                : closedBadge(o.status)
        }));
    });

    // Write the rows, then re-apply the filters.
    syncList(container, rows.length > 0 ? rows
        : [stateBlock('fa-clipboard-list', 'Henüz kayıt yok', 'Onaylanan sevkiyat ve görevlendirmeler burada listelenir.')]);
    applyLedgerFilter();
}

// Rows are re-rendered on every state update, so the filter is re-applied after each render.
function applyLedgerFilter() {
    const kind = document.getElementById('ledger-kind').value;
    const status = document.getElementById('ledger-status').value;
    const query = foldText(document.getElementById('ledger-search').value.trim());
    const rows = [...document.querySelectorAll('#active-operations-summary [data-ledger-kind]')];

    let visible = 0;
    rows.forEach(row => {
        const show = (kind === 'all' || row.dataset.ledgerKind === kind) &&
            (status === 'all' || row.dataset.ledgerStatus === status) &&
            (!query || foldText(row.textContent).includes(query));
        row.classList.toggle('hidden', !show);
        if (show) visible++;
    });
    document.getElementById('ledger-no-match').classList.toggle('hidden', rows.length === 0 || visible > 0);
}

// Reads the error message from a JSON body; appends the HTTP status when it cannot be parsed.
async function parseApiError(res, fallback) {
    try {
        const data = await res.json();
        return data?.error || data?.message || fallback;
    } catch (_) {
        return `${fallback} (HTTP ${res.status})`;
    }
}

// True while the SignalR connection is up (pushes then replace manual refreshes).
function isLiveStreamConnected() {
    return Boolean(connection && window.signalR && connection.state === signalR.HubConnectionState.Connected);
}
