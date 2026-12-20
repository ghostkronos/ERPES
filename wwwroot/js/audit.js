// Audit log on the records page (operators and administrators).
// Uses apiFetch (session.js), escapeHtml and stateBlock (core.js), currentPage (router.js).

const AUDIT_LABELS = {
    MaterialApproved: ['Sevkiyat onaylandı', 'success'],
    MaterialRejected: ['Sevkiyat reddedildi', 'critical'],
    MaterialDispatched: ['Elle stok gönderimi', 'info'],
    MaterialDelivered: ['Sevkiyat teslim edildi', 'success'],
    ClockChanged: ['Demo saati değişti', 'info'],
    WorkerApproved: ['Görevlendirme onaylandı', 'success'],
    WorkerRejected: ['Görevlendirme reddedildi', 'critical'],
    WorkerCancelled: ['Görevlendirme iptal edildi', 'warning'],
    WorkerDispatched: ['Doğrudan görevlendirme', 'info'],
    WorkerRecalled: ['Personel geri çağrıldı', 'info'],
    WorkerArrived: ['Personel tesise ulaştı', 'success'],
    WorkerReturned: ['Personel geri döndü', 'info'],
    SystemReset: ['Sistem sıfırlandı', 'warning'],
    RoleChanged: ['Rol değişikliği', 'warning']
};

// Renders one audit entry as a card; unknown actions show their raw name.
function auditRow(entry) {
    const [label, tone] = AUDIT_LABELS[entry.action] || [entry.action, 'neutral'];
    return `
        <article class="item-card" data-tone="${tone}">
            <div class="flex flex-wrap items-center justify-between gap-2">
                <span class="badge badge-${tone}">${escapeHtml(label)}</span>
                <span class="text-xs text-zinc-400">
                    ${escapeHtml(entry.userName)} · <time class="font-mono">${new Date(entry.createdAt).toLocaleString('tr-TR')}</time>
                </span>
            </div>
            <p class="text-[13px] text-zinc-100 mt-2">${escapeHtml(entry.summary)}</p>
            ${entry.reason ? `<p class="text-xs text-zinc-400 mt-1">Gerekçe: ${escapeHtml(entry.reason)}</p>` : ''}
        </article>`;
}

let auditRequest = 0;

// Only fetched while the records page is open and the role may read it.
async function refreshAuditLog() {
    const role = document.body.dataset.role;
    const guest = document.body.dataset.guest === 'true';
    if (currentPage !== 'kayitlar' || !role || (role === 'Viewer' && !guest)) return;

    const list = document.getElementById('audit-list');
    if (guest) {
        syncList(list, [stateBlock('fa-eye-slash', 'Misafir modunda gizli', 'İşlem kaydı kişi adları içerdiği için gösterilmez.')]);
        return;
    }
    const request = ++auditRequest;
    let items;
    try {
        const res = await apiFetch('/api/v1/audit');
        const entries = res.ok ? await res.json() : null;
        items = !entries ? [stateBlock('fa-triangle-exclamation', 'İşlem kaydı alınamadı', '', 'text-rose-400')]
            : entries.length > 0 ? entries.map(auditRow)
            : [stateBlock('fa-clock-rotate-left', 'Henüz işlem yok', 'Onay, red ve görevlendirmeler burada görünür.')];
    } catch (_) {
        items = [stateBlock('fa-triangle-exclamation', 'Sunucuya ulaşılamadı', '', 'text-rose-400')];
    }
    if (request === auditRequest) syncList(list, items); // a later request wins
}
