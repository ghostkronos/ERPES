// Shared helpers: escaping, sounds, notifications.

// ==========================================
// 0. GÜVENLİK VE YARDIMCI FONKSİYONLAR
// ==========================================
let sharedAudioContext = null;

// Escapes text for safe use in innerHTML and attribute values.
function escapeHtml(value) {
    if (value === null || value === undefined) return '';
    return String(value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

// Encodes a value as an escaped, quoted string literal for inline onclick arguments.
function escapeAttrArg(value) {
    return escapeHtml(JSON.stringify(value == null ? '' : String(value)));
}

// Formats an amount in euros with Turkish digit grouping.
function formatEur(value) {
    const amount = Number(value || 0);
    return `${amount < 0 ? '-' : ''}€${Math.abs(amount).toLocaleString('tr-TR')}`;
}

// Turkish digits with at most one decimal (9,3).
function formatNumber(value) {
    return Number(value || 0).toLocaleString('tr-TR', { maximumFractionDigits: 1 });
}

// Search form of a text: "IZMIR", "izmir" and "İzmir" are the same word.
function foldText(value) {
    return String(value ?? '').toLocaleLowerCase('tr-TR')
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ı/g, 'i');
}

// Older records carry emoji prefixes in titles.
function cleanTitle(title) {
    return String(title || '').replace(/^[^\p{L}\p{N}]+/u, '');
}

// Empty, loading-failed and "all good" blocks share one look. `detailHtml` must already be escaped.
function stateBlock(icon, title, detailHtml = '', tone = 'text-zinc-400') {
    return `
        <div class="state-block">
            <i class="fa-solid ${icon} ${tone}" aria-hidden="true"></i>
            <strong>${escapeHtml(title)}</strong>
            ${detailHtml ? `<span>${detailHtml}</span>` : ''}
        </div>`;
}

// Live updates rebuild lists: this finds the new copy of a previously focused inline-handler element.
function findByHandler(handler, root = document) {
    return handler
        ? [...root.querySelectorAll('[onclick]')].find(el => el.getAttribute('onclick') === handler)
        : null;
}

// Parses markup with one root element.
function elementFrom(html) {
    const template = document.createElement('template');
    template.innerHTML = html.trim();
    return template.content.firstElementChild;
}

// Applies the differences between two versions of a node's markup to the node itself. State added at
// run time (open class, pressed buttons, scroll position) is in neither version and stays.
function patchNode(live, was, now) {
    if (was.isEqualNode(now)) return;
    const changedKind = live.nodeName !== now.nodeName || was.nodeName !== now.nodeName ||
        (now.nodeType === Node.ELEMENT_NODE && was.getAttribute('data-needs') !== now.getAttribute('data-needs'));
    if (changedKind) return live.replaceWith(now.cloneNode(true));
    if (now.nodeType !== Node.ELEMENT_NODE) {
        live.data = now.data;
        return;
    }
    [...now.attributes].forEach(({ name, value }) => {
        if (was.getAttribute(name) !== value) live.setAttribute(name, value);
    });
    [...was.attributes].forEach(({ name }) => {
        if (!now.hasAttribute(name)) live.removeAttribute(name);
    });
    const [liveNodes, wasNodes, nowNodes] = [live, was, now].map(node => [...node.childNodes]);
    if (liveNodes.length !== wasNodes.length) return live.replaceChildren(...now.cloneNode(true).childNodes);
    nowNodes.forEach((node, i) => {
        if (i < liveNodes.length) patchNode(liveNodes[i], wasNodes[i], node);
        else live.append(node.cloneNode(true));
    });
    liveNodes.slice(nowNodes.length).forEach(node => node.remove());
}

// Brings a list in line with `items` (one root element each) and leaves unchanged entries in the
// page, so a live update neither replays their animations nor takes the focus away. A changed entry
// with a data-key is updated in place, so an open row does not close and unfold again.
function syncList(container, items) {
    if (!container) return;
    const focused = container.contains(document.activeElement) ? document.activeElement : null;
    const handler = focused?.getAttribute('onclick');
    const linkIndex = focused ? [...container.querySelectorAll('a[href]')].indexOf(focused) : -1;

    const kept = new Map();
    const changed = new Map();
    [...container.children].forEach(node => {
        if (items.includes(node.sourceHtml) && !kept.has(node.sourceHtml)) kept.set(node.sourceHtml, node);
        else if (node.sourceHtml && node.dataset.key) changed.set(node.dataset.key, node);
        else node.remove();
    });
    items.filter(html => changed.size > 0 && !kept.has(html)).forEach(html => {
        const now = elementFrom(html);
        const node = changed.get(now.dataset.key);
        if (!node) return;
        changed.delete(now.dataset.key);
        patchNode(node, elementFrom(node.sourceHtml), now);
        node.sourceHtml = html;
        kept.set(html, node);
    });
    changed.forEach(node => node.remove());
    items.forEach((html, i) => {
        let node = kept.get(html);
        kept.delete(html);
        if (!node) {
            node = elementFrom(html);
            node.sourceHtml = html;
        }
        if (container.children[i] !== node) container.insertBefore(node, container.children[i] || null);
    });

    if (focused && !focused.isConnected) {
        const next = findByHandler(handler, container) || container.querySelectorAll('a[href]')[linkIndex];
        next?.focus({ preventScroll: true });
    }
}

// Fills a .kpis strip. Entries: { label, value, colour, meter (0-100), meterColour, left, right }.
// The elements stay in the page, so numbers update in place and the meters glide.
function renderKpis(id, entries) {
    const box = document.getElementById(id);
    if (box.childElementCount !== entries.length) {
        box.innerHTML = entries.map(() => `
            <div class="kpi"><div class="eyebrow"></div><div class="kpi-value"></div><div class="meter"><i></i></div>
                <div class="kpi-foot"><span class="truncate"></span><span class="whitespace-nowrap"></span></div></div>`).join('');
    }
    entries.forEach((entry, i) => {
        const [label, value, meter, foot] = box.children[i].children;
        label.textContent = entry.label;
        value.textContent = entry.value;
        value.style.color = entry.colour || '';
        meter.firstElementChild.style.setProperty('--w', `${Math.max(0, Math.min(100, entry.meter || 0))}%`);
        meter.firstElementChild.style.setProperty('--c', entry.meterColour || 'var(--accent)');
        foot.children[0].textContent = entry.left || '';
        foot.children[1].textContent = entry.right || '';
    });
}

// Opens and closes the .fold-group rows of a list to match a set of keys. The state is kept out of
// the rows' markup, so toggling only moves a class and the height can animate.
function applyFolds(container, openKeys) {
    container?.querySelectorAll('.fold-group').forEach(group => {
        const open = openKeys.has(group.dataset.key);
        group.classList.toggle('open', open);
        group.querySelector('[data-fold-toggle]').setAttribute('aria-expanded', String(open));
    });
}

// Replaces a table's markup, keeping its horizontal scroll and the focused control.
function replaceKeepingPlace(box, html) {
    const scrolled = box.querySelector('.table-scroll')?.scrollLeft || 0;
    const handler = box.contains(document.activeElement) ? document.activeElement.getAttribute('onclick') : null;
    box.innerHTML = html;
    const scroller = box.querySelector('.table-scroll');
    if (scroller) scroller.scrollLeft = scrolled;
    findByHandler(handler, box)?.focus({ preventScroll: true });
}

// Dialogs move focus inside, keep Tab inside and give focus back when closed.
let dialogReturnFocus = null;

// Shows or hides a dialog and manages focus.
function setModalOpen(id, open) {
    const modal = document.getElementById(id);
    if (!modal) return;
    const wasOpen = !modal.classList.contains('hidden');
    if (open === wasOpen) return;
    modal.classList.toggle('hidden', !open);
    modal.classList.toggle('flex', open);
    if (open) {
        dialogReturnFocus = document.activeElement;
        modal.querySelector('input:not([type="hidden"]), select, textarea, button')?.focus();
    } else if (dialogReturnFocus) {
        const target = dialogReturnFocus.isConnected
            ? dialogReturnFocus
            : findByHandler(dialogReturnFocus.getAttribute('onclick'));
        target?.focus();
        dialogReturnFocus = null;
    }
}

// Keeps Tab and Shift+Tab inside the open dialog.
function trapDialogFocus(event) {
    if (event.key !== 'Tab') return;
    const modal = document.querySelector('[aria-modal="true"]:not(.hidden)');
    if (!modal) return;
    const focusable = [...modal.querySelectorAll('a[href], button, input:not([type="hidden"]), select, textarea')]
        .filter(el => !el.disabled && el.offsetParent !== null);
    if (focusable.length === 0) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && (document.activeElement === first || !modal.contains(document.activeElement))) {
        event.preventDefault();
        last.focus();
    } else if (!event.shiftKey && (document.activeElement === last || !modal.contains(document.activeElement))) {
        event.preventDefault();
        first.focus();
    }
}

// Clickable non-button elements marked role="button" also react to Enter and Space.
function activateRoleButtons(event) {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    if (!event.target.matches?.('[role="button"]:not(button)')) return;
    event.preventDefault();
    event.target.click();
}

// Global keyboard handlers.
document.addEventListener('keydown', trapDialogFocus);
document.addEventListener('keydown', activateRoleButtons);

// Lazily creates the shared audio context and resumes it if the browser suspended it.
function getAudioContext() {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!sharedAudioContext) {
        sharedAudioContext = new AudioCtx();
    }
    if (sharedAudioContext.state === 'suspended') {
        sharedAudioContext.resume().catch(() => {});
    }
    return sharedAudioContext;
}

// ==========================================
// 1. SES VE BİLDİRİM MOTORU
// ==========================================
// Plays a short synthesized tone: sawtooth for critical, rising chime for success, one beep otherwise.
function playAlertTone(type = 'info') {
    try {
        const ctx = getAudioContext();
        if (!ctx) return;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.connect(gain);
        gain.connect(ctx.destination);

        if (type === 'critical') {
            osc.type = 'sawtooth';
            osc.frequency.setValueAtTime(740, ctx.currentTime);
            osc.frequency.setValueAtTime(520, ctx.currentTime + 0.14);
            gain.gain.setValueAtTime(0.12, ctx.currentTime);
            gain.gain.exponentialRampToValueAtTime(0.008, ctx.currentTime + 0.35);
            osc.start();
            osc.stop(ctx.currentTime + 0.35);
        } else if (type === 'success') {
            osc.type = 'sine';
            osc.frequency.setValueAtTime(523.25, ctx.currentTime);
            osc.frequency.setValueAtTime(659.25, ctx.currentTime + 0.1);
            osc.frequency.setValueAtTime(783.99, ctx.currentTime + 0.2);
            gain.gain.setValueAtTime(0.1, ctx.currentTime);
            gain.gain.exponentialRampToValueAtTime(0.008, ctx.currentTime + 0.35);
            osc.start();
            osc.stop(ctx.currentTime + 0.35);
        } else {
            osc.type = 'sine';
            osc.frequency.setValueAtTime(620, ctx.currentTime);
            gain.gain.setValueAtTime(0.08, ctx.currentTime);
            gain.gain.exponentialRampToValueAtTime(0.008, ctx.currentTime + 0.2);
            osc.start();
            osc.stop(ctx.currentTime + 0.2);
        }
    } catch (_) {}
}

// Appends an auto-dismissing toast and returns it; title and message are escaped.
// Errors stay longer, and the time stops while the pointer or the focus is on the toast.
function showToast(title, message, type = 'info') {
    const container = document.getElementById('toast-container');
    if (!container) return null;

    const icons = {
        critical: 'fa-triangle-exclamation',
        warning: 'fa-bolt',
        success: 'fa-circle-check',
        info: 'fa-bell'
    };
    const tone = icons[type] ? type : 'info';

    const toast = document.createElement('div');
    toast.className = 'toast';
    toast.dataset.tone = tone;
    toast.innerHTML = `
        <i class="fa-solid ${icons[tone]} text-sm mt-0.5" aria-hidden="true"></i>
        <div class="flex-1 min-w-0">
            <div class="font-medium text-[13px]">${escapeHtml(title)}</div>
            <div class="text-xs muted mt-0.5 leading-snug">${escapeHtml(message)}</div>
        </div>
        <button type="button" aria-label="Bildirimi kapat" onclick="this.parentElement.remove()" class="muted text-[13px] cursor-pointer">
            <i class="fa-solid fa-xmark" aria-hidden="true"></i>
        </button>
    `;

    let left = tone === 'critical' ? 10000 : 5500;
    toast.style.setProperty('--life', `${left}ms`);

    container.appendChild(toast);
    // Keep the stack short so it does not bury the page (one toast on phones); errors go last.
    const maxToasts = window.matchMedia('(max-width: 639px)').matches ? 1 : 3;
    while (container.children.length > maxToasts) {
        const older = [...container.children].filter(t => t !== toast);
        (older.find(t => t.dataset.tone !== 'critical') || older[0]).remove();
    }

    let timer = null;
    let startedAt = 0;
    const run = () => {
        if (timer) return;
        startedAt = Date.now();
        timer = setTimeout(() => toast.remove(), left);
    };
    const hold = () => {
        if (!timer) return;
        clearTimeout(timer);
        timer = null;
        left = Math.max(1500, left - (Date.now() - startedAt));
    };
    ['mouseenter', 'focusin'].forEach(name => toast.addEventListener(name, hold));
    ['mouseleave', 'focusout'].forEach(name => toast.addEventListener(name, run));
    run();
    return toast;
}

// Counts from the shown value to the new one. The final text is set even if frames are paused.
function animateNumber(element, value, format) {
    if (!element) return;
    const to = Number(value) || 0;
    const from = Number(element.dataset.value ?? 0);
    element.dataset.value = String(to);
    const finish = () => { element.textContent = format(Number(element.dataset.value)); };
    if (from === to || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        finish();
        return;
    }
    const duration = 1100;
    const start = performance.now();
    // One ease-out (quartic) animation frame.
    const step = (now) => {
        const t = Math.min(1, (now - start) / duration);
        if (Number(element.dataset.value) !== to) return;
        element.textContent = format(from + (to - from) * (1 - Math.pow(1 - t, 4)));
        if (t < 1) window.requestAnimationFrame(step);
        else finish();
    };
    window.requestAnimationFrame(step);
    setTimeout(finish, duration + 80);
}

// A check mark that draws itself in the middle of the screen after an approval.
function celebrateApproval() {
    const burst = document.createElement('div');
    burst.className = 'approval-burst';
    burst.setAttribute('aria-hidden', 'true');
    burst.innerHTML = '<svg viewBox="0 0 52 52"><circle cx="26" cy="26" r="24"/><path d="m16 27 7 7 14-15"/></svg>';
    document.body.appendChild(burst);
    setTimeout(() => burst.remove(), 1750);
}
