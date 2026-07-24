// ============ 工具函数 ============
const $ = (s) => document.querySelector(s);
const $$ = (s) => document.querySelectorAll(s);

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
    if (d > 0) return `${d}天 ${h}时 ${m}分`;
    if (h > 0) return `${h}时 ${m}分 ${s}秒`;
    if (m > 0) return `${m}分 ${s}秒`;
    return `${s}秒`;
}

function fmtTime(ts) {
    if (!ts) return '--';
    const d = new Date(ts * 1000);
    return d.toLocaleString('zh-CN', { hour12: false });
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
// 读取 CSS 变量，使 canvas 绘制的网格/文字颜色随主题切换
function cssVar(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}
function setTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    const btn = $('#theme-toggle');
    if (btn) btn.textContent = (theme === 'light') ? '🌙' : '☀️';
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

// ============ API ============
async function api(path, opts = {}) {
    const res = await fetch(path, { ...opts, headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) } });
    if (res.status === 401) {
        showLogin();
        throw new Error('未登录');
    }
    if (!res.ok) throw new Error('请求失败: ' + res.status);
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
    btn.disabled = true; btn.textContent = '登录中...';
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
            $('#login-error').textContent = '用户名或密码错误';
        } else {
            $('#login-error').textContent = '登录失败';
        }
    } catch (err) {
        $('#login-error').textContent = '网络错误';
    } finally {
        btn.disabled = false; btn.textContent = '登 录';
    }
});

$('#logout-btn').addEventListener('click', async () => {
    await fetch('/api/logout', { method: 'POST' });
    showLogin();
});

// ============ 圆环仪表盘 ============
function drawGauge(canvas, value, max, color, suffix = '%') {
    const ctx = canvas.getContext('2d');
    const dpr = window.devicePixelRatio || 1;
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
        ctx.fillText('暂无数据', w / 2, h / 2);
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
    const timeStr = d.toLocaleString('zh-CN', { hour12: false });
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
        $('#status-text').textContent = '在线';

        // 主机名 / 运行时间
        $('#hostname').textContent = sys.hostname || '--';
        $('#uptime').textContent = fmtDuration(sys.uptime);

        // CPU
        const cpuP = snap.cpu_overall || 0;
        drawGauge($('canvas[data-gauge="cpu"]'), cpuP, 100, pctColor(cpuP));
        $('#cpu-text').innerHTML = `${cpuP.toFixed(1)}<span style="font-size:14px">%</span>`;
        $('#cpu-model').textContent = snap.cpu_model || '--';

        // 内存
        const memP = snap.mem_percent || 0;
        drawGauge($('canvas[data-gauge="mem"]'), memP, 100, pctColor(memP));
        $('#mem-text').innerHTML = `${memP.toFixed(1)}<span style="font-size:14px">%</span>`;
        $('#mem-detail').textContent = `${fmtBytes(snap.mem_used)} / ${fmtBytes(snap.mem_total)}`;

        // 存储
        const diskP = snap.disk_percent || 0;
        drawGauge($('canvas[data-gauge="disk"]'), diskP, 100, pctColor(diskP));
        $('#disk-text').innerHTML = `${diskP.toFixed(1)}<span style="font-size:14px">%</span>`;
        $('#disk-detail').textContent = `${fmtBytes(snap.disk_used)} / ${fmtBytes(snap.disk_total)}`;

        // 温度
        const t = snap.temp;
        drawGauge($('canvas[data-gauge="temp"]'), Math.max(0, t), 90, tempColor(t), '°C');
        if (t < 0) {
            $('#temp-text').innerHTML = `--<span style="font-size:14px">°C</span>`;
        } else {
            $('#temp-text').innerHTML = `${t.toFixed(1)}<span style="font-size:14px">°C</span>`;
        }
        $('#temp-detail').textContent = t < 0 ? '无法读取' : (t < 50 ? '正常' : t < 70 ? '偏高' : '过热');

        // 多核
        renderCores(snap.cpu_cores);

        // 网络
        renderNet(snap.net_interfaces);

        // 设备信息
        $('#i-hostname').textContent = sys.hostname || '--';
        $('#i-os').textContent = sys.os || '--';
        $('#i-platform').textContent = sys.platform || '--';
        $('#i-cpu').textContent = sys.cpu_model || snap.cpu_model || '--';
        $('#i-cores').textContent = sys.core_count || snap.cpu_cores_count || '--';
        $('#i-boot').textContent = fmtTime(sys.boot_time);
    } catch (e) {
        if (e.message !== '未登录') {
            $('#status-pill').classList.add('offline');
            $('#status-text').textContent = '离线';
        }
    }
}

function renderCores(cores) {
    const grid = $('#cores-grid');
    if (!cores || cores.length === 0) {
        grid.innerHTML = '<div style="color:var(--text-mute);font-size:13px">无数据</div>';
        return;
    }
    $('#cores-sub').textContent = `共 ${cores.length} 个核心`;
    let html = '';
    cores.forEach((p, i) => {
        const c = pctColor(p);
        html += `<div class="core-item">
            <div class="core-top"><span class="core-name">核心 ${i}</span><span class="core-pct" style="color:${c}">${p.toFixed(1)}%</span></div>
            <div class="core-bar"><div class="core-fill" style="width:${p}%;background:linear-gradient(90deg,${c},#7b6cff)"></div></div>
        </div>`;
    });
    grid.innerHTML = html;
}

function renderNet(ifaces) {
    if (!ifaces) return;
    const container = $('#net-cards');
    // 过滤掉完全无地址且无流量的 loopback 之外无用接口，但保留主要网卡
    let html = '';
    ifaces.forEach(ni => {
        const tagClass = ni.is_loopback ? 'lo' : (ni.is_up ? 'up' : 'down');
        const tagText = ni.is_loopback ? '回环' : (ni.is_up ? 'UP' : 'DOWN');
        let ipHtml = '';
        (ni.ipv4 || []).forEach(ip => ipHtml += `<span>${ip}</span>`);
        (ni.ipv6 || []).forEach(ip => ipHtml += `<span style="color:#7b6cff">${ip}</span>`);
        if (!ipHtml) ipHtml = '<span>无地址</span>';
        html += `<div class="net-card">
            <div class="net-card-head">
                <span class="net-icon">📶</span>
                <span class="net-name">${ni.name}</span>
                <span class="net-tag ${tagClass}">${tagText}</span>
            </div>
            <div class="net-stat"><span class="k">↑ 上传速率</span><span class="v up-speed">${fmtRate(ni.sent_rate)}</span></div>
            <div class="net-stat"><span class="k">↓ 下载速率</span><span class="v down-speed">${fmtRate(ni.recv_rate)}</span></div>
            <div class="net-stat"><span class="k">累计上传</span><span class="v">${fmtBytes(ni.bytes_sent)}</span></div>
            <div class="net-stat"><span class="k">累计下载</span><span class="v">${fmtBytes(ni.bytes_recv)}</span></div>
            ${ni.mac ? `<div class="net-stat"><span class="k">MAC</span><span class="v" style="font-family:monospace;font-size:12px">${ni.mac}</span></div>` : ''}
            <div class="ip-list">${ipHtml}</div>
        </div>`;
    });
    container.innerHTML = html || '<div style="color:var(--text-mute)">未发现网卡</div>';
}

// ============ 渲染：公网 IP / 设备信息 ============
async function refreshInfo() {
    try {
        const res = await api('/api/info');
        const data = await res.json();
        const pub = data.publicip || {};
        $('#pub-ipv4').textContent = pub.ipv4 || '不可用';
        $('#pub-ipv6').textContent = pub.ipv6 || '不可用';
        $('#pub-updated').textContent = fmtTime(pub.updated);
    } catch (e) { /* ignore */ }
}

$('#refresh-ip-btn').addEventListener('click', async () => {
    const btn = $('#refresh-ip-btn');
    btn.disabled = true; btn.textContent = '获取中...';
    try {
        const res = await api('/api/publicip?refresh=1');
        const pub = await res.json();
        $('#pub-ipv4').textContent = pub.ipv4 || '不可用';
        $('#pub-ipv6').textContent = pub.ipv6 || '不可用';
        $('#pub-updated').textContent = fmtTime(pub.updated);
    } catch (e) { /* ignore */ }
    btn.disabled = false; btn.textContent = '刷新公网IP';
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

        drawLineChart($('canvas[data-chart="cpu"]'), [{ data: cpuData, color: '#4ad8ff', label: 'CPU' }], { yMax: 100, decimals: 0, unit: '%' });
        drawLineChart($('canvas[data-chart="mem"]'), [{ data: memData, color: '#34e0a1', label: '内存' }], { yMax: 100, decimals: 0, unit: '%' });
        drawLineChart($('canvas[data-chart="temp"]'), [{ data: tempData, color: '#ffb454', label: '温度' }], { decimals: 1, unit: '°C' });
        drawLineChart($('canvas[data-chart="combo"]'), [
            { data: cpuData, color: '#4ad8ff', label: 'CPU' },
            { data: memData, color: '#34e0a1', label: '内存' }
        ], { yMax: 100, decimals: 0, unit: '%' });
    } catch (e) { /* ignore */ }
}

// ============ 渲染：CPU 告警记录 ============
async function refreshAlerts() {
    try {
        const res = await api('/api/alerts?limit=50');
        const list = await res.json();
        const tb = $('#alerts-list');
        if (!list || list.length === 0) {
            tb.innerHTML = '<tr><td colspan="6" class="alert-empty">暂无告警记录</td></tr>';
            return;
        }
        let html = '';
        list.forEach(a => {
            const cpuC = pctColor(a.cpu_overall);
            html += `<tr>
                <td>${fmtTime(a.timestamp)}</td>
                <td style="color:${cpuC};font-weight:600">${(a.cpu_overall || 0).toFixed(1)}%</td>
                <td>${(a.mem_percent || 0).toFixed(1)}%</td>
                <td>${a.process_count || 0}</td>
                <td class="alert-reason">${a.reason || '--'}</td>
                <td><button class="ghost-btn alert-view-btn" data-id="${a.id}">查看</button></td>
            </tr>`;
        });
        tb.innerHTML = html;
        $$('.alert-view-btn').forEach(btn => {
            btn.addEventListener('click', () => openAlertDetail(btn.dataset.id));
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
                <td class="proc-name" title="${escapeHtml(p.command)}">${escapeHtml(p.name || '--')}</td>
                <td style="color:${c};font-weight:600">${(p.cpu_percent || 0).toFixed(1)}%</td>
                <td>${(p.mem_percent || 0).toFixed(1)}%</td>
                <td>${fmtBytes(p.rss)}</td>
                <td class="proc-cmd" title="${escapeHtml(p.command)}">${escapeHtml(p.command || '--')}</td>
            </tr>`;
        });
        const summary = `<div class="alert-detail-head">
            <span><b>时间</b> ${fmtTime(d.timestamp)}</span>
            <span><b>CPU</b> <span style="color:${pctColor(d.cpu_overall)}">${(d.cpu_overall||0).toFixed(1)}%</span></span>
            <span><b>内存</b> ${(d.mem_percent||0).toFixed(1)}%</span>
            <span><b>进程数</b> ${d.process_count||0}</span>
            <span><b>原因</b> ${escapeHtml(d.reason||'')}</span>
        </div>`;
        $('#alert-modal-body').innerHTML = summary +
            `<div class="alert-table-scroll"><table class="alert-table proc-table">
                <thead><tr><th>PID</th><th>进程名</th><th>CPU</th><th>内存</th><th>RSS</th><th>命令行</th></tr></thead>
                <tbody>${rows || '<tr><td colspan="6" class="alert-empty">无进程数据</td></tr>'}</tbody>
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

// ============ 启动 ============
function startAll() {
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
        $('#status-text').textContent = '连接失败';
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
