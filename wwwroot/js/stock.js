// Stock page: totals, plants-by-materials matrix, manual shipment form and shipments.
// Uses apiFetch/readApiError (session.js), core.js helpers, setSelectOptions/formatAssignmentTime (workforce.js),
// inProgressCard/closedBadge/routeText/TRANSPORT_LABELS (operations.js), currentState (app.js), currentPage (router.js).

let stockRows = null;       // last answer of the inventory endpoint
let stockLoading = false;
let stockStale = false;
let stockTableHtml = '';
let stockFilter = '';       // '', 'low' or 'sendable'
let pendingStockTarget = null; // plant and material asked for before the rows were loaded
let quoteRequest = 0;
let quoteTimer = null;

const isLowStock = (row) => row.dailyConsumption > 0 && (row.daysLeft < CRITICAL_STOCK_DAYS || row.quantity < row.safetyStock);

// Entry point when the page opens.
function openStockPage() {
    renderStockShipments();
    refreshStock();
}

// Loaded only while the page is open; updates arriving during a request trigger one more.
async function refreshStock() {
    if (currentPage !== 'stok') return;
    renderStockShipments();
    if (stockLoading) {
        stockStale = true;
        return;
    }
    stockLoading = true;
    let error = null;
    try {
        const res = await apiFetch('/api/v1/inventory');
        if (res.ok) stockRows = await res.json();
        else error = await readApiError(res, 'Stok bilgisi alınamadı.');
    } catch (e) {
        console.error(e);
        error = 'Sunucuya ulaşılamadı.';
    }
    stockLoading = false;
    if (stockStale) {
        stockStale = false;
        refreshStock();
        return;
    }
    if (error) {
        setStockTable(stateBlock('fa-triangle-exclamation', 'Stok gösterilemiyor',
            `${escapeHtml(error)} <button type="button" onclick="refreshStock()" class="btn btn-secondary mt-2">Tekrar dene</button>`,
            'text-rose-400'));
        return;
    }
    renderStockSummary();
    setSelectOptions(document.getElementById('ship-material'), stockChoices('materialCode', 'materialName'));
    renderStockTable();
    if (pendingStockTarget) chooseStockTarget(...pendingStockTarget);
    else updateStockForm();
}

// Distinct [value, label] pairs of the rows, in their order.
const stockChoices = (value, label) => [...new Map(stockRows.map(r => [String(r[value]), r[label]])).entries()];

function renderStockSummary() {
    const low = stockRows.filter(isLowStock).length;
    const sendable = stockRows.filter(r => r.sendable > 0).length;
    const shortest = stockRows.filter(r => r.dailyConsumption > 0).sort((a, b) => a.daysLeft - b.daysLeft)[0];
    const orders = currentState?.materialTransfers || [];
    const moving = orders.filter(m => m.status === 'InTransit').length;
    const delivered = orders.filter(m => m.status === 'Delivered').length;
    const share = (n) => n / Math.max(1, stockRows.length) * 100;
    renderKpis('stock-summary', [
        { label: 'En kısa stok süresi', value: shortest ? `${formatNumber(shortest.daysLeft)} gün` : '—',
            colour: shortest && isLowStock(shortest) ? 'var(--warn)' : '',
            // The bar is full at two weeks of stock, as on the plants page.
            meter: shortest ? shortest.daysLeft / 14 * 100 : 0, meterColour: shortest && isLowStock(shortest) ? 'var(--warn)' : 'var(--accent)',
            left: shortest ? `${shortest.city} · ${shortest.materialName}` : '' },
        { label: 'Azalan stok', value: low, colour: low > 0 ? 'var(--warn)' : '', meter: share(stockRows.length - low),
            meterColour: low > 0 ? 'var(--warn)' : 'var(--ok)', left: `${CRITICAL_STOCK_DAYS} gün veya emniyet altı`, right: `${stockRows.length} kayıt` },
        { label: 'Fazlası olan', value: sendable, meter: share(sendable), meterColour: 'var(--ok)',
            left: 'Emniyet stoğunun üzerinde', right: `%${formatNumber(Math.round(share(sendable)))}` },
        { label: 'Yoldaki sevkiyat', value: moving, meter: moving + delivered ? delivered / (moving + delivered) * 100 : 0,
            left: 'Varışta stoğa eklenir', right: `${delivered} teslim` }
    ]);
}

// Dims the cells outside the filter, so the matrix keeps its shape.
function setStockFilter(filter) {
    stockFilter = filter;
    document.querySelectorAll('[data-stock-filter]').forEach((button, i) => {
        const active = button.dataset.stockFilter === filter;
        button.setAttribute('aria-pressed', String(active));
        if (active) button.parentElement.style.setProperty('--i', i);
    });
    markStockCells();
}

// Filter and form choice on the cells; only classes change, so both fade smoothly.
function markStockCells() {
    const { fromPlantId, toPlantId, materialCode } = stockShipment();
    document.querySelectorAll('#stock-table .stock-cell').forEach(cell => {
        const row = stockRows.find(r => r.plantId === Number(cell.dataset.plant) && r.materialCode === cell.dataset.material);
        cell.classList.toggle('dim', stockFilter === 'low' ? !isLowStock(row) : stockFilter === 'sendable' ? row.sendable <= 0 : false);
        const chosen = row.materialCode === materialCode;
        cell.dataset.role = chosen && row.plantId === fromPlantId ? 'Gönderen' : chosen && row.plantId === toPlantId ? 'Hedef' : '';
    });
}

// Swaps the table markup only when it changed.
function setStockTable(html) {
    if (html === stockTableHtml) return;
    stockTableHtml = html;
    replaceKeepingPlace(document.getElementById('stock-table'), html);
}

// One cell: quantity and days left over a meter, safety stock and what can be sent below.
function stockCell(row) {
    if (!row) return '<td class="empty muted">—</td>';
    const low = isLowStock(row);
    const used = row.dailyConsumption > 0;
    return `
        <td data-label="${escapeHtml(row.materialName)}">
            <button type="button" class="stock-cell" data-plant="${Number(row.plantId)}" data-material="${escapeHtml(row.materialCode)}"
                onclick="chooseStockCell(${Number(row.plantId)}, ${escapeAttrArg(row.materialCode)})">
                <span><b>${formatNumber(row.quantity)} ${escapeHtml(row.unit)}</b><span class="${low ? 'text-amber-400' : 'muted'}">${used ? `${formatNumber(row.daysLeft)} gün` : 'tüketim yok'}</span></span>
                <span class="meter"><i style="--w:${used ? Math.min(100, row.daysLeft / 14 * 100) : 0}%;--c:${low ? 'var(--warn)' : 'var(--accent)'}"></i></span>
                <span class="muted"><span>Emniyet ${formatNumber(row.safetyStock)}</span><span>${row.incoming > 0 ? `${formatNumber(row.incoming)} yolda`
                    : row.sendable > 0 ? `Fazla ${formatNumber(row.sendable)}` : ''}</span></span>
            </button>
        </td>`;
}

// Plants as rows, materials as columns.
function renderStockTable() {
    if (!stockRows) return;
    const materials = stockChoices('materialCode', 'materialName');
    const plants = currentState?.plants?.length ? currentState.plants.map(p => [p.id, p.city])
        : stockChoices('plantId', 'city').map(([id, city]) => [Number(id), city]);
    setStockTable(`
        <table class="stock-matrix">
            <thead><tr><th scope="col">Tesis</th>${materials.map(([, name]) => `<th scope="col">${escapeHtml(name)}</th>`).join('')}</tr></thead>
            <tbody>${plants.map(([id, city]) => `
                <tr><th scope="row">${escapeHtml(city)}</th>${materials.map(([code]) =>
                    stockCell(stockRows.find(r => r.plantId === id && r.materialCode === code))).join('')}</tr>`).join('')}
            </tbody>
        </table>`);
    markStockCells();
}

// ---------- Manual shipment ----------

// A cell that runs low becomes the target, one with a surplus the sender.
function chooseStockCell(plantId, materialCode) {
    const row = stockRows.find(r => r.plantId === plantId && r.materialCode === materialCode);
    if (isLowStock(row) || row.sendable <= 0) {
        chooseStockTarget(plantId, materialCode);
        return;
    }
    const keepTarget = document.getElementById('ship-material').value === materialCode
        ? document.getElementById('ship-to').value : '';
    document.getElementById('ship-material').value = materialCode;
    clearShipmentPlants();
    updateStockForm();
    document.getElementById('ship-from').value = String(plantId);
    updateStockForm();
    if (keepTarget && keepTarget !== String(plantId)) document.getElementById('ship-to').value = keepTarget;
    focusShipmentQuantity();
}

// Chooses the plant that needs the material; the sender with the longest supply is picked for it.
function chooseStockTarget(plantId, materialCode) {
    pendingStockTarget = null;
    document.getElementById('ship-material').value = materialCode;
    clearShipmentPlants();
    updateStockForm();
    const from = document.getElementById('ship-from');
    if (from.value === String(plantId) && from.options.length > 1) {
        from.value = from.options[1].value;
        updateStockForm();
    }
    document.getElementById('ship-to').value = String(plantId);
    focusShipmentQuantity();
}

// Opens the stock page with a plant as the target.
function planStockFor(plantId, materialCode) {
    navigateTo('stok');
    applyRoute(); // now, so the form is laid out and can be scrolled to
    if (stockRows) chooseStockTarget(plantId, materialCode);
    else pendingStockTarget = [plantId, materialCode];
}

function focusShipmentQuantity() {
    updateStockForm();
    const quantity = document.getElementById('ship-quantity');
    const top = quantity.getBoundingClientRect().top;
    if (top < 130 || top > window.innerHeight - 200) quantity.scrollIntoView({ block: 'center', behavior: 'instant' });
    quantity.focus({ preventScroll: true });
}

function clearShipmentPlants() {
    ['ship-from', 'ship-to'].forEach(id => setSelectOptions(document.getElementById(id), []));
}

// The form as the API expects it.
function stockShipment() {
    const value = (id) => document.getElementById(id).value;
    return {
        fromPlantId: Number(value('ship-from')),
        toPlantId: Number(value('ship-to')),
        materialCode: value('ship-material'),
        quantity: Number(value('ship-quantity')),
        transportMode: value('ship-mode')
    };
}

// Keeps the choices possible and asks for a new quote. The plant with the longest supply is offered
// first as sender, the one with the shortest as target.
function updateStockForm(event) {
    if (!stockRows) return;
    // Another material starts again from its own best pair.
    if (event?.target.id === 'ship-material') clearShipmentPlants();
    const material = document.getElementById('ship-material').value;
    const rows = stockRows.filter(r => r.materialCode === material);
    const supply = (r) => (r?.dailyConsumption > 0 ? r.daysLeft : Infinity);
    const bySupply = (a, b) => (supply(a) === supply(b) ? 0 : supply(a) - supply(b));
    const senders = rows.filter(r => r.sendable > 0).sort((a, b) => bySupply(b, a));
    setSelectOptions(document.getElementById('ship-from'), senders.map(r =>
        [r.plantId, `${r.city} (en fazla ${formatNumber(r.sendable)})`]));
    const from = Number(document.getElementById('ship-from').value);
    setSelectOptions(document.getElementById('ship-to'), (currentState?.plants || []).filter(p => p.id !== from)
        .map(p => ({ ...p, row: rows.find(r => r.plantId === p.id) }))
        .sort((a, b) => bySupply(a.row, b.row))
        .map(p => [p.id, `${p.city} (${p.row?.dailyConsumption > 0 ? `${formatNumber(p.row.daysLeft)} gün` : 'tüketim yok'})`]));

    const sender = senders.find(r => r.plantId === from);
    const quantity = document.getElementById('ship-quantity');
    if (sender) quantity.max = sender.sendable;
    document.getElementById('ship-limit').textContent = sender
        ? `En fazla ${formatNumber(sender.sendable)} ${sender.unit}` : 'Bu malzemede gönderilebilir fazla yok.';

    markStockCells();
    quoteRequest += 1; // an answer still on its way is for the previous form
    clearTimeout(quoteTimer);
    document.getElementById('ship-submit').disabled = true;
    const ready = sender && quantity.value !== '' && quantity.validity.valid;
    const box = document.getElementById('ship-quote');
    // The figures keep their place, so the form does not jump while a quote loads.
    const figures = [...box.querySelectorAll('dd')].map(dd => dd.textContent);
    box.innerHTML = quoteFigures(ready && figures.length ? figures : ['—', '—', '—'], '')
        + `<p class="text-xs muted">${ready ? 'Maliyet hesaplanıyor…' : 'Maliyet ve varış zamanı için miktar girin.'}</p>`;
    if (ready) quoteTimer = setTimeout(loadStockQuote, 300);
}

const quoteFigures = ([cost, benefit, net], tone) => metricRow([['Maliyet', cost, ''], ['Tahmini fayda', benefit, ''], ['Net', net, tone]]);

// Shows cost, benefit and arrival; a loss is a warning, not a stop.
async function loadStockQuote() {
    const request = quoteRequest;
    const shipment = stockShipment();
    const box = document.getElementById('ship-quote');
    try {
        const res = await apiFetch(`/api/v1/inventory/quote?${new URLSearchParams(shipment)}`);
        if (!res.ok) {
            const error = await readApiError(res, 'Maliyet hesaplanamadı.');
            if (request === quoteRequest) box.innerHTML = `<p class="text-xs text-rose-400">${escapeHtml(error)}</p>`;
            return;
        }
        const q = await res.json();
        if (request !== quoteRequest) return;
        const days = q.targetDaysAfter == null ? 'hedefte tüketim yok' : `${formatNumber(q.targetDaysAfter)} gün yeter`;
        box.innerHTML = `
            ${quoteFigures([formatEur(q.costEur), formatEur(q.benefitEur), formatEur(q.netEur)], q.netEur > 0 ? 'text-emerald-400' : 'text-rose-400')}
            <p class="text-xs muted">Varış: ${formatAssignmentTime(q.arrivesAt)} (demo saati). Varıştan sonra hedef stok ${formatNumber(q.targetAfter)} (${days}), gönderende kalan ${formatNumber(q.sourceAfter)} (emniyet stoğu ${formatNumber(q.sourceSafetyStock)}).</p>
            ${q.netEur > 0 ? '' : '<p class="text-xs text-amber-400 mt-2">Bu gönderim kârlı değil: hedefte kapattığı emniyet stoğu açığı maliyetini karşılamıyor. Yine de gönderebilirsiniz.</p>'}`;
        document.getElementById('ship-submit').disabled = false;
    } catch (e) {
        console.error(e);
        if (request === quoteRequest) box.innerHTML = '<p class="text-xs text-rose-400">Sunucuya ulaşılamadı.</p>';
    }
}

// Sends the shipment shown in the quote.
async function submitStockShipment(event) {
    event.preventDefault();
    const button = document.getElementById('ship-submit');
    if (button.disabled) return;
    button.disabled = true;
    const shipment = stockShipment();
    const reason = document.getElementById('ship-reason');
    try {
        const res = await apiFetch('/api/v1/inventory/dispatch', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...shipment, reason: reason.value })
        });
        if (!res.ok) {
            playAlertTone('critical');
            showToast('Stok gönderilemedi', await readApiError(res, 'İşlem gerçekleştirilemedi.'), 'critical');
            refreshStock();
            return;
        }
        playAlertTone('success');
        document.getElementById('ship-quantity').value = '';
        reason.value = '';
        if (!isLiveStreamConnected()) {
            showToast('Stok gönderildi', 'Sevkiyat yola çıktı.', 'success');
            await fetchState();
            await fetchRadar();
        }
        refreshStock();
    } catch (e) {
        console.error(e);
        showToast('Bağlantı hatası', 'Sunucuya ulaşılamadı.', 'critical');
        updateStockForm();
    }
}

// Shipments on the way first, then the latest delivered ones.
function renderStockShipments() {
    const orders = currentState?.materialTransfers;
    if (!orders) return;
    const card = (m, badge, tone, time) => inProgressCard(tone, badge,
        `${routeText(m)} · ${formatNumber(m.quantity)} ${m.unit} ${m.materialName}`,
        `${TRANSPORT_LABELS[m.transportMode] || m.transportMode} · ${formatEur(m.estimatedCost)} · varış ${time}`);
    const cards = [
        ...orders.filter(m => m.status === 'InTransit').map(m => card(m, 'Yolda', 'info', formatAssignmentTime(m.arrivesAt))),
        ...orders.filter(m => m.status === 'Delivered').slice(0, 10)
            .map(m => card(m, 'Teslim edildi', 'neutral', formatAssignmentTime(m.arrivesAt)))
    ];
    syncList(document.getElementById('stock-shipments'), cards.length ? cards
        : [stateBlock('fa-truck-fast', 'Sevkiyat yok', 'Gönderilen stoklar burada listelenir.')]);
}
