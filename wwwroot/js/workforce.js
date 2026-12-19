// Reinforcement planner, dispatch and recall.

// ==========================================
// 9. İŞÇİ GÖREVLENDİRME VE AKILLI EŞLEŞTİRME
// ==========================================
// Rebuilds a select only when its choices change, so live updates never disturb the user's selection.
function setSelectOptions(select, options) {
    const html = options.map(([value, label]) => `<option value="${escapeHtml(value)}">${escapeHtml(label)}</option>`).join('');
    if (select.dataset.options === html) return;
    const previous = select.value;
    select.innerHTML = html;
    select.dataset.options = html;
    if (options.some(([value]) => String(value) === previous)) select.value = previous;
}

// Fills the matcher's plant and role selects from the current state.
function populateMatcherOptions() {
    const plants = currentState?.plants || [];
    if (plants.length > 0) {
        setSelectOptions(document.getElementById('wf-opt-plant'), plants.map(p => [p.id, p.name]));
    }
    const roles = [...new Set((currentState?.mobileWorkers || []).map(w => w.roleOrSkill).filter(Boolean))].sort();
    if (roles.length > 0) {
        setSelectOptions(document.getElementById('wf-opt-role'),
            [...roles.map(r => [r, r]), ['Tümü', 'Tüm Uzmanlık Alanları']]);
    }
}

const OPEN_ASSIGNMENT_STATUSES = ['InTransit', 'OnSite'];

// Assignment and rest times are demo-clock times.
function formatAssignmentTime(value) {
    return value
        ? new Date(value).toLocaleString('tr-TR', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })
        : '';
}

// state: travelling | onsite | resting | free. `order` is the open assignment, if the state lists it.
function workerAvailability(worker) {
    const order = (currentState?.workerTransfers || [])
        .find(o => o.workerId === worker.id && OPEN_ASSIGNMENT_STATUSES.includes(o.status));
    if (worker.status === 'InTransit') {
        const at = formatAssignmentTime(order?.arrivesAt);
        return { state: 'travelling', order, text: at ? `Yolda (varış ${at})` : 'Yolda' };
    }
    if (worker.status === 'OnAssignment' || worker.currentPlantId !== worker.homePlantId) {
        const at = formatAssignmentTime(order?.endDate);
        return { state: 'onsite', order, text: at ? `Görevde (dönüş ${at})` : 'Görevde' };
    }
    if (worker.restUntil && Date.parse(worker.restUntil) > demoNow()) {
        return { state: 'resting', text: `Dinlenmede (${formatAssignmentTime(worker.restUntil)} kadar)` };
    }
    return { state: 'free', text: '' };
}

// Recall button for an open assignment (operators only); empty when there is none.
function recallButton(order) {
    return order
        ? `<button type="button" data-needs="operator" onclick="openRecallModal(${Number(order.id)})" class="btn btn-secondary shrink-0">Geri çağır</button>`
        : '';
}

let workerDirectoryHtml = '';

// Also runs on a timer, so the list is rebuilt only when its markup changes.
function setWorkerDirectory(html) {
    if (html === workerDirectoryHtml) return;
    workerDirectoryHtml = html;
    document.getElementById('worker-directory').innerHTML = html;
}

// Searchable list of all workers with availability and dispatch or recall actions.
function renderWorkerDirectory() {
    if (!currentState) return;
    const workers = currentState.mobileWorkers || [];
    const query = document.getElementById('worker-search').value;
    const words = foldText(query).split(/\s+/).filter(Boolean);
    const cityOf = (w) => (currentState?.plants || []).find(p => p.id === w.currentPlantId)?.city || '';

    // Every word must match the name, role, employee code or city.
    const matches = workers.filter(w => {
        const text = foldText(`${w.fullName} ${w.roleOrSkill} ${w.employeeCode} ${cityOf(w)}`);
        return words.every(word => text.includes(word));
    });

    document.getElementById('worker-directory-count').textContent = `${matches.length} / ${workers.length} personel`;

    if (matches.length === 0) {
        setWorkerDirectory('<div class="text-[13px] text-zinc-400 text-center py-4">Aramaya uyan personel yok.</div>');
        return;
    }

    setWorkerDirectory(matches.map(w => {
        const availability = workerAvailability(w);
        const canDispatch = w.isMobilityAccepted && availability.state === 'free';
        const status = availability.state !== 'free'
            ? `<span class="text-xs font-medium ${availability.state === 'resting' ? 'text-amber-400' : 'text-sky-400'}">${escapeHtml(availability.text)}</span>`
            : w.isMobilityAccepted
            ? `<span class="text-xs text-emerald-400">Rotasyona uygun (€${Number(w.mobilityAllowanceRate)}/gün)</span>`
            : '<span class="text-xs text-zinc-400">Sabit kadro</span>';
        return `
            <div class="p-2.5 rounded-lg bg-zinc-900/70 border border-white/[0.06] flex items-center justify-between gap-3">
                <div class="min-w-0">
                    <div class="text-[13px] font-medium text-zinc-100">${escapeHtml(w.fullName)} <span class="font-mono text-xs text-zinc-400">${escapeHtml(w.employeeCode)} · ${Number(w.skillScore)}/100</span></div>
                    <div class="text-xs text-zinc-400 mt-0.5">${escapeHtml(w.roleOrSkill)} · ${escapeHtml(cityOf(w))}</div>
                    <div class="mt-0.5">${status}</div>
                </div>
                ${canDispatch ? `
                    <button data-needs="operator" onclick="openDispatchModal(${Number(w.id)})"
                            class="btn btn-secondary shrink-0">
                        Görevlendir
                    </button>` : recallButton(availability.order)}
            </div>`;
    }).join(''));
}

// Rest periods end with the demo clock, without a state update.
setInterval(() => {
    if (!currentState) return;
    if (currentPage === 'personel') renderWorkerDirectory();
    if (currentPage === 'tesisler') renderPlantCards(currentState.plants || []);
}, 3000);

// ---------- Skill gap matrix ----------

let skillMatrixHtml = '';

// Swaps the matrix markup only when it changed.
function setSkillMatrix(html) {
    if (html === skillMatrixHtml) return;
    skillMatrixHtml = html;
    replaceKeepingPlace(document.getElementById('skill-matrix'), html);
}

// One matrix cell: present against required, with the difference and arrivals on the same line.
function skillCell(cell) {
    const present = Number(cell?.present ?? 0);
    const required = Number(cell?.required ?? 0);
    if (present === 0 && required === 0) return '<td class="muted">—</td>';
    const need = Number(cell.need ?? 0);
    const extra = present - required;
    const incoming = Number(cell.incoming ?? 0);
    // Only a difference gets a badge, so shortages and surpluses stand out from complete crews.
    const badge = need > 0 ? `<span class="badge badge-critical" aria-label="${need} eksik">−${need}</span>`
        : extra > 0 ? `<span class="badge badge-success" aria-label="${extra} fazla">+${extra}</span>`
        : '';
    return `<td><span class="skill-cell">${present} / ${required} ${badge}${incoming > 0 ? `<span class="muted">${incoming} yolda</span>` : ''}</span></td>`;
}

// Plants-by-roles table of the skill gap.
function skillMatrixTable({ roles, plants }) {
    if (!roles?.length || !plants?.length) {
        return stateBlock('fa-table-cells', 'Yetkinlik verisi yok');
    }
    return `
        <div class="table-scroll" tabindex="0" role="region" aria-label="Yetkinlik açığı tablosu">
            <table class="report-table matrix">
                <thead><tr><th scope="col">Tesis</th>${roles.map(r => `<th scope="col">${escapeHtml(r)}</th>`).join('')}</tr></thead>
                <tbody>${plants.map(p => `
                    <tr>
                        <th scope="row" class="whitespace-nowrap">${escapeHtml(p.city || p.plantCode)}</th>
                        ${roles.map(role => skillCell((p.cells || []).find(c => c.role === role))).join('')}
                    </tr>`).join('')}
                </tbody>
            </table>
        </div>`;
}

// ---------- Staffing: required posts, gaps and rotation suggestions ----------

let staffing = null;        // last skill-matrix answer
let staffingLoading = false;
let staffingStale = false;
const STAFFING_PAGES = ['genel', 'kriz', 'tesisler', 'personel'];

// Open posts of a plant per role, or null while unknown.
function plantGaps(plantId) {
    const plant = staffing?.plants.find(p => p.plantId === plantId);
    return plant ? plant.cells.filter(c => c.need > 0) : null;
}

// Loaded only while a page that shows it is open; updates arriving during a request trigger one more.
async function refreshStaffing() {
    if (!STAFFING_PAGES.includes(currentPage)) return;
    if (staffingLoading) {
        staffingStale = true;
        return;
    }
    staffingLoading = true;
    try {
        const res = await apiFetch('/api/v1/workforce/skill-matrix');
        if (res.ok) staffing = await res.json();
        renderStaffing(!res.ok);
    } catch (e) {
        console.error(e);
        renderStaffing(true);
    } finally {
        staffingLoading = false;
        if (staffingStale) {
            staffingStale = false;
            refreshStaffing();
        }
    }
}

// Redraws everything that depends on the staffing.
function renderStaffing(failed) {
    if (failed) {
        const block = stateBlock('fa-triangle-exclamation', 'Kadro bilgisi alınamadı', '', 'text-rose-400');
        setSkillMatrix(block);
        document.querySelectorAll('[data-rotation]').forEach(box => syncList(box, [block]));
        return;
    }
    setSkillMatrix(skillMatrixTable(staffing));
    renderRotationSuggestions();
    if (!currentState) return;
    renderOverviewPlants();
    renderPlantCards(currentState.plants || []);
}

// Moves the server suggests for open posts, on the crisis and staff pages.
function renderRotationSuggestions() {
    const moves = staffing?.suggestions || [];
    const cards = moves.map(m => `
        <article class="item-card" data-tone="info">
            <div class="flex flex-wrap items-center justify-between gap-3">
                <div class="min-w-0 flex-1 basis-64">
                    <div class="text-[13px] font-medium">${escapeHtml(m.workerName)} · ${escapeHtml(m.role)}</div>
                    <div class="text-xs muted mt-0.5">${escapeHtml(m.fromCity)} ➔ ${escapeHtml(m.toCity)} · ${Number(m.durationDays)} gün · Yetkinlik ${Number(m.skillScore)}</div>
                    <div class="text-xs muted mt-0.5">Maliyet ${formatEur(m.costEur)} · Önlenen ceza ${formatEur(m.savedEur)} · <span class="text-emerald-400">Net ${formatEur(m.netEur)}</span></div>
                </div>
                <button type="button" data-needs="operator" onclick="quickDispatchWorker(${Number(m.workerId)}, ${Number(m.toPlantId)}, ${Number(m.durationDays)}, 'Pozisyon açığı için rotasyon önerisi')" class="btn btn-primary shrink-0">Görevlendir</button>
            </div>
        </article>`);
    // Posts nobody can fill are named too, so an empty list is not read as "no gap".
    const open = (staffing?.plants || []).flatMap(p => p.cells
        .map(c => ({ ...c, left: c.need - moves.filter(m => m.toPlantId === p.plantId && m.role === c.role).length }))
        .filter(c => c.left > 0).map(c => `${p.city}: ${c.left} ${c.role}`));
    if (open.length > 0) {
        cards.push(`<p class="text-xs muted">Uygun personel bulunmayan veya önerisi onay bekleyen açıklar: ${escapeHtml(open.join(' · '))}</p>`);
    }
    document.querySelectorAll('[data-rotation]').forEach(box =>
        syncList(box, cards.length ? cards : [stateBlock('fa-people-arrows', 'Rotasyon gerekmiyor', 'Hiçbir tesiste pozisyon açığı yok.', 'text-emerald-400')]));
}

// Opens the planner for an open post of a plant.
function planStaffFor(plantId, role) {
    navigateTo('personel');
    applyRoute();
    document.getElementById('wf-opt-plant').value = String(plantId);
    document.getElementById('wf-opt-role').value = role;
    document.getElementById('matcher-form').requestSubmit();
    document.getElementById('matcher-form').scrollIntoView({ block: 'center', behavior: 'instant' });
}

// Asks the server for the best transfer candidates for the form criteria and lists them.
async function runWorkforceOptimizer() {
    // Read the form values, with defaults.
    const targetPlantId = parseInt(document.getElementById('wf-opt-plant')?.value || '1', 10);
    const requiredRoleOrSkill = document.getElementById('wf-opt-role')?.value || 'CNC Operatörü';
    const deficitCount = parseInt(document.getElementById('wf-opt-count')?.value || '3', 10);
    const durationDays = parseInt(document.getElementById('wf-opt-days')?.value || '7', 10);

    try {
        // POST the matching criteria.
        const res = await apiFetch('/api/v1/workforce/optimize', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                targetPlantId,
                requiredRoleOrSkill,
                deficitCount,
                durationDays
            })
        });

        if (res.ok) {
            const data = await res.json();
            playAlertTone('info');
            const box = document.getElementById('wf-opt-results');
            if (!box) return;

            const resting = `<p class="text-xs text-zinc-400 mb-2">Dinlenmede olan personel: ${Number(data.restingCount ?? 0)}</p>`;

            if (!data.candidates || data.candidates.length === 0) {
                box.innerHTML = `<div class="p-3 rounded-xl bg-rose-950/60 border border-rose-500/50 text-[13px] text-rose-200">
                    ${Number(data.openNeed) === 0
                        ? 'Hedef tesiste bu pozisyonda açık yok; görevlendirme gerekmiyor.'
                        : 'Bu pozisyonda fazlası olan tesislerde rotasyona uygun personel bulunamadı.'}
                </div>${resting}`;
                return;
            }

            // Candidate list with a dispatch button each.
            box.innerHTML = `
                <div class="flex items-center justify-between text-[13px] mb-2">
                    <span class="font-semibold text-emerald-400"><i class="fa-solid fa-circle-check mr-1"></i> ${Number(data.matchedCount)} uygun uzman bulundu</span>
                    <span class="font-mono text-amber-300">Toplam maliyet: €${Number(data.totalCost).toLocaleString('tr-TR')}</span>
                </div>
                ${resting}
                <div class="space-y-2">
                    ${data.candidates.map((c, idx) => `
                        <div class="p-2.5 rounded-xl bg-zinc-950 border border-zinc-800 flex items-center justify-between gap-2 text-[13px]">
                            <div>
                                <div class="font-semibold text-white">#${idx + 1} ${escapeHtml(c.worker.fullName)} <span class="text-sky-400 font-mono">(Yetkinlik: ${Number(c.worker.skillScore)}/100)</span></div>
                                <div class="text-[11px] text-zinc-400">${escapeHtml(c.worker.currentPlant?.city || '—')} • ${escapeHtml(c.worker.roleOrSkill)} • Günlük harcırah: €${Number(c.dailyAllowance)} • Görev sayısı: ${Number(c.assignmentCount ?? 0)}</div>
                            </div>
                            <button data-needs="operator" onclick="quickDispatchWorkerFromMatcher(${Number(c.worker.id)}, ${targetPlantId}, ${durationDays})"
                                    class="btn btn-primary shrink-0">
                                Görevlendir (€${Number(c.totalEstimatedCost)})
                            </button>
                        </div>
                    `).join('')}
                </div>
            `;
        } else {
            showToast('Eşleştirme yapılamadı', await parseApiError(res, 'Uygun personel listesi getirilemedi.'), 'critical');
        }
    } catch (e) {
        console.error(e);
        showToast('Bağlantı hatası', 'Sunucuya ulaşılamadı.', 'critical');
    }
}

// Explains why a fixed-contract worker cannot be dispatched.
function attemptLockedWorkerDispatch(fullName) {
    playAlertTone('critical');
    showToast('Sözleşme kısıtı', `${fullName} isimli personelin sözleşmesi sabit kadro statüsünde olduğu için başka bir tesise görevlendirilemez.`, 'critical');
}

// Fills and opens the dispatch dialog for one worker.
function openDispatchModal(workerId) {
    const pool = currentState?.mobileWorkers || workforceData?.workers || [];
    const worker = pool.find(w => w.id === workerId);
    if (!worker) return;

    document.getElementById('dispatch-worker-id').value = worker.id;
    document.getElementById('dispatch-worker-name').innerText = `${worker.fullName} (${worker.employeeCode})`;
    document.getElementById('dispatch-worker-meta').innerText = `${worker.roleOrSkill} • Yetkinlik: ${worker.skillScore}/100 • Günlük harcırah: €${worker.mobilityAllowanceRate} • Mevcut tesis: ${worker.currentPlant?.city || resolvePlantCity(worker.currentPlant, worker.currentPlantId)}`;

    const durationEl = document.getElementById('dispatch-duration-days');
    if (durationEl) durationEl.value = '7';
    const reasonEl = document.getElementById('dispatch-reason');
    if (reasonEl) reasonEl.value = 'Üretim hattı kapasite dengeleme ve uzman personel takviyesi';

    // Only plants that lack this worker's role can be chosen.
    const targets = (staffing?.plants || [])
        .map(p => ({ ...p, need: p.cells.find(c => c.role === worker.roleOrSkill)?.need || 0 }))
        .filter(p => p.need > 0 && p.plantId !== worker.currentPlantId);
    document.getElementById('dispatch-target-plant').innerHTML = targets
        .map(p => `<option value="${Number(p.plantId)}">${escapeHtml(p.city)} (${Number(p.need)} açık)</option>`).join('');
    document.getElementById('dispatch-target-hint').textContent = !staffing ? 'Pozisyon bilgisi alınamadı, sayfayı yenileyin.'
        : targets.length === 0 ? `Şu an hiçbir tesiste ${worker.roleOrSkill} açığı yok.`
        : `Yalnızca ${worker.roleOrSkill} açığı olan tesisler listelenir.`;
    document.getElementById('dispatch-submit').disabled = targets.length === 0;

    setModalOpen('worker-dispatch-modal', true);
}

// Closes the dispatch dialog.
function closeDispatchModal() {
    setModalOpen('worker-dispatch-modal', false);
}

// Dispatches from the dialog form (the browser checks its limits) and closes it on success.
async function confirmDirectWorkerDispatch(event) {
    event.preventDefault();
    const workerId = parseInt(document.getElementById('dispatch-worker-id').value, 10);
    const toPlantId = parseInt(document.getElementById('dispatch-target-plant').value, 10);
    const durationDays = parseInt(document.getElementById('dispatch-duration-days').value || '7', 10);
    const reason = document.getElementById('dispatch-reason').value;

    const ok = await quickDispatchWorker(workerId, toPlantId, durationDays, reason);
    if (ok) {
        closeDispatchModal();
    }
}

// Dispatches a matcher candidate, then refreshes the candidate list.
async function quickDispatchWorkerFromMatcher(workerId, toPlantId, durationDays = 7) {
    const ok = await quickDispatchWorker(workerId, toPlantId, durationDays);
    if (ok) {
        // The previous candidate list is stale after a dispatch.
        await runWorkforceOptimizer();
    }
}

// POSTs a direct dispatch and returns true on success.
async function quickDispatchWorker(workerId, toPlantId, durationDays = 7, reason = 'Üretim hattı kapasite dengeleme görevlendirmesi') {
    try {
        const res = await apiFetch('/api/v1/workforce/dispatch', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                workerId,
                toPlantId,
                durationDays,
                reason
            })
        });

        if (res.ok) {
            const data = await res.json();
            playAlertTone('success');
            // Show the target plant's workers tab so the arrival is visible.
            const targetPlantObj = (currentState?.plants || []).find(p => p.id === toPlantId);
            if (targetPlantObj && targetPlantObj.code) {
                plantSubTabs[targetPlantObj.code] = 'workers';
                openPlants.add(targetPlantObj.code);
            }
            const workerName = data.order?.worker?.fullName || 'Uzman personel';
            const targetCity = targetPlantObj?.city || 'Hedef tesis';
            if (!isLiveStreamConnected()) {
                showToast('Personel görevlendirildi', `${workerName} ➔ ${targetCity}`, 'success');
                await fetchState();
                await fetchRadar();
            }
            return true;
        } else {
            playAlertTone('critical');
            showToast('Görevlendirme yapılamadı', await parseApiError(res, 'İşlem gerçekleştirilemedi.'), 'critical');
            return false;
        }
    } catch (e) {
        console.error(e);
        showToast('Bağlantı hatası', 'Sunucuya ulaşılamadı.', 'critical');
        return false;
    }
}

let pendingRecallId = null;

// Asks before ending an assignment and says what the recall means at its current stage.
function openRecallModal(orderId) {
    const order = (currentState?.workerTransfers || []).find(o => o.id === orderId);
    if (!order) return;
    pendingRecallId = orderId;
    const name = order.worker?.fullName || 'Uzman personel';
    document.getElementById('recall-text').textContent = order.status === 'InTransit'
        ? `${name} henüz yolda (${routeText(order)}). Geri çağrılırsa görevlendirme iptal olur ve kendi tesisine döner.`
        : `${name} görevde (${routeText(order)}). Geri çağrılırsa görev şimdi biter, kendi tesisine döner ve 72 saat dinlenir.`;
    setModalOpen('recall-modal', true);
}

// Closes the recall confirmation.
function closeRecallModal() {
    setModalOpen('recall-modal', false);
    pendingRecallId = null;
}

// Ends the confirmed assignment; the dialog stays open with a busy button until the answer.
async function confirmRecall() {
    if (pendingRecallId === null) return;
    await recallWorker(pendingRecallId);
    closeRecallModal();
}

// Sends the recall.
async function recallWorker(orderId) {
    try {
        const res = await apiFetch(`/api/v1/workforce/recall/${orderId}`, { method: 'POST' });
        if (res.ok) {
            playAlertTone('info');
            showToast('Personel geri çağrıldı', 'Görevlendirme sonlandırıldı ve kadro sayıları güncellendi.', 'info');
            if (!isLiveStreamConnected()) {
                await fetchState();
                await fetchRadar();
            }
        } else {
            playAlertTone('critical');
            showToast('Geri çağrılamadı', await parseApiError(res, 'Personel geri çağrılamadı.'), 'critical');
        }
    } catch (e) {
        console.error(e);
        showToast('Bağlantı hatası', 'Sunucuya ulaşılamadı.', 'critical');
    }
}
