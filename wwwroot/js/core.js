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
    return `€${Number(value || 0).toLocaleString('tr-TR')}`;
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

// Appends an auto-dismissing toast; title and message are escaped.
function showToast(title, message, type = 'info') {
    const container = document.getElementById('toast-container');
    if (!container) return;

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

    container.appendChild(toast);
    // Keep the stack short so it does not bury the page (one toast on phones).
    const maxToasts = window.matchMedia('(max-width: 639px)').matches ? 1 : 3;
    while (container.children.length > maxToasts) container.firstElementChild.remove();
    setTimeout(() => {
        if (toast.parentElement) toast.remove();
    }, 5500);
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
