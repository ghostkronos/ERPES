// Shared helpers: escaping, sounds, notifications.

// ==========================================
// 0. GÜVENLİK VE YARDIMCI FONKSİYONLAR
// ==========================================
let sharedAudioContext = null;

function escapeHtml(value) {
    if (value === null || value === undefined) return '';
    return String(value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function escapeAttrArg(value) {
    return escapeHtml(JSON.stringify(value == null ? '' : String(value)));
}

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

function showToast(title, message, type = 'info') {
    const container = document.getElementById('toast-container');
    if (!container) return;

    const colors = {
        critical: 'border-rose-500/40 bg-[#18181b]/95 text-rose-100',
        warning: 'border-amber-500/40 bg-[#18181b]/95 text-amber-100',
        success: 'border-emerald-500/40 bg-[#18181b]/95 text-emerald-100',
        info: 'border-white/[0.14] bg-[#18181b]/95 text-zinc-100'
    };

    const icons = {
        critical: 'fa-triangle-exclamation text-rose-400',
        warning: 'fa-bolt text-amber-400',
        success: 'fa-circle-check text-emerald-400',
        info: 'fa-bell text-sky-400'
    };

    const toast = document.createElement('div');
    toast.className = `toast-enter flex items-start gap-3 p-3.5 rounded-xl border backdrop-blur-md shadow-2xl max-w-sm ${colors[type] || colors.info}`;
    toast.innerHTML = `
        <i class="fa-solid ${icons[type] || icons.info} text-sm mt-0.5"></i>
        <div class="flex-1 min-w-0">
            <div class="font-semibold text-xs text-white">${escapeHtml(title)}</div>
            <div class="text-[11px] text-zinc-300 mt-0.5 leading-snug">${escapeHtml(message)}</div>
        </div>
        <button onclick="this.parentElement.remove()" class="text-zinc-500 hover:text-white text-xs cursor-pointer">
            <i class="fa-solid fa-xmark"></i>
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
