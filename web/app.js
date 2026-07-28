// ============ 工具函数 ============
const $ = (s) => document.querySelector(s);
const $$ = (s) => document.querySelectorAll(s);
// 仅在内容真正变化时写入，避免定时刷新中重复 set innerHTML/textContent 造成文字闪烁
function setHTML(el, html) { if (el && el._lastHTML !== html) { el.innerHTML = html; el._lastHTML = html; } }
function setText(el, txt) { if (el && el._lastText !== txt) { el.textContent = txt; el._lastText = txt; } }

function fmtBytes(b) {
    if (b == null || isNaN(b)) return '--';
    if (b < 1024) return b + ' B';
    const u = ['KB', 'MB', 'GB', 'TB'];
    let i = -1;
    do { b /= 1024; i++; } while (b >= 1024 && i < u.length - 1);
    return b.toFixed(b < 10 ? 2 : 1) + ' ' + u[i];
}

function fmtRate(bps) {
    if (bps == null || isNaN(bps) || bps < 0) bps = 0;
    return fmtBytes(bps) + '/s';
}

function fmtDuration(sec) {
    if (!sec || sec < 0) return '--';
    const d = Math.floor(sec / 86400);
    const h = Math.floor((sec % 86400) / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = Math.floor(sec % 60);
    if (d > 0) return `${d}${t('duration.d')} ${h}${t('duration.h')} ${m}${t('duration.m')}`;
    if (h > 0) return `${h}${t('duration.h')} ${m}${t('duration.m')} ${s}${t('duration.s')}`;
    if (m > 0) return `${m}${t('duration.m')} ${s}${t('duration.s')}`;
    return `${s}${t('duration.s')}`;
}

function fmtTime(ts) {
    if (!ts) return '--';
    const d = new Date(ts * 1000);
    return d.toLocaleString(LOCALES[currentLang] || 'en-US', { hour12: false });
}

// 格式化累计 CPU 时间（秒），对应 top 的 TIME+ 列：m:ss 或 h:mm:ss
function fmtCpuTime(sec) {
    if (sec == null || isNaN(sec) || sec < 0) return '--';
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    if (m >= 60) {
        const h = Math.floor(m / 60);
        return `${h}:${String(m % 60).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    }
    return `${m}:${String(s).padStart(2, '0')}`;
}

// 颜色根据数值变化
function pctColor(p) {
    if (p < 50) return '#34e0a1';
    if (p < 80) return '#ffb454';
    return '#ff6b6b';
}
function tempColor(t) {
    if (t < 50) return '#34e0a1';
    if (t < 70) return '#ffb454';
    return '#ff6b6b';
}

// ============ 主题切换（白天/黑夜） ============
const THEME_KEY = 'rpi_theme';
// 主题版本号：每次切换主题递增，用于令仪表盘签名失效以强制重绘刷新颜色
let themeVersion = 0;
// 读取 CSS 变量，使 canvas 绘制的网格/文字颜色随主题切换
function cssVar(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}
function setTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    const btn = $('#theme-toggle');
    if (btn) btn.textContent = (theme === 'light') ? '🌙' : '☀️';
    themeVersion++;
}
function toggleTheme() {
    const cur = document.documentElement.getAttribute('data-theme') || 'dark';
    const next = cur === 'light' ? 'dark' : 'light';
    try { localStorage.setItem(THEME_KEY, next); } catch (e) { /* ignore */ }
    setTheme(next);
    // 切换后重绘图表与仪表盘，刷新坐标/网格颜色
    refreshHistory();
    refreshCurrent();
}
// 初始化主题（在解析 HTML 前避免闪烁：index.html 内联了一段提前设置的脚本）
setTheme(localStorage.getItem(THEME_KEY) || 'dark');
$('#theme-toggle').addEventListener('click', toggleTheme);

// ============ 国际化 i18n ============
// 翻译文案通过 web/i18n/*.json 配置文件提供，新增语言只需添加对应的 xx.json
// 并在 web/i18n/languages.json 中登记。默认中文，用户选择持久化到 localStorage。
const LANG_KEY = 'rpi_lang';
const LOCALES = { zh: 'zh-CN', en: 'en-US', ja: 'ja-JP', ko: 'ko-KR', ru: 'ru-RU', de: 'de-DE', fr: 'fr-FR' };
let currentLang = 'zh';
let i18n = {};                 // 当前语言翻译表
let availableLangs = [         // 可用语言（从 languages.json 加载，失败时回退）
    { code: 'zh', name: '中文', short: '中' },
    { code: 'en', name: 'English', short: 'EN' },
    { code: 'ja', name: '日本語', short: '日' },
    { code: 'ko', name: '한국어', short: '한' },
    { code: 'ru', name: 'Русский', short: 'Рус' },
    { code: 'de', name: 'Deutsch', short: 'De' },
    { code: 'fr', name: 'Français', short: 'Fr' }
];
let appStarted = false;        // 是否已进入主应用：切换语言时据此决定是否重渲染动态内容
// 语言版本号：每次切换语言递增，用于强制重建含文案的动态区块（多核/网络/告警）以刷新译文
let langVersion = 0;

// 取翻译：t('stat.cpu') 或带参数 t('panel.cores.sub', { n: 3 })
function t(key, params) {
    let s = i18n[key];
    if (s == null) s = key;
    if (params) {
        Object.keys(params).forEach(k => {
            s = s.replace(new RegExp('\\{' + k + '\\}', 'g'), params[k]);
        });
    }
    return s;
}

// 将所有带 data-i18n* 的元素按当前语言刷新
function applyTranslations() {
    document.documentElement.lang = LOCALES[currentLang] || currentLang;
    // 统一走 setText/setHTML 缓存：仅在内容变化时写入 DOM，
    // 既避免无谓重排，也保证 i18n 与数据刷新共用同一套缓存、不会互相留下脏值。
    document.querySelectorAll('[data-i18n]').forEach(el => {
        setText(el, t(el.dataset.i18n));
    });
    document.querySelectorAll('[data-i18n-ph]').forEach(el => {
        const v = t(el.dataset.i18nPh);
        if (el._lastPh !== v) { el.placeholder = v; el._lastPh = v; }
    });
    document.querySelectorAll('[data-i18n-title]').forEach(el => {
        const v = t(el.dataset.i18nTitle);
        if (el._lastTitle !== v) { el.title = v; el._lastTitle = v; }
    });
    const docTitle = t('app.title');
    if (document.title !== docTitle) document.title = docTitle;
    // 语言下拉：构建选项并同步当前显示与选中高亮
    if ($('#lang-menu')) {
        buildLangOptions();
        updateLangDisplay();
    }
}

// 构建语言下拉选项（仅在语言清单变化时重建）
function buildLangOptions() {
    const menu = $('#lang-menu');
    if (!menu) return;
    const sig = availableLangs.map(l => l.code).join(',');
    if (menu.dataset.sig === sig) return;
    menu.dataset.sig = sig;
    menu.innerHTML = availableLangs.map(l =>
        `<div class="lang-option" data-code="${l.code}" role="option">${escapeHtml(l.name)}</div>`
    ).join('');
}

// 同步下拉按钮的当前语言文案与选项选中态
function updateLangDisplay() {
    const meta = availableLangs.find(l => l.code === currentLang);
    const cur = $('.lang-current');
    if (cur && meta) setText(cur, meta.name);
    $$('#lang-menu .lang-option').forEach(opt => {
        opt.classList.toggle('selected', opt.dataset.code === currentLang);
    });
}

// 加载某个语言的翻译配置文件
async function loadLang(code) {
    try {
        const res = await fetch(`/i18n/${code}.json`, { cache: 'no-cache' });
        if (res.ok) {
            i18n = await res.json();
            return true;
        }
    } catch (e) { /* ignore */ }
    return false;
}

// 加载可用语言清单（配置文件）
async function loadLangManifest() {
    try {
        const res = await fetch('/i18n/languages.json', { cache: 'no-cache' });
        if (res.ok) {
            const list = await res.json();
            if (Array.isArray(list) && list.length) availableLangs = list;
        }
    } catch (e) { /* ignore */ }
}

// 切换语言并持久化到 localStorage
async function setLanguage(code) {
    currentLang = code;
    try { localStorage.setItem(LANG_KEY, code); } catch (e) { /* ignore */ }
    await loadLang(code);
    applyTranslations();
    langVersion++;  // 递增后，含文案的动态区块会在下次刷新时重建以更新译文
    // 重新渲染动态内容，使动态文本跟随语言切换
    if (appStarted) {
        refreshCurrent();
        refreshInfo();
        refreshHistory();
        refreshAlerts();
        // 进程弹窗处于打开状态时，同步刷新表头与摘要译文
        if (!$('#procs-modal').classList.contains('hidden')) refreshProcs();
    }
}

// 语言下拉交互：按钮展开/收起，选项点击切换语言，外部点击 / Esc 收起
(function setupLangDropdown() {
    const btn = $('#lang-select');
    const menu = $('#lang-menu');
    const wrap = $('#lang-dropdown');
    if (!btn || !menu || !wrap) return;
    function close() { menu.classList.remove('open'); btn.setAttribute('aria-expanded', 'false'); }
    btn.addEventListener('click', () => {
        const open = menu.classList.toggle('open');
        btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    menu.addEventListener('click', (e) => {
        const opt = e.target.closest('.lang-option');
        if (!opt) return;
        if (opt.dataset.code && opt.dataset.code !== currentLang) setLanguage(opt.dataset.code);
        close();
    });
    document.addEventListener('click', (e) => {
        if (menu.classList.contains('open') && !wrap.contains(e.target)) close();
    });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
})();

// ============ API ============
// 未登录错误使用稳定哨兵值，避免与可翻译文案耦合（catch 处据此判断）
const ERR_NOT_AUTH = '__not_auth__';
async function api(path, opts = {}) {
    const res = await fetch(path, { ...opts, headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) } });
    if (res.status === 401) {
        showLogin();
        throw new Error(ERR_NOT_AUTH);
    }
    if (!res.ok) throw new Error(t('api.failed') + ': ' + res.status);
    return res;
}

let authEnabled = false;

function showLogin() {
    $('#login-overlay').classList.remove('hidden');
    $('#app').classList.add('hidden');
    $('#logout-btn').classList.add('hidden');
}
function showApp() {
    $('#login-overlay').classList.add('hidden');
    $('#app').classList.remove('hidden');
}

// ============ 登录 ============
$('#login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('#login-btn');
    btn.disabled = true; btn.textContent = t('login.submitting');
    $('#login-error').textContent = '';
    try {
        const res = await fetch('/api/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username: $('#login-user').value, password: $('#login-pass').value })
        });
        if (res.ok) {
            authEnabled = true;
            $('#logout-btn').classList.remove('hidden');
            showApp();
            startAll();
        } else if (res.status === 401) {
            $('#login-error').textContent = t('login.error.credentials');
        } else {
            $('#login-error').textContent = t('login.error.failed');
        }
    } catch (err) {
        $('#login-error').textContent = t('login.error.network');
    } finally {
        btn.disabled = false; btn.textContent = t('login.submit');
    }
});

$('#logout-btn').addEventListener('click', async () => {
    await fetch('/api/logout', { method: 'POST' });
    showLogin();
});

// ============ 圆环仪表盘 ============
function drawGauge(canvas, value, max, color, suffix = '%') {
    const dpr = window.devicePixelRatio || 1;
    // 值/颜色/主题/dpr 均未变化时跳过重绘，避免每 3 秒清空 canvas 造成无谓重排与闪烁
    const sig = `${value}|${color}|${suffix}|${dpr}|${themeVersion}`;
    if (canvas._gaugeSig === sig) return;
    canvas._gaugeSig = sig;
    const ctx = canvas.getContext('2d');
    // 固定逻辑尺寸（与 CSS .gauge-wrap 一致）。
    // 关键：必须用 canvas.style 固定显示尺寸，不能读 canvas.clientWidth 来设 canvas.width，
    // 因为 canvas 无 CSS 宽度时其显示尺寸由 width 属性决定，设置 canvas.width 会改变 clientWidth，
    // 形成 clientWidth → canvas.width → clientWidth 的正反馈，导致每帧不断放大（160→200→250→…）。
    const size = 160;
    canvas.style.width = size + 'px';
    canvas.style.height = size + 'px';
    canvas.width = Math.round(size * dpr);
    canvas.height = Math.round(size * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size, size);

    const cx = size / 2, cy = size / 2, r = size / 2 - 14;
    const start = Math.PI * 0.75, end = Math.PI * 2.25;

    // 背景轨道
    ctx.beginPath();
    ctx.arc(cx, cy, r, start, end);
    ctx.lineWidth = 10;
    ctx.strokeStyle = cssVar('--chart-grid');
    ctx.lineCap = 'round';
    ctx.stroke();

    // 数值弧
    const ratio = Math.max(0, Math.min(1, value / max));
    if (ratio > 0) {
        const grad = ctx.createLinearGradient(0, 0, size, size);
        grad.addColorStop(0, color);
        grad.addColorStop(1, '#7b6cff');
        ctx.beginPath();
        ctx.arc(cx, cy, r, start, start + (end - start) * ratio);
        ctx.lineWidth = 10;
        ctx.strokeStyle = grad;
        ctx.lineCap = 'round';
        ctx.stroke();
    }
}

// ============ 折线图 ============
// 保存各图表的绘制状态（刻度、数据），用于鼠标悬停定位
const chartStates = new Map();

function drawLineChart(canvas, series, opts = {}, hoverX = null) {
    // series: [{ data: [{t, v}], color, label }]
    const ctx = canvas.getContext('2d');
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth || 400, h = 180;
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const padL = 38, padR = 12, padT = 12, padB = 26;
    const cw = w - padL - padR, ch = h - padT - padB;

    // 确定范围
    let all = [];
    series.forEach(s => all = all.concat(s.data));
    if (all.length === 0) {
        ctx.fillStyle = cssVar('--chart-empty');
        ctx.font = '13px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(t('chart.nodata'), w / 2, h / 2);
        chartStates.delete(canvas);
        return;
    }
    let yMin = opts.yMin != null ? opts.yMin : Math.min(...all.map(p => p.v));
    let yMax = opts.yMax != null ? opts.yMax : Math.max(...all.map(p => p.v));
    if (opts.yMin == null && yMin > 0) yMin = 0;
    if (yMax === yMin) yMax = yMin + 1;
    const yPad = (yMax - yMin) * 0.1;
    if (opts.yMin == null) yMin -= yPad;
    yMax += yPad;

    const tMin = Math.min(...all.map(p => p.t));
    const tMax = Math.max(...all.map(p => p.t));
    const xScale = (t) => padL + (t - tMin) / (tMax - tMin || 1) * cw;
    const yScale = (v) => padT + (1 - (v - yMin) / (yMax - yMin || 1)) * ch;

    // 保存状态供 tooltip 使用
    chartStates.set(canvas, { series, opts, tMin, tMax, yMin, yMax, padL, padR, padT, padB, cw, ch, w, h });

    // 网格 + Y 轴
    ctx.strokeStyle = cssVar('--chart-grid');
    ctx.fillStyle = cssVar('--chart-text');
    ctx.font = '11px sans-serif';
    ctx.textAlign = 'right';
    ctx.lineWidth = 1;
    const gridN = 4;
    for (let i = 0; i <= gridN; i++) {
        const y = padT + (ch / gridN) * i;
        ctx.beginPath();
        ctx.moveTo(padL, y); ctx.lineTo(w - padR, y);
        ctx.stroke();
        const val = yMax - (yMax - yMin) / gridN * i;
        ctx.fillText(val.toFixed(opts.decimals || 0), padL - 6, y + 4);
    }

    // X 轴时间标签
    ctx.textAlign = 'center';
    const xN = 5;
    for (let i = 0; i <= xN; i++) {
        const t = tMin + (tMax - tMin) / xN * i;
        const x = xScale(t);
        const d = new Date(t * 1000);
        const label = (tMax - tMin) > 86400
            ? `${d.getMonth() + 1}/${d.getDate()}`
            : `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
        ctx.fillText(label, x, h - 8);
    }

    // 绘制每条线
    series.forEach(s => {
        if (s.data.length < 1) return;
        // 填充渐变
        ctx.beginPath();
        s.data.forEach((p, i) => {
            const x = xScale(p.t), y = yScale(p.v);
            if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        });
        ctx.lineTo(xScale(s.data[s.data.length - 1].t), padT + ch);
        ctx.lineTo(xScale(s.data[0].t), padT + ch);
        ctx.closePath();
        const grad = ctx.createLinearGradient(0, padT, 0, padT + ch);
        grad.addColorStop(0, s.color + '40');
        grad.addColorStop(1, s.color + '00');
        ctx.fillStyle = grad;
        ctx.fill();

        // 线
        ctx.beginPath();
        s.data.forEach((p, i) => {
            const x = xScale(p.t), y = yScale(p.v);
            if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        });
        ctx.strokeStyle = s.color;
        ctx.lineWidth = 2;
        ctx.lineJoin = 'round';
        ctx.stroke();
    });

    // 鼠标悬停十字线 + 数据点
    if (hoverX != null) {
        const hx = Math.max(padL, Math.min(w - padR, hoverX));
        ctx.strokeStyle = cssVar('--chart-cross');
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(hx, padT);
        ctx.lineTo(hx, padT + ch);
        ctx.stroke();
        ctx.setLineDash([]);
        const t = tMin + (hx - padL) / cw * (tMax - tMin);
        series.forEach(s => {
            let nearest = null, best = Infinity;
            s.data.forEach(p => {
                const dd = Math.abs(p.t - t);
                if (dd < best) { best = dd; nearest = p; }
            });
            if (nearest) {
                const x = xScale(nearest.t), y = yScale(nearest.v);
                ctx.beginPath();
                ctx.arc(x, y, 4.5, 0, Math.PI * 2);
                ctx.fillStyle = s.color;
                ctx.fill();
                ctx.lineWidth = 2;
                ctx.strokeStyle = '#0b0f1a';
                ctx.stroke();
            }
        });
    }
}

// 构建 tooltip 内容
function buildChartTooltip(st, t) {
    const d = new Date(t * 1000);
    const timeStr = d.toLocaleString(LOCALES[currentLang] || 'en-US', { hour12: false });
    const unit = st.opts.unit || '%';
    let rows = '';
    st.series.forEach(s => {
        let nearest = null, best = Infinity;
        s.data.forEach(p => {
            const dd = Math.abs(p.t - t);
            if (dd < best) { best = dd; nearest = p; }
        });
        if (nearest) {
            rows += `<div class="tt-row"><span class="tt-dot" style="background:${s.color}"></span>` +
                `<span class="tt-label">${s.label || ''}</span>` +
                `<span class="tt-val">${nearest.v.toFixed(st.opts.decimals || 0)}${unit}</span></div>`;
        }
    });
    return `<div class="tt-time">${timeStr}</div>${rows}`;
}

function showChartTooltip(html, clientX, clientY) {
    const tip = $('#chart-tooltip');
    tip.innerHTML = html;
    tip.classList.add('show');
    const pad = 14;
    let left = clientX + pad, top = clientY + pad;
    const tw = tip.offsetWidth, th = tip.offsetHeight;
    if (left + tw > window.innerWidth - 8) left = clientX - tw - pad;
    if (top + th > window.innerHeight - 8) top = clientY - th - pad;
    tip.style.left = left + 'px';
    tip.style.top = top + 'px';
}

function hideChartTooltip() {
    $('#chart-tooltip').classList.remove('show');
}

// 为每个折线图绑定鼠标悬停事件
$$('.line-chart').forEach(canvas => {
    let raf = null;
    canvas.addEventListener('mousemove', (e) => {
        const rect = canvas.getBoundingClientRect();
        const x = e.clientX - rect.left;
        if (raf) cancelAnimationFrame(raf);
        raf = requestAnimationFrame(() => {
            const st = chartStates.get(canvas);
            if (!st) return;
            drawLineChart(canvas, st.series, st.opts, x);
            const hx = Math.max(st.padL, Math.min(st.w - st.padR, x));
            const t = st.tMin + (hx - st.padL) / st.cw * (st.tMax - st.tMin);
            showChartTooltip(buildChartTooltip(st, t), e.clientX, e.clientY);
        });
    });
    canvas.addEventListener('mouseleave', () => {
        if (raf) cancelAnimationFrame(raf);
        const st = chartStates.get(canvas);
        if (st) drawLineChart(canvas, st.series, st.opts);
        hideChartTooltip();
    });
});

// ============ 渲染：实时状态 ============
let lastNetData = {};

async function refreshCurrent() {
    try {
        const res = await api('/api/current');
        const data = await res.json();
        const snap = data.snapshot, sys = data.sysinfo;

        // 状态指示
        $('#status-pill').classList.remove('offline');
        setText($('#status-text'), t('status.online'));

        // 主机名 / 运行时间
        setText($('#hostname'), sys.hostname || '--');
        setText($('#uptime'), fmtDuration(sys.uptime));

        // CPU
        const cpuP = snap.cpu_overall || 0;
        drawGauge($('canvas[data-gauge="cpu"]'), cpuP, 100, pctColor(cpuP));
        setHTML($('#cpu-text'), `${cpuP.toFixed(1)}<span style="font-size:14px">%</span>`);
        setText($('#cpu-model'), snap.cpu_model || '--');

        // 内存
        const memP = snap.mem_percent || 0;
        drawGauge($('canvas[data-gauge="mem"]'), memP, 100, pctColor(memP));
        setHTML($('#mem-text'), `${memP.toFixed(1)}<span style="font-size:14px">%</span>`);
        setText($('#mem-detail'), `${fmtBytes(snap.mem_used)} / ${fmtBytes(snap.mem_total)}`);

        // 存储
        const diskP = snap.disk_percent || 0;
        drawGauge($('canvas[data-gauge="disk"]'), diskP, 100, pctColor(diskP));
        setHTML($('#disk-text'), `${diskP.toFixed(1)}<span style="font-size:14px">%</span>`);
        setText($('#disk-detail'), `${fmtBytes(snap.disk_used)} / ${fmtBytes(snap.disk_total)}`);

        // 温度
        const temp = snap.temp;
        drawGauge($('canvas[data-gauge="temp"]'), Math.max(0, temp), 90, tempColor(temp), '°C');
        if (temp < 0) {
            setHTML($('#temp-text'), `--<span style="font-size:14px">°C</span>`);
        } else {
            setHTML($('#temp-text'), `${temp.toFixed(1)}<span style="font-size:14px">°C</span>`);
        }
        setText($('#temp-detail'), temp < 0 ? t('temp.unreadable') : (temp < 50 ? t('temp.normal') : temp < 70 ? t('temp.high') : t('temp.overheat')));

        // 多核
        renderCores(snap.cpu_cores);

        // 网络
        renderNet(snap.net_interfaces);

        // 设备信息
        setText($('#i-hostname'), sys.hostname || '--');
        setText($('#i-os'), sys.os || '--');
        setText($('#i-platform'), sys.platform || '--');
        setText($('#i-cpu'), sys.cpu_model || snap.cpu_model || '--');
        setText($('#i-cores'), sys.core_count || snap.cpu_cores_count || '--');
        setText($('#i-boot'), fmtTime(sys.boot_time));
    } catch (e) {
        if (e.message !== ERR_NOT_AUTH) {
            $('#status-pill').classList.add('offline');
            setText($('#status-text'), t('status.offline'));
        }
    }
}

function renderCores(cores) {
    const grid = $('#cores-grid');
    if (!cores || cores.length === 0) {
        if (grid.dataset.count !== '0') {
            grid.innerHTML = `<div style="color:var(--text-mute);font-size:13px">${t('panel.cores.nodata')}</div>`;
            grid.dataset.count = '0';
        } else {
            grid.firstChild && (grid.firstChild.textContent = t('panel.cores.nodata'));
        }
        return;
    }
    $('#cores-sub').textContent = t('panel.cores.sub', { n: cores.length });
    // 仅当核心数或语言变化时重建结构；否则就地更新数值，避免每 3 秒重建 DOM 造成闪烁，
    // 同时保留 .core-fill 的 width 过渡动画。
    if (parseInt(grid.dataset.count) !== cores.length || grid.dataset.lang !== String(langVersion)) {
        let html = '';
        cores.forEach((p, i) => {
            const c = pctColor(p);
            html += `<div class="core-item">
                <div class="core-top"><span class="core-name">${t('core.name', { n: i })}</span><span class="core-pct" style="color:${c}">${p.toFixed(1)}%</span></div>
                <div class="core-bar"><div class="core-fill" style="width:${p}%;background:linear-gradient(90deg,${c},#7b6cff)"></div></div>
            </div>`;
        });
        grid.innerHTML = html;
        grid.dataset.count = String(cores.length);
        grid.dataset.lang = String(langVersion);
        return;
    }
    // 就地更新：宽度走 CSS transition 平滑过渡，百分比/名称文字直接刷新
    const items = grid.querySelectorAll('.core-item');
    cores.forEach((p, i) => {
        const item = items[i];
        if (!item) return;
        const c = pctColor(p);
        const fill = item.querySelector('.core-fill');
        const pct = item.querySelector('.core-pct');
        const name = item.querySelector('.core-name');
        if (fill) {
            fill.style.width = p + '%';
            fill.style.background = `linear-gradient(90deg,${c},#7b6cff)`;
        }
        if (pct) { pct.style.color = c; pct.textContent = p.toFixed(1) + '%'; }
        if (name) name.textContent = t('core.name', { n: i });
    });
}

function renderNet(ifaces) {
    if (!ifaces) return;
    const container = $('#net-cards');
    // 接口集合或语言变化时才重建结构；否则就地更新流量数值，避免每 3 秒重建
    // 带 backdrop-filter 的网卡卡片造成重排与闪烁。
    const sig = ifaces.map(n => n.name).join(',') + '@' + langVersion;
    if (container.dataset.sig !== sig) {
        container.dataset.sig = sig;
        let html = '';
        ifaces.forEach(ni => {
            const tagClass = ni.is_loopback ? 'lo' : (ni.is_up ? 'up' : 'down');
            const tagText = ni.is_loopback ? t('net.tag.loopback') : (ni.is_up ? t('net.tag.up') : t('net.tag.down'));
            const ipSig = (ni.ipv4 || []).join(',') + '|' + (ni.ipv6 || []).join(',');
            let ipHtml = '';
            (ni.ipv4 || []).forEach(ip => ipHtml += `<span>${ip}</span>`);
            (ni.ipv6 || []).forEach(ip => ipHtml += `<span style="color:#7b6cff">${ip}</span>`);
            if (!ipHtml) ipHtml = `<span>${t('net.noaddr')}</span>`;
            html += `<div class="net-card" data-name="${escapeHtml(ni.name)}" data-ip-sig="${escapeHtml(ipSig)}">
                <div class="net-card-head">
                    <span class="net-icon">📶</span>
                    <span class="net-name">${escapeHtml(ni.name)}</span>
                    <span class="net-tag ${tagClass}">${tagText}</span>
                </div>
                <div class="net-stat"><span class="k">${t('net.upload')}</span><span class="v up-speed">${fmtRate(ni.sent_rate)}</span></div>
                <div class="net-stat"><span class="k">${t('net.download')}</span><span class="v down-speed">${fmtRate(ni.recv_rate)}</span></div>
                <div class="net-stat"><span class="k">${t('net.totalup')}</span><span class="v total-up">${fmtBytes(ni.bytes_sent)}</span></div>
                <div class="net-stat"><span class="k">${t('net.totaldown')}</span><span class="v total-down">${fmtBytes(ni.bytes_recv)}</span></div>
                ${ni.mac ? `<div class="net-stat"><span class="k">${t('net.mac')}</span><span class="v" style="font-family:monospace;font-size:12px">${ni.mac}</span></div>` : ''}
                <div class="ip-list">${ipHtml}</div>
            </div>`;
        });
        container.innerHTML = html || `<div style="color:var(--text-mute)">${t('net.nonic')}</div>`;
        return;
    }
    // 就地更新流量数值；IP 列表仅在变化时刷新
    const cards = container.querySelectorAll('.net-card');
    ifaces.forEach(ni => {
        const card = Array.from(cards).find(c => c.dataset.name === ni.name);
        if (!card) return;
        const setV = (cls, val) => { const el = card.querySelector('.' + cls); if (el) el.textContent = val; };
        setV('up-speed', fmtRate(ni.sent_rate));
        setV('down-speed', fmtRate(ni.recv_rate));
        setV('total-up', fmtBytes(ni.bytes_sent));
        setV('total-down', fmtBytes(ni.bytes_recv));
        const ipSig = (ni.ipv4 || []).join(',') + '|' + (ni.ipv6 || []).join(',');
        if (card.dataset.ipSig !== ipSig) {
            card.dataset.ipSig = ipSig;
            let ipHtml = '';
            (ni.ipv4 || []).forEach(ip => ipHtml += `<span>${ip}</span>`);
            (ni.ipv6 || []).forEach(ip => ipHtml += `<span style="color:#7b6cff">${ip}</span>`);
            if (!ipHtml) ipHtml = `<span>${t('net.noaddr')}</span>`;
            const ipList = card.querySelector('.ip-list');
            if (ipList) ipList.innerHTML = ipHtml;
        }
    });
}

// ============ 渲染：公网 IP / 设备信息 ============
async function refreshInfo() {
    try {
        const res = await api('/api/info');
        const data = await res.json();
        const pub = data.publicip || {};
        setText($('#pub-ipv4'), pub.ipv4 || t('net.unavailable'));
        setText($('#pub-ipv6'), pub.ipv6 || t('net.unavailable'));
        setText($('#pub-updated'), fmtTime(pub.updated));
    } catch (e) { /* ignore */ }
}

$('#refresh-ip-btn').addEventListener('click', async () => {
    const btn = $('#refresh-ip-btn');
    btn.disabled = true; setText(btn, t('common.getting'));
    try {
        const res = await api('/api/publicip?refresh=1');
        const pub = await res.json();
        setText($('#pub-ipv4'), pub.ipv4 || t('net.unavailable'));
        setText($('#pub-ipv6'), pub.ipv6 || t('net.unavailable'));
        setText($('#pub-updated'), fmtTime(pub.updated));
    } catch (e) {
        // 刷新失败：后端 s.pubIP 仍为上次成功值，此处不覆盖显示，仅记录便于排查
        console.warn('refresh public ip failed:', e);
    }
    btn.disabled = false; setText(btn, t('net.refresh'));
});

// ============ 渲染：历史图表 ============
const RANGE_KEY = 'rpi_history_hours';
// 默认显示过去 1 小时，用户选择会持久化到 localStorage，下次自动读取
let currentHours = parseInt(localStorage.getItem(RANGE_KEY)) || 1;

$$('#range-tabs button').forEach(btn => {
    // 初始化时根据已保存的选择高亮对应按钮
    if (parseInt(btn.dataset.hours) === currentHours) {
        btn.classList.add('active');
    } else {
        btn.classList.remove('active');
    }
    btn.addEventListener('click', () => {
        $$('#range-tabs button').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        currentHours = parseInt(btn.dataset.hours);
        try { localStorage.setItem(RANGE_KEY, String(currentHours)); } catch (e) { /* ignore */ }
        refreshHistory();
    });
});

async function refreshHistory() {
    try {
        const res = await api(`/api/history?hours=${currentHours}`);
        const points = await res.json();
        const cpuData = points.map(p => ({ t: p.timestamp, v: p.cpu }));
        const memData = points.map(p => ({ t: p.timestamp, v: p.mem }));
        const tempData = points.map(p => ({ t: p.timestamp, v: p.temp }));

        drawLineChart($('canvas[data-chart="cpu"]'), [{ data: cpuData, color: '#4ad8ff', label: t('chart.label.cpu') }], { yMax: 100, decimals: 0, unit: '%' });
        drawLineChart($('canvas[data-chart="mem"]'), [{ data: memData, color: '#34e0a1', label: t('chart.label.mem') }], { yMax: 100, decimals: 0, unit: '%' });
        drawLineChart($('canvas[data-chart="temp"]'), [{ data: tempData, color: '#ffb454', label: t('chart.label.temp') }], { decimals: 1, unit: '°C' });
        drawLineChart($('canvas[data-chart="combo"]'), [
            { data: cpuData, color: '#4ad8ff', label: t('chart.label.cpu') },
            { data: memData, color: '#34e0a1', label: t('chart.label.mem') }
        ], { yMax: 100, decimals: 0, unit: '%' });
    } catch (e) { /* ignore */ }
}

// ============ 自定义确认弹框（玻璃拟态，替代原生 confirm） ============
// 返回 Promise<boolean>：true=确认，false=取消；支持点击遮罩 / Esc 取消
function showConfirm(message, opts = {}) {
    return new Promise((resolve) => {
        const modal = $('#confirm-modal');
        const okBtn = $('#confirm-ok');
        const cancelBtn = $('#confirm-cancel');
        setText($('#confirm-title'), opts.title || t('common.confirm.title'));
        setText($('#confirm-message'), message);
        setText(okBtn, opts.okText || t('common.confirm.ok'));
        setText(cancelBtn, opts.cancelText || t('common.confirm.cancel'));
        modal.classList.remove('hidden');

        function cleanup() {
            modal.classList.add('hidden');
            okBtn.removeEventListener('click', onOk);
            cancelBtn.removeEventListener('click', onCancel);
            modal.removeEventListener('click', onOverlay);
            document.removeEventListener('keydown', onEsc);
        }
        function onOk() { cleanup(); resolve(true); }
        function onCancel() { cleanup(); resolve(false); }
        function onOverlay(e) { if (e.target === modal) onCancel(); }
        function onEsc(e) { if (e.key === 'Escape') onCancel(); }

        okBtn.addEventListener('click', onOk);
        cancelBtn.addEventListener('click', onCancel);
        modal.addEventListener('click', onOverlay);
        document.addEventListener('keydown', onEsc);
    });
}

// ============ 渲染：CPU 告警记录 ============
async function refreshAlerts() {
    try {
        const res = await api('/api/alerts?limit=50');
        const list = await res.json();
        const tb = $('#alerts-list');
        // 告警 id 列表与语言均未变化时跳过重建，避免每 60 秒无谓重建表格造成闪烁
        const sig = (list || []).map(a => a.id).join(',') + '@' + langVersion;
        const isEmpty = !list || list.length === 0;
        if (tb.dataset.sig === sig) return;
        tb.dataset.sig = sig;
        if (isEmpty) {
            tb.innerHTML = `<tr><td colspan="6" class="alert-empty">${t('alerts.empty')}</td></tr>`;
            return;
        }
        let html = '';
        list.forEach(a => {
            const cpuC = pctColor(a.cpu_overall);
            // 来源徽标：区分系统告警自动抓取与用户手动采集
            const badge = a.source === 'manual'
                ? `<span class="src-badge manual">${t('alert.src.manual')}</span>`
                : `<span class="src-badge alert">${t('alert.src.alert')}</span>`;
            html += `<tr>
                <td>${fmtTime(a.timestamp)}</td>
                <td style="color:${cpuC};font-weight:600">${(a.cpu_overall || 0).toFixed(1)}%</td>
                <td>${(a.mem_percent || 0).toFixed(1)}%</td>
                <td>${a.process_count || 0}</td>
                <td class="alert-reason">${badge}${escapeHtml(a.reason || '')}</td>
                <td><div class="alert-actions">
                    <button class="ghost-btn alert-view-btn" data-id="${a.id}">${t('alerts.view')}</button>
                    <button class="ghost-btn alert-delete-btn" data-id="${a.id}">${t('alerts.delete')}</button>
                </div></td>
            </tr>`;
        });
        tb.innerHTML = html;
        $$('.alert-view-btn').forEach(btn => {
            btn.addEventListener('click', () => openAlertDetail(btn.dataset.id));
        });
        $$('.alert-delete-btn').forEach(btn => {
            btn.addEventListener('click', async () => {
                const ok = await showConfirm(t('alerts.delete.confirm'));
                if (!ok) return;
                btn.disabled = true;
                try {
                    const res = await api(`/api/alerts?id=${btn.dataset.id}`, { method: 'DELETE' });
                    const data = await res.json();
                    if (data && data.ok) refreshAlerts();
                    else btn.disabled = false;
                } catch (e) {
                    // 会话失效时 api() 已触发登录流程，无需额外处理
                    btn.disabled = false;
                }
            });
        });
    } catch (e) { /* ignore */ }
}

async function openAlertDetail(id) {
    try {
        const res = await api(`/api/alerts?id=${id}`);
        const d = await res.json();
        if (!d) return;
        let procs = d.processes || [];
        let rows = '';
        procs.forEach(p => {
            const c = pctColor(p.cpu_percent);
            rows += `<tr>
                <td>${p.pid}</td>
                <td>${escapeHtml(p.user || '--')}</td>
                <td class="proc-name" title="${escapeHtml(p.command)}">${escapeHtml(p.name || '--')}</td>
                <td style="color:${c};font-weight:600">${(p.cpu_percent || 0).toFixed(1)}%</td>
                <td>${(p.mem_percent || 0).toFixed(1)}%</td>
                <td>${fmtBytes(p.rss)}</td>
                <td>${fmtCpuTime(p.cpu_time)}</td>
                <td class="proc-cmd" title="${escapeHtml(p.command)}">${escapeHtml(p.command || '--')}</td>
            </tr>`;
        });
        const summary = `<div class="alert-detail-head">
            <span><b>${t('alerts.detail.time')}</b> ${fmtTime(d.timestamp)}</span>
            <span><b>${t('alerts.detail.cpu')}</b> <span style="color:${pctColor(d.cpu_overall)}">${(d.cpu_overall||0).toFixed(1)}%</span></span>
            <span><b>${t('alerts.detail.mem')}</b> ${(d.mem_percent||0).toFixed(1)}%</span>
            <span><b>${t('alerts.detail.procs')}</b> ${d.process_count||0}</span>
            <span><b>${t('alerts.detail.reason')}</b> ${escapeHtml(d.reason||'')}</span>
        </div>`;
        $('#alert-modal-body').innerHTML = summary +
            `<div class="alert-table-scroll"><table class="alert-table proc-table">
                <thead><tr><th>${t('alerts.detail.pid')}</th><th>${t('alerts.detail.user')}</th><th>${t('alerts.detail.pname')}</th><th>${t('alerts.detail.cpu')}</th><th>${t('alerts.detail.mem')}</th><th>${t('alerts.detail.rss')}</th><th>${t('alerts.detail.cputime')}</th><th>${t('alerts.detail.cmd')}</th></tr></thead>
                <tbody>${rows || `<tr><td colspan="8" class="alert-empty">${t('alerts.detail.nodata')}</td></tr>`}</tbody>
            </table></div>`;
        $('#alert-modal').classList.remove('hidden');
    } catch (e) { /* ignore */ }
}

function escapeHtml(s) {
    if (s == null) return '';
    return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

$('#alert-modal-close').addEventListener('click', () => $('#alert-modal').classList.add('hidden'));
$('#alert-modal').addEventListener('click', (e) => {
    if (e.target.id === 'alert-modal') $('#alert-modal').classList.add('hidden');
});

// ============ 运行进程弹窗 ============
// 按需加载：首页默认不请求进程数据，仅在用户打开弹窗时轮询 /api/processes，关闭即停止。
let procsTimer = null;
let procsHeadLang = -1;            // 表头语言版本，语言切换时强制重建表头刷新列名译文
const procsRowMap = new Map();     // pid -> <tr>：按 PID 复用行做就地更新，避免每轮重建整表造成闪烁

async function refreshProcs() {
    try {
        const res = await api('/api/processes');
        const list = await res.json();
        renderProcs(list || []);
    } catch (e) {
        // 会话失效：停止轮询并交由 api() 已触发的登录流程处理
        if (e && e.message === ERR_NOT_AUTH) closeProcsModal();
    }
}

function renderProcs(procs) {
    const body = $('#procs-modal-body');
    if (!body) return;
    // 语言切换或首次：重建表头骨架（列名走 i18n）
    if (procsHeadLang !== langVersion) {
        body.innerHTML =
            `<div class="procs-summary" id="procs-summary"></div>` +
            `<div class="alert-table-scroll"><table class="alert-table proc-table" id="procs-table">` +
            `<thead><tr>` +
            `<th>${t('alerts.detail.pid')}</th><th>${t('alerts.detail.user')}</th><th>${t('alerts.detail.pname')}</th>` +
            `<th>${t('alerts.detail.cpu')}</th><th>${t('alerts.detail.mem')}</th>` +
            `<th>${t('alerts.detail.rss')}</th><th>${t('alerts.detail.cputime')}</th><th>${t('alerts.detail.cmd')}</th>` +
            `</tr></thead><tbody id="procs-tbody"></tbody></table></div>`;
        procsRowMap.clear();
        procsHeadLang = langVersion;
    }
    setText($('#procs-summary'), t('procs.count', { n: procs.length }));
    const tb = $('#procs-tbody');
    if (!procs.length) {
        if (tb.dataset.empty !== '1') {
            tb.innerHTML = `<tr><td colspan="8" class="alert-empty">${t('alerts.detail.nodata')}</td></tr>`;
            tb.dataset.empty = '1';
        }
        procsRowMap.clear();
        return;
    }
    if (tb.dataset.empty === '1') { tb.innerHTML = ''; delete tb.dataset.empty; }

    const seen = new Set();
    const frag = document.createDocumentFragment();
    procs.forEach(p => {
        const pid = p.pid;
        seen.add(pid);
        let row = procsRowMap.get(pid);
        if (!row) {
            row = document.createElement('tr');
            row.innerHTML = `<td class="proc-pid"></td><td class="proc-user"></td><td class="proc-name"></td><td class="proc-cpu"></td><td class="proc-mem"></td><td class="proc-rss"></td><td class="proc-time"></td><td class="proc-cmd"></td>`;
            procsRowMap.set(pid, row);
        }
        const c = row.children;
        setText(c[0], pid);
        setText(c[1], p.user || '--');
        setText(c[2], p.name || '--');
        c[2].title = p.command || '';
        setText(c[3], (p.cpu_percent || 0).toFixed(1) + '%');
        c[3].style.color = pctColor(p.cpu_percent); c[3].style.fontWeight = '600';
        setText(c[4], (p.mem_percent || 0).toFixed(1) + '%');
        setText(c[5], fmtBytes(p.rss));
        setText(c[6], fmtCpuTime(p.cpu_time));
        setText(c[7], p.command || '--');
        c[7].title = p.command || '';
        frag.appendChild(row);   // appendChild 既有节点即移动，实现按 CPU 降序重排
    });
    // 移除本轮已消失的进程行
    procsRowMap.forEach((row, pid) => { if (!seen.has(pid)) { row.remove(); procsRowMap.delete(pid); } });
    tb.appendChild(frag);
}

function openProcsModal() {
    $('#procs-modal').classList.remove('hidden');
    setText($('#procs-modal-body'), t('common.getting'));
    procsRowMap.clear();
    procsHeadLang = -1;   // 触发表头重建
    refreshProcs();
    if (procsTimer) clearInterval(procsTimer);
    procsTimer = setInterval(refreshProcs, 3000);
}

function closeProcsModal() {
    $('#procs-modal').classList.add('hidden');
    if (procsTimer) { clearInterval(procsTimer); procsTimer = null; }
}

$('#view-procs-btn').addEventListener('click', openProcsModal);
$('#procs-modal-close').addEventListener('click', closeProcsModal);
$('#procs-modal').addEventListener('click', (e) => {
    if (e.target.id === 'procs-modal') closeProcsModal();
});

// 手动采集进程快照：保存当前进程列表（source=manual），与系统告警快照区分，供后期分析
$('#capture-snapshot-btn').addEventListener('click', async () => {
    const btn = $('#capture-snapshot-btn');
    btn.disabled = true;
    setText(btn, t('common.getting'));
    try {
        const res = await api('/api/processes/snapshot', { method: 'POST' });
        const data = await res.json();
        if (data && data.ok) {
            setText(btn, t('procs.snapshot.saved'));
            refreshAlerts();   // 刷新快照列表，新手动快照出现在顶部
            setTimeout(() => { btn.disabled = false; setText(btn, t('procs.snapshot')); }, 1500);
        } else {
            btn.disabled = false; setText(btn, t('procs.snapshot'));
        }
    } catch (e) {
        if (e && e.message === ERR_NOT_AUTH) { closeProcsModal(); return; }
        btn.disabled = false; setText(btn, t('procs.snapshot'));
    }
});

// ============ 启动 ============
function startAll() {
    appStarted = true;
    // 公网 IP 占位文案按当前语言初始化（值元素无 data-i18n，由 refreshInfo 接管覆盖）
    setText($('#pub-ipv4'), t('common.getting'));
    setText($('#pub-ipv6'), t('common.getting'));
    refreshCurrent();
    refreshInfo();
    refreshHistory();
    refreshAlerts();
    // 定时器
    setInterval(refreshCurrent, 3000);
    setInterval(refreshInfo, 30000);
    setInterval(refreshHistory, 60000);
    setInterval(refreshAlerts, 60000);
}

// 初始：通过公开端点 /api/status 判断鉴权状态，避免探测受保护接口产生 401 报错
(async function init() {
    // 先加载语言配置（默认中文，从 localStorage 读取上次选择），再显示界面，避免文案闪烁
    try { currentLang = localStorage.getItem(LANG_KEY) || 'zh'; } catch (e) { currentLang = 'zh'; }
    if (!availableLangs.some(l => l.code === currentLang)) currentLang = 'zh';
    await loadLangManifest();
    await loadLang(currentLang);
    applyTranslations();

    try {
        const res = await fetch('/api/status');
        const data = await res.json();
        if (data.auth_required) {
            $('#logout-btn').classList.remove('hidden');
            if (!data.authenticated) {
                // 需要登录但当前未登录：只显示登录页，不发起任何受保护请求
                authEnabled = true;
                showLogin();
                return;
            }
        }
        // 无需鉴权，或已登录：进入应用
        showApp();
        startAll();
    } catch (e) {
        $('#status-pill').classList.add('offline');
        $('#status-text').textContent = t('status.failed');
        showApp();
        startAll();
    }
})();

// 窗口缩放重绘图表
let resizeTimer;
window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => { refreshCurrent(); refreshHistory(); }, 200);
});
