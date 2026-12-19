// Reports page: totals, five filtered and sortable tables, CSV export, print view and charts.
// Uses apiFetch/readApiError (session.js), escapeHtml/formatEur/cleanTitle/stateBlock (core.js),
// currentState (app.js) and currentPage (router.js).

const CHART_JS_URL = 'https://cdnjs.cloudflare.com/ajax/libs/Chart.js/4.4.1/chart.umd.min.js';

const REPORT_ROW_LIMIT = 1000;
const REPORT_STATUS_LABELS = {
    Proposed: 'Onay bekliyor', InTransit: 'Yolda', OnSite: 'Görevde', Delivered: 'Teslim edildi',
    Completed: 'Tamamlandı', Recalled: 'Geri çağrıldı', Rejected: 'Reddedildi', Cancelled: 'İptal edildi'
};
// Only approved orders have spent money or avoided a penalty.
const REPORT_EXECUTED_STATUSES = ['InTransit', 'OnSite', 'Delivered', 'Completed'];
const REPORT_SOURCE_LABELS = {
    MarineLogistics: 'Deniz', AirCargo: 'Hava kargo', RoadLogistics: 'Kara', Workforce: 'Personel'
};
const REPORT_EVENT_LABELS = {
    StraitCongestion: 'Boğaz/kanal yoğunluğu', PortStrike: 'Liman grevi', SeaStorm: 'Deniz fırtınası',
    AirportClosure: 'Havalimanı kapanışı', AircraftFault: 'Uçak teknik arızası', CustomsHold: 'Gümrük beklemesi',
    RoadClosure: 'Yol kapanması', DemandSurge: 'Sipariş artışı', StaffAbsence: 'Vardiya devamsızlığı',
    PortStrikeDelay: 'Liman grevi' // sent by external telemetry
};
const REPORT_SEVERITY_LABELS = { Critical: 'Kritik', High: 'Yüksek', Medium: 'Orta', Warning: 'Uyarı', Low: 'Düşük' };

// Display formatters; missing values show an em dash.
const reportLabel = (labels, value) => labels[value] || value || '';
const reportNumber = (value) => (value === null || value === undefined ? '—' : Number(value).toLocaleString('tr-TR'));
const reportEur = (value) => (value === null || value === undefined ? '—' : formatEur(value));
// Türkiye time everywhere, so the rows agree with the date filter of the server.
const REPORT_TIME_ZONE = 'Europe/Istanbul';
const reportDate = (value) => (value
    ? new Date(value).toLocaleDateString('tr-TR', { timeZone: REPORT_TIME_ZONE }) : '—');
const reportDateTime = (value) => (value
    ? new Date(value).toLocaleString('tr-TR', { dateStyle: 'short', timeStyle: 'short', timeZone: REPORT_TIME_ZONE })
    : '—');

// Net gain of an order; nothing for one that was not carried out.
const reportNet = (r) => (REPORT_EXECUTED_STATUSES.includes(r.status) ? r.savedEur - r.costEur : null);
const orderStatus = (r) => reportLabel(REPORT_STATUS_LABELS, r.status);
const isLowReportStock = (r) => r.dailyConsumption > 0 && (r.daysLeft < CRITICAL_STOCK_DAYS || r.quantity < r.safetyStock);

// Column: [heading, value, type, totalled]. The type decides how the table and the CSV format the value.
// `status` gives the text the status filter works on; `counts` says which rows the totals cover.
const REPORTS = {
    disruptions: {
        title: 'Aksama raporu',
        columns: [
            ['Kayıt zamanı', r => r.createdAt, 'datetime'],
            ['Kaynak', r => reportLabel(REPORT_SOURCE_LABELS, r.sourceType)],
            ['Olay', r => reportLabel(REPORT_EVENT_LABELS, r.eventType)],
            ['Başlık', r => cleanTitle(r.title)],
            ['Önem', r => reportLabel(REPORT_SEVERITY_LABELS, r.severity)],
            ['Tesis', r => r.plantName || r.plantCode || '—'],
            ['Gecikme (saat)', r => r.delayHours, 'number'],
            ['Risk', r => r.riskEur, 'eur', true],
            ['Önlenen', r => r.savedEur, 'eur', true],
            ['Durum', r => (r.isResolved ? 'Kapatıldı' : 'Aktif')]
        ],
        totalLabel: 'Toplam',
        status: r => (r.isResolved ? 'Kapatıldı' : 'Aktif'),
        counts: () => true
    },
    transfers: {
        title: 'Malzeme sevkiyatı raporu',
        columns: [
            ['Kayıt zamanı', r => r.createdAt, 'datetime'],
            ['Durum', orderStatus],
            ['Malzeme', r => [r.materialCode, r.materialName].filter(Boolean).join(' · ')],
            ['Miktar', r => r.quantity, 'number'],
            ['Birim', r => r.unit || ''],
            ['Çıkış', r => r.fromPlantCode || '—'],
            ['Varış', r => r.toPlantCode || '—'],
            ['Taşıma', r => reportLabel(TRANSPORT_LABELS, r.transportMode)],
            ['Maliyet', r => r.costEur, 'eur', true],
            ['Önlenen', r => r.savedEur, 'eur', true],
            ['Net kazanç', reportNet, 'eur', true],
            ['Yola çıkış (demo saati)', r => r.departedAt, 'datetime'],
            ['Varış zamanı (demo saati)', r => r.arrivesAt, 'datetime']
        ],
        totalLabel: 'Toplam (onaylananlar)',
        status: orderStatus,
        counts: r => REPORT_EXECUTED_STATUSES.includes(r.status)
    },
    mobility: {
        title: 'Personel görevlendirme raporu',
        columns: [
            ['Kayıt zamanı', r => r.createdAt, 'datetime'],
            ['Durum', orderStatus],
            ['Personel', r => r.workerName || '—'],
            ['Uzmanlık', r => r.role || ''],
            ['Çıkış', r => r.fromPlantCode || '—'],
            ['Varış', r => r.toPlantCode || '—'],
            ['Başlangıç (demo saati)', r => r.startDate, 'date'],
            ['Bitiş (demo saati)', r => r.endDate, 'date'],
            ['Maliyet', r => r.costEur, 'eur', true],
            ['Önlenen', r => r.savedEur, 'eur', true],
            ['Net kazanç', reportNet, 'eur', true]
        ],
        totalLabel: 'Toplam (onaylananlar)',
        status: orderStatus,
        counts: r => REPORT_EXECUTED_STATUSES.includes(r.status)
    },
    stock: {
        title: 'Stok raporu',
        note: 'Gelen ve giden miktar seçili tarihlere, diğerleri şu ana aittir',
        columns: [
            ['Tesis', r => r.plantName],
            ['Malzeme', r => `${r.materialCode} · ${r.materialName}`],
            ['Durum', r => (isLowReportStock(r) ? 'Azalıyor' : 'Yeterli')],
            ['Miktar', r => r.quantity, 'number'],
            ['Birim', r => r.unit],
            ['Emniyet stoğu', r => r.safetyStock, 'number'],
            ['Günlük tüketim', r => r.dailyConsumption, 'number'],
            ['Kalan gün', r => (r.dailyConsumption > 0 ? r.daysLeft : null), 'number'],
            ['Gelen', r => r.received, 'number'],
            ['Giden', r => r.sent, 'number']
        ],
        totalLabel: 'Toplam',
        status: r => (isLowReportStock(r) ? 'Azalıyor' : 'Yeterli'),
        counts: () => true
    },
    plants: {
        title: 'Tesis karnesi',
        note: 'Hat yükü, kadro, açık ve azalan stok şu ana; diğerleri seçili tarihlere aittir. Maliyet ve kazanç destek alan tesise yazılır',
        columns: [
            ['Tesis', r => r.plantName],
            ['Hat yükü (%)', r => r.loadPercent, 'number'],
            ['Kadro', r => r.workers, 'number', true],
            ['Gereken', r => r.requiredWorkers, 'number', true],
            ['Pozisyon açığı', r => r.openPosts, 'number', true],
            ['Azalan stok', r => r.lowStockItems, 'number', true],
            ['Aksama', r => r.disruptions, 'number', true],
            ['Risk', r => r.riskEur, 'eur', true],
            ['Gelen sevkiyat', r => r.shipmentsIn, 'number', true],
            ['Giden sevkiyat', r => r.shipmentsOut, 'number', true],
            ['Gelen personel', r => r.staffIn, 'number', true],
            ['Giden personel', r => r.staffOut, 'number', true],
            ['Maliyet', r => r.costEur, 'eur', true],
            ['Önlenen', r => r.savedEur, 'eur', true],
            ['Net kazanç', r => r.savedEur - r.costEur, 'eur', true]
        ],
        totalLabel: 'Toplam',
        counts: () => true
    }
};

let reportTab = 'disruptions';
const reportSort = {};      // tab -> { column, down }
let reportOverview = null;  // { summary, plants } of the current filter
const reportData = {};      // tab -> { rows, stale? } or { error }; stale: the last refresh failed
let reportRequest = 0;
let reportRefreshTimer = null;
let reportTableHtml = '';
let reportPlantOptions = '';
let chartLibrary = null;    // pending or finished load of Chart.js
let chartLibraryFailed = false;
const reportCharts = {};    // canvas id -> { chart, signature }

// ---------- Data ----------

// Current filter values from the form.
function reportFilters() {
    return {
        from: document.getElementById('report-from').value,
        to: document.getElementById('report-to').value,
        plantId: document.getElementById('report-plant').value
    };
}

// Fetches one report tab with the active filters; returns { rows } or { error }.
async function fetchReport(tab, filters) {
    const query = new URLSearchParams(Object.entries(filters).filter(([, value]) => value)).toString();
    try {
        const res = await apiFetch(`/api/v1/reports/${tab}${query ? `?${query}` : ''}`);
        if (!res.ok) return { error: await readApiError(res, 'Rapor alınamadı.') };
        return { rows: await res.json() };
    } catch (e) {
        console.error('Report fetch error:', e);
        return { error: 'Sunucuya ulaşılamadı.' };
    }
}

// The disruption rows and the overview are always loaded: the charts and the totals are drawn from them.
async function loadReports({ quiet = false } = {}) {
    const request = ++reportRequest;
    const filters = reportFilters();
    markReportRange();
    if (!quiet) {
        Object.keys(reportData).forEach(key => delete reportData[key]);
        reportOverview = null;
        renderReports();
    }

    if (filters.from && filters.to && filters.from > filters.to) {
        const error = 'Başlangıç tarihi bitiş tarihinden sonra olamaz.';
        reportData.disruptions = { error };
        reportData[reportTab] = { error };
    } else {
        const tabs = [...new Set(['disruptions', 'overview', reportTab])].filter(tab => tab !== 'plants');
        const results = Object.fromEntries(await Promise.all(tabs.map(async tab => [tab, await fetchReport(tab, filters)])));
        if (request !== reportRequest) return; // a newer filter or tab won
        // The scorecard comes with the totals.
        const overview = results.overview;
        delete results.overview;
        if (reportTab === 'plants') results.plants = overview.error ? overview : { rows: overview.rows.plants };
        if (!overview.error) reportOverview = overview.rows;
        const previous = { ...reportData };
        Object.keys(reportData).forEach(key => delete reportData[key]);
        Object.entries(results).forEach(([tab, result]) => {
            // A failed background refresh keeps the rows that are already on screen.
            const keep = quiet && result.error && previous[tab]?.rows;
            reportData[tab] = keep ? { rows: keep, stale: true } : result;
        });
    }

    renderReports();
}

function renderReports() {
    renderReportSummary();
    renderReportTable();
    renderDailyCharts();
}

// Totals of the selected dates and plant.
function renderReportSummary() {
    const s = reportOverview?.summary;
    const decided = s ? s.approved + s.rejected : 0;
    const net = s ? s.savedEur - s.costEur : 0;
    const eur = (n) => (s ? formatEur(n) : '—');
    const rate = decided > 0 ? s.approved / decided * 100 : 0;
    renderKpis('report-summary', [
        { label: 'Toplam risk', value: eur(s?.riskEur), meter: s?.riskEur > 0 ? 100 : 0, meterColour: 'var(--warn)',
            left: 'Aksamaların ceza riski', right: s ? `${s.disruptions} aksama` : '' },
        { label: 'Önlenen ceza', value: eur(s?.savedEur), meter: s?.riskEur > 0 ? s.savedEur / s.riskEur * 100 : 0, meterColour: 'var(--ok)',
            left: 'Uygulanan kararlar' },
        { label: 'Net kazanç', value: eur(net), colour: net < 0 ? 'var(--bad)' : '', meter: s?.savedEur > 0 ? net / s.savedEur * 100 : 0,
            meterColour: 'var(--ok)', left: 'Nakliye ve personel düşüldü', right: s ? `Maliyet ${formatEur(s.costEur)}` : '' },
        { label: 'Öneri onay oranı', value: decided > 0 ? `%${formatNumber(Math.round(rate))}` : '—', meter: rate,
            left: s ? `${s.approved} onay · ${s.rejected} ret` : '', right: s ? `${s.pending} bekliyor` : '' }
    ]);
}

// ---------- Preset dates ----------

// First and last day of a preset, as Türkiye days.
function reportRange(range) {
    if (range === 'all') return ['', ''];
    const day = (date) => date.toLocaleDateString('sv-SE', { timeZone: REPORT_TIME_ZONE });
    const today = day(new Date());
    const back = { today: 0, week: 6, days30: 29 }[range];
    return range === 'month' ? [`${today.slice(0, 8)}01`, today] : [day(new Date(Date.now() - back * 86400000)), today];
}

function setReportRange(range) {
    const [from, to] = reportRange(range);
    document.getElementById('report-from').value = from;
    document.getElementById('report-to').value = to;
    loadReports();
}

// Marks the preset that equals the chosen dates, if any.
function markReportRange() {
    const { from, to } = reportFilters();
    document.querySelectorAll('[data-range]').forEach(button => {
        const [first, last] = reportRange(button.dataset.range);
        button.setAttribute('aria-pressed', String(first === from && last === to));
    });
}

// ---------- Table ----------

// Formats a value for display by column type.
function reportCell(value, type) {
    if (type === 'eur') return reportEur(value);
    if (type === 'number') return reportNumber(value);
    if (type === 'date') return reportDate(value);
    if (type === 'datetime') return reportDateTime(value);
    return value;
}

// Filter summary line: dates, plant, status and search text.
function reportDescription() {
    const filters = reportFilters();
    const select = document.getElementById('report-plant');
    const day = (value) => value.split('-').reverse().join('.');
    const range = filters.from || filters.to
        ? `${filters.from ? day(filters.from) : '…'} – ${filters.to ? day(filters.to) : '…'}`
        : 'Tüm tarihler';
    const search = document.getElementById('report-search').value.trim();
    const status = document.getElementById('report-status').value;
    return [range, filters.plantId ? select.selectedOptions[0].textContent : 'Tüm tesisler', status,
        search && `“${search}”`].filter(Boolean).join(' · ');
}

// Label of the totals row; when not every row counts, it says how many do.
function reportTotalLabel(report, rows) {
    const counted = rows.filter(report.counts).length;
    return `${report.totalLabel} · ${counted === rows.length ? counted : `${counted} / ${rows.length}`} kayıt`;
}

// Rows of a tab after the status filter, the search and the chosen order; the CSV uses the same rows.
function visibleReportRows(report, rows) {
    const status = document.getElementById('report-status').value;
    const words = foldText(document.getElementById('report-search').value).split(/\s+/).filter(Boolean);
    const shown = rows.filter(row => {
        if (status && report.status?.(row) !== status) return false;
        if (words.length === 0) return true;
        const text = foldText(report.columns.map(([, value, type]) => reportCell(value(row), type)).join(' '));
        return words.every(word => text.includes(word));
    });

    const sort = reportSort[reportTab];
    if (!sort) return shown;
    const value = report.columns[sort.column][1];
    // Empty cells stay last in both directions.
    const missing = (v) => v === null || v === undefined || v === '' || v === '—';
    return [...shown].sort((a, b) => {
        const [x, y] = [value(a), value(b)];
        if (missing(x) || missing(y)) return missing(x) - missing(y);
        const order = typeof x === 'number' ? x - y : String(x).localeCompare(String(y), 'tr');
        return sort.down ? -order : order;
    });
}

// First press sorts numbers and dates from the highest, text from A; the next one turns it round.
function sortReport(column) {
    const sort = reportSort[reportTab];
    reportSort[reportTab] = {
        column,
        down: sort?.column === column ? !sort.down : Boolean(REPORTS[reportTab].columns[column][2])
    };
    renderReportTable();
}

// Offers the status texts found in the rows; hidden for a report without one.
function renderReportStatusFilter(report, rows) {
    const select = document.getElementById('report-status');
    select.classList.toggle('hidden', !report.status);
    // Rows still loading keep the choice as it is.
    if (!rows) return;
    const texts = report.status ? [...new Set(rows.map(report.status))].sort((a, b) => a.localeCompare(b, 'tr')) : [];
    // A choice without rows left stays listed, so a live update never drops the filter.
    if (report.status && select.value && !texts.includes(select.value)) texts.push(select.value);
    setSelectOptions(select, [['', 'Tüm durumlar'], ...texts.map(text => [text, text])]);
}

// Totals per column (null where none), over the rows that count.
function reportTotals(report, rows) {
    const counted = rows.filter(report.counts);
    return report.columns.map(([, value, , totalled]) =>
        (totalled ? counted.reduce((sum, row) => sum + Number(value(row) || 0), 0) : null));
}

// Sortable table with a totals row that sums only the counted (approved) rows.
function reportTableMarkup(report, rows) {
    const numeric = (type) => (type === 'eur' || type === 'number' ? ' class="num"' : '');
    const sort = reportSort[reportTab];
    const head = report.columns.map(([label, , type], i) => {
        const active = sort?.column === i;
        return `<th scope="col"${numeric(type)} aria-sort="${active ? (sort.down ? 'descending' : 'ascending') : 'none'}"><button type="button" onclick="sortReport(${i})">${escapeHtml(label)}${active ? (sort.down ? ' ↓' : ' ↑') : ''}</button></th>`;
    }).join('');
    const body = rows.map(row => `<tr>${report.columns.map(([, value, type]) =>
        `<td${numeric(type)}>${escapeHtml(reportCell(value(row), type))}</td>`).join('')}</tr>`).join('');

    const totals = reportTotals(report, rows);
    const first = totals.findIndex(total => total !== null);
    const foot = first < 0 ? '' : `<tr class="total"><th scope="row" colspan="${first}">${escapeHtml(reportTotalLabel(report, rows))}</th>${
        totals.slice(first).map((total, i) => (total === null ? '<td></td>'
            : `<td class="num">${escapeHtml(reportCell(total, report.columns[first + i][2]))}</td>`)).join('')}</tr>`;

    return `
        <div class="table-scroll" role="region" tabindex="0" aria-label="${escapeHtml(report.title)} tablosu">
            <table class="report-table">
                <caption class="sr-only">${escapeHtml(report.title)}</caption>
                <thead><tr>${head}</tr></thead>
                <tbody>${body}${foot}</tbody>
            </table>
        </div>`;
}

// Shows the loading, error, empty or table state for the current tab.
function renderReportTable() {
    const report = REPORTS[reportTab];
    const data = reportData[reportTab];
    renderReportStatusFilter(report, data?.rows);
    const rows = data?.rows ? visibleReportRows(report, data.rows) : [];
    document.getElementById('report-title').textContent = report.title;
    // The server returns at most 1000 rows, newest first; say so, because totals cover only those.
    document.getElementById('report-description').textContent = reportDescription()
        + (report.note ? ` · ${report.note}` : '')
        + (data?.rows?.length >= REPORT_ROW_LIMIT ? ` · Yalnızca en yeni ${REPORT_ROW_LIMIT} kayıt gösterilir` : '')
        + (data?.stale ? ' · Son yenileme başarısız, önceki veriler gösteriliyor' : '');

    let html;
    if (!data) html = '<div class="skeleton" aria-hidden="true"></div><div class="skeleton" aria-hidden="true"></div>';
    else if (data.error) {
        html = stateBlock('fa-triangle-exclamation', 'Rapor gösterilemiyor',
            `${escapeHtml(data.error)} <button type="button" onclick="loadReports()" class="btn btn-secondary mt-2">Tekrar dene</button>`,
            'text-rose-400');
    } else if (rows.length === 0) {
        html = stateBlock('fa-inbox', 'Kayıt bulunamadı', 'Bu filtreye uyan kayıt yok.');
    } else html = reportTableMarkup(report, rows);

    const empty = rows.length === 0;
    document.getElementById('report-csv').disabled = empty;
    document.getElementById('report-print').disabled = empty;

    // A background refresh must not move the reader's scroll position.
    if (html === reportTableHtml) return;
    reportTableHtml = html;
    replaceKeepingPlace(document.getElementById('report-table'), html);
}

// Switches the tab, updates the segmented control and reloads.
function setReportTab(tab) {
    reportTab = tab;
    document.getElementById('report-status').value = '';
    document.querySelectorAll('[data-report-tab]').forEach((button, i) => {
        const active = button.dataset.reportTab === tab;
        button.setAttribute('aria-pressed', String(active));
        if (active) button.parentElement.style.setProperty('--i', i);
    });
    loadReports();
}

// ---------- CSV and print ----------

// Quotes a CSV field; text starting with = + - @ gets a prefix so spreadsheets do not run it as a formula.
function csvField(value, type) {
    let text;
    if (value === null || value === undefined || value === '—') text = '';
    else if (type === 'eur' || type === 'number') {
        // Our own numbers: decimal comma for Turkish spreadsheets, no formula guard needed.
        text = String(Number(value)).replace('.', ',');
    } else {
        text = String(type ? reportCell(value, type) : value);
        if (/^\s*[=+\-@]/.test(text)) text = `'${text}`;
    }
    return `"${text.replace(/"/g, '""')}"`;
}

// Downloads the current tab as a semicolon-separated CSV with a UTF-8 BOM.
function exportReportCsv() {
    const report = REPORTS[reportTab];
    const rows = visibleReportRows(report, reportData[reportTab]?.rows || []);
    if (rows.length === 0) return;

    const lines = [report.columns.map(([label, , type]) => csvField(type === 'eur' ? `${label} (EUR)` : label)).join(';')];
    rows.forEach(row => lines.push(report.columns.map(([, value, type]) => csvField(value(row), type)).join(';')));
    // Closing totals row, the same figures as on screen.
    const totals = reportTotals(report, rows);
    if (totals.some(total => total !== null)) {
        lines.push(totals.map((total, i) => (i === 0 ? csvField(reportTotalLabel(report, rows))
            : total === null ? csvField('') : csvField(total, 'eur'))).join(';'));
    }

    const url = URL.createObjectURL(new Blob([`﻿${lines.join('\r\n')}\r\n`], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `erpes-${reportTab}-${new Date().toLocaleDateString('sv-SE')}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---------- Charts ----------

// Loads Chart.js from the CDN once, on demand; resolves false on failure.
function loadChartLibrary() {
    if (window.Chart) return Promise.resolve(true);
    chartLibrary ??= new Promise(resolve => {
        const script = document.createElement('script');
        script.src = CHART_JS_URL;
        script.onload = () => resolve(true);
        script.onerror = () => {
            // The next visit tries again.
            script.remove();
            chartLibrary = null;
            resolve(false);
        };
        document.head.appendChild(script);
    });
    return chartLibrary;
}

// Draws one bar chart and its text alternative. `colours` are CSS variable names, one per bar.
function drawReportChart(id, { title, labels, values, colours, format, emptyText, zeroText }) {
    const box = document.getElementById(id).closest('.chart-block');
    const empty = box.querySelector('.chart-empty');
    const frame = box.querySelector('.chart-frame');
    const details = box.querySelector('details');
    // With `zeroText`, a chart without a single bar shows that text instead of an empty frame.
    const allZero = Boolean(zeroText) && labels.length > 0 && values.every(value => !value);
    const hasData = labels.length > 0 && !allZero;
    const drawable = hasData && Boolean(window.Chart);

    empty.classList.toggle('hidden', drawable);
    empty.textContent = allZero ? zeroText : !hasData ? emptyText
        : chartLibraryFailed ? 'Grafik kütüphanesi yüklenemedi; veriler aşağıda tablo olarak gösterilir.' : 'Grafik yükleniyor…';
    frame.classList.toggle('hidden', !drawable);
    details.classList.toggle('hidden', !hasData);
    if (hasData && chartLibraryFailed) details.open = true;

    // Skip the redraw when data, colours and theme are unchanged.
    const theme = document.documentElement.dataset.theme;
    const signature = JSON.stringify([labels, values, colours, theme, drawable]);
    if (reportCharts[id]?.signature === signature) return;
    reportCharts[id]?.chart?.destroy();
    reportCharts[id] = { signature, chart: null };

    // Text alternative of the chart as a table.
    details.querySelector('div').innerHTML = `
        <table class="report-table">
            <caption class="sr-only">${escapeHtml(title)}</caption>
            <tbody>${labels.map((label, i) =>
                `<tr><th scope="row">${escapeHtml(label)}</th><td class="num">${escapeHtml(format(values[i]))}</td></tr>`).join('')}</tbody>
        </table>`;
    if (!drawable) return;

    // Chart colours come from the theme's CSS variables.
    const style = getComputedStyle(document.documentElement);
    const colour = (name) => style.getPropertyValue(name).trim();
    const axis = (extra = {}) => ({
        grid: { color: colour('--line') },
        border: { color: colour('--line-2') },
        ...extra,
        ticks: { color: colour('--ink-3'), font: { family: 'Geist, sans-serif', size: 11 }, ...extra.ticks }
    });
    const canvas = document.getElementById(id);
    canvas.setAttribute('aria-label', `${title}: ${labels.map((label, i) => `${label} ${format(values[i])}`).join(', ')}`);

    // Bar chart with theme-styled axes.
    reportCharts[id].chart = new window.Chart(canvas, {
        type: 'bar',
        data: { labels, datasets: [{ label: title, data: values, backgroundColor: colours.map(colour), borderRadius: 4, maxBarThickness: 36 }] },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            animation: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? false : { duration: 500 },
            plugins: {
                legend: { display: false },
                tooltip: { callbacks: { label: item => format(item.parsed.y) } }
            },
            scales: {
                x: axis({ grid: { display: false } }),
                y: axis({ beginAtZero: true, ticks: { precision: 0, callback: value => format(value) } })
            }
        }
    });
}

// Bar chart of each plant's line load.
function renderWorkloadChart() {
    const plants = currentState?.plants || [];
    const load = plants.map(p => Number(p.activeCapacityPercent));
    drawReportChart('chart-workload', {
        title: 'Tesis iş yükü',
        labels: plants.map(p => p.city || p.name),
        values: load,
        // Same thresholds as the overview meters.
        colours: load.map(v => (v > MAX_LINE_LOAD_PERCENT ? '--bad' : v > 85 ? '--warn' : '--accent')),
        format: value => `%${Number(value).toLocaleString('tr-TR', { maximumFractionDigits: 1 })}`,
        emptyText: currentState ? 'Tesis verisi yok.' : 'Tesis verisi yükleniyor…'
    });
}

// Groups by Türkiye day, the boundary the date filter uses on the server.
// Days without a record between the first and last one count as zero.
function groupByDay(rows) {
    const key = (date) => date.toISOString().slice(0, 10);
    const days = new Map();
    rows.forEach(row => {
        const day = new Date(row.createdAt).toLocaleDateString('sv-SE', { timeZone: REPORT_TIME_ZONE });
        const entry = days.get(day) || { count: 0, saved: 0 };
        entry.count += 1;
        entry.saved += Number(row.savedEur || 0);
        days.set(day, entry);
    });

    const sorted = [...days.keys()].sort();
    if (sorted.length > 1) {
        const cursor = new Date(`${sorted[0]}T12:00:00Z`);
        const last = sorted[sorted.length - 1];
        // Very long ranges keep only the days that have records.
        if ((new Date(`${last}T12:00:00Z`) - cursor) / 86400000 <= 92) {
            for (; key(cursor) < last; cursor.setUTCDate(cursor.getUTCDate() + 1)) {
                if (!days.has(key(cursor))) days.set(key(cursor), { count: 0, saved: 0 });
            }
        }
    }
    return [...days.entries()].sort(([a], [b]) => a.localeCompare(b));
}

// Daily disruption count and avoided penalty, grouped from the disruption rows.
function renderDailyCharts() {
    const data = reportData.disruptions;
    const days = groupByDay(data?.rows || []);
    const labels = days.map(([day]) => day.split('-').reverse().join('.'));
    const limited = data?.rows?.length >= REPORT_ROW_LIMIT
        ? ` · Yalnızca en yeni ${REPORT_ROW_LIMIT} kayıt` : '';
    document.getElementById('chart-disruptions-sub').textContent = `Seçili filtredeki kayıtlar; Türkiye saatiyle gün${limited}`;
    document.getElementById('chart-savings-sub').textContent = `Aksamanın kaydedildiği güne göre${limited}`;
    const emptyText = !data ? 'Veriler yükleniyor…' : data.error || 'Bu filtrede aksama kaydı yok.';
    drawReportChart('chart-disruptions', {
        title: 'Günlük aksama sayısı',
        labels,
        values: days.map(([, d]) => d.count),
        colours: days.map(() => '--warn'),
        format: value => Number(value).toLocaleString('tr-TR'),
        emptyText
    });
    drawReportChart('chart-savings', {
        title: 'Günlük önlenen ceza',
        labels,
        values: days.map(([, d]) => d.saved),
        colours: days.map(() => '--ok'),
        format: value => formatEur(value),
        emptyText,
        zeroText: 'Bu filtrede önlenen ceza yok.'
    });
}

// Redraws both chart groups.
function renderReportCharts() {
    renderWorkloadChart();
    renderDailyCharts();
}

// ---------- Page ----------

// Fills the plant filter, keeping the selection; rebuilds only when the options change.
function populateReportPlants() {
    const html = '<option value="">Tüm tesisler</option>' + (currentState?.plants || [])
        .map(p => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name || p.city)}</option>`).join('');
    if (html === reportPlantOptions) return;
    reportPlantOptions = html;
    const select = document.getElementById('report-plant');
    const selected = select.value;
    select.innerHTML = html;
    select.value = selected;
}

// Entry point when the page opens: filters, charts, data and the lazy Chart.js load.
function openReportsPage() {
    populateReportPlants();
    renderReportCharts();
    loadReports();
    loadChartLibrary().then(loaded => {
        chartLibraryFailed = !loaded;
        if (currentPage === 'raporlar') renderReportCharts();
    });
}

// Called on every dashboard state update; only an open page does any work.
function refreshReports() {
    if (currentPage !== 'raporlar') return;
    populateReportPlants();
    renderWorkloadChart();
    reportRefreshTimer ??= setTimeout(() => {
        reportRefreshTimer = null;
        if (currentPage === 'raporlar') loadReports({ quiet: true });
    }, 1500);
}

// Charts take their colours from the theme, so redraw on change.
window.addEventListener('themechange', () => {
    if (currentPage === 'raporlar') renderReportCharts();
});

document.addEventListener('DOMContentLoaded', () => {
    // Reload reports whenever a filter changes.
    document.getElementById('report-filters').addEventListener('change', () => loadReports());
    ['report-search', 'report-status'].forEach(id =>
        document.getElementById(id).addEventListener('input', renderReportTable));
    document.getElementById('report-filters').addEventListener('submit', event => event.preventDefault());
});
