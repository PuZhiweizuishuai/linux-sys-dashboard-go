package server

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io/fs"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"rpi-status/internal/collector"
	"rpi-status/internal/config"
	"rpi-status/internal/storage"
)

// Server HTTP 服务
type Server struct {
	cfg      *config.Config
	store    *storage.Store
	webFS    fs.FS
	sessions map[string]time.Time
	mu       sync.Mutex
	latest   *collector.Snapshot
	sysInfo  collector.SystemInfo
	pubIP    collector.PublicIP
	// CPU 告警状态
	alertHighSince   time.Time // CPU 持续超阈值的起始时间
	alertCooldownTil time.Time // 告警记录冷却截止时间
}

// New 创建服务
func New(cfg *config.Config, store *storage.Store, webFS fs.FS) *Server {
	s := &Server{
		cfg:      cfg,
		store:    store,
		webFS:    webFS,
		sessions: make(map[string]time.Time),
		sysInfo:  collector.GetSystemInfo(),
		pubIP:    collector.GetPublicIP(true),
	}
	// 初始采集
	snap, _ := collector.Collect()
	s.latest = snap
	return s
}

// RunBackground 启动后台采集：实时刷新 + 按间隔入库 + 清理过期数据
func (s *Server) RunBackground() {
	// 实时刷新（不入库）
	refreshTicker := time.NewTicker(3 * time.Second)
	// 入库
	saveInterval := time.Duration(s.cfg.CollectInterval) * time.Second
	saveTicker := time.NewTicker(saveInterval)
	// 清理
	cleanupTicker := time.NewTicker(1 * time.Hour)
	// 公网 IP
	ipTicker := time.NewTicker(time.Duration(s.cfg.PublicIPInterval) * time.Second)

	lastSave := time.Now()

	go func() {
		for {
			select {
			case <-refreshTicker.C:
				snap, err := collector.Collect()
				if err == nil {
					s.mu.Lock()
					s.latest = snap
					s.mu.Unlock()
				}
			case <-saveTicker.C:
				snap, err := collector.Collect()
				if err == nil {
					s.mu.Lock()
					s.latest = snap
					s.mu.Unlock()
					_ = s.store.Save(snap)
					s.checkAlert(snap)
				}
				lastSave = time.Now()
				_ = lastSave
			case <-cleanupTicker.C:
				_, _ = s.store.Cleanup(s.cfg.RetentionDays)
			case <-ipTicker.C:
				ip := collector.GetPublicIP(true)
				s.mu.Lock()
				s.pubIP = ip
				s.mu.Unlock()
			}
		}
	}()
}

// Routes 返回路由
func (s *Server) Routes() http.Handler {
	mux := http.NewServeMux()

	mux.HandleFunc("/api/login", s.handleLogin)
	mux.HandleFunc("/api/logout", s.handleLogout)
	mux.HandleFunc("/api/status", s.handleStatus)
	mux.HandleFunc("/api/current", s.auth(s.handleCurrent))
	mux.HandleFunc("/api/history", s.auth(s.handleHistory))
	mux.HandleFunc("/api/info", s.auth(s.handleInfo))
	mux.HandleFunc("/api/publicip", s.auth(s.handlePublicIP))
	mux.HandleFunc("/api/alerts", s.auth(s.handleAlerts))
	mux.HandleFunc("/api/processes", s.auth(s.handleProcesses))
	mux.HandleFunc("/api/processes/snapshot", s.auth(s.handleSnapshotCapture))

	// 静态资源
	fileServer := http.FileServer(http.FS(s.webFS))
	mux.HandleFunc("/", s.handleStatic(fileServer))

	return mux
}

// auth 中间件
func (s *Server) auth(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !s.cfg.Auth.Enabled {
			next(w, r)
			return
		}
		if !s.checkSession(r) {
			http.Error(w, "未登录或会话已过期", http.StatusUnauthorized)
			return
		}
		next(w, r)
	}
}

// checkSession 校验当前请求是否已登录（有效则续期），供 auth 中间件与 /api/status 复用
func (s *Server) checkSession(r *http.Request) bool {
	c, err := r.Cookie("rpi_session")
	if err != nil {
		return false
	}
	s.mu.Lock()
	exp, ok := s.sessions[c.Value]
	s.mu.Unlock()
	if !ok || time.Now().After(exp) {
		return false
	}
	// 续期
	s.mu.Lock()
	s.sessions[c.Value] = time.Now().Add(12 * time.Hour)
	s.mu.Unlock()
	return true
}

// handleStatus 公开端点：返回是否需要鉴权、当前请求是否已登录。
// 前端用它判断显示登录页还是直接进入，避免探测 /api/current 产生 401 控制台报错。
func (s *Server) handleStatus(w http.ResponseWriter, r *http.Request) {
	authenticated := true
	if s.cfg.Auth.Enabled {
		authenticated = s.checkSession(r)
	}
	writeJSON(w, map[string]interface{}{
		"auth_required": s.cfg.Auth.Enabled,
		"authenticated": authenticated,
	})
}

func (s *Server) handleLogin(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "方法不允许", http.StatusMethodNotAllowed)
		return
	}
	var creds struct {
		Username string `json:"username"`
		Password string `json:"password"`
	}
	if err := json.NewDecoder(r.Body).Decode(&creds); err != nil {
		http.Error(w, "请求格式错误", http.StatusBadRequest)
		return
	}
	if creds.Username == s.cfg.Auth.Username && creds.Password == s.cfg.Auth.Password {
		token := genToken()
		s.mu.Lock()
		s.sessions[token] = time.Now().Add(12 * time.Hour)
		s.mu.Unlock()
		http.SetCookie(w, &http.Cookie{
			Name:     "rpi_session",
			Value:    token,
			Path:     "/",
			HttpOnly: true,
			MaxAge:   43200,
		})
		w.WriteHeader(http.StatusOK)
		_ = json.NewEncoder(w).Encode(map[string]bool{"ok": true})
		return
	}
	http.Error(w, "用户名或密码错误", http.StatusUnauthorized)
}

func (s *Server) handleLogout(w http.ResponseWriter, r *http.Request) {
	if c, err := r.Cookie("rpi_session"); err == nil {
		s.mu.Lock()
		delete(s.sessions, c.Value)
		s.mu.Unlock()
	}
	http.SetCookie(w, &http.Cookie{Name: "rpi_session", Path: "/", MaxAge: -1})
	w.WriteHeader(http.StatusOK)
}

func (s *Server) handleCurrent(w http.ResponseWriter, r *http.Request) {
	s.mu.Lock()
	snap := s.latest
	s.mu.Unlock()
	if snap == nil {
		snap, _ = collector.Collect()
	}
	// 实时获取系统信息（含当前 uptime）
	info := collector.GetSystemInfo()
	resp := map[string]interface{}{
		"snapshot": snap,
		"sysinfo":  info,
	}
	writeJSON(w, resp)
}

func (s *Server) handleHistory(w http.ResponseWriter, r *http.Request) {
	hours := 24
	if h := r.URL.Query().Get("hours"); h != "" {
		if v, err := strconv.Atoi(h); err == nil && v > 0 {
			hours = v
		}
	}
	points, err := s.store.History(hours)
	if err != nil {
		http.Error(w, "查询失败", http.StatusInternalServerError)
		return
	}
	writeJSON(w, points)
}

// checkAlert CPU 告警检测：CPU 占用持续超过阈值指定时长时，记录一次进程快照。
// 在每个采集周期（默认 60s）调用。冷却期内不重复记录。
func (s *Server) checkAlert(snap *collector.Snapshot) {
	ac := s.cfg.Alert
	if !ac.Enabled {
		return
	}
	now := time.Now()
	s.mu.Lock()
	highSince := s.alertHighSince
	cooldownTil := s.alertCooldownTil
	s.mu.Unlock()

	if snap.CPUOverall >= ac.CPUThreshold {
		if highSince.IsZero() {
			highSince = now
		}
		// 持续达标且已过冷却期 → 记录进程快照
		if now.Sub(highSince) >= time.Duration(ac.DurationSeconds)*time.Second &&
			now.After(cooldownTil) {
			procs := collector.CollectProcesses()
			if limit := s.cfg.ProcessListLimit; limit > 0 && len(procs) > limit {
				procs = procs[:limit]
			}
			reason := fmt.Sprintf("CPU %.1f%% 持续超阈值 %.0f%%（持续≥%ds）",
				snap.CPUOverall, ac.CPUThreshold, ac.DurationSeconds)
			_, _ = s.store.SaveProcessSnapshot(now.Unix(), snap.CPUOverall, snap.MemPercent, reason, "alert", procs)
			s.mu.Lock()
			s.alertCooldownTil = now.Add(time.Duration(ac.CooldownSeconds) * time.Second)
			s.alertHighSince = time.Time{} // 记录后重置，需重新累计
			s.mu.Unlock()
			return
		}
		// 仍在累计中，保留 highSince
		s.mu.Lock()
		s.alertHighSince = highSince
		s.mu.Unlock()
	} else {
		// CPU 回落，重置累计
		s.mu.Lock()
		if !s.alertHighSince.IsZero() {
			s.alertHighSince = time.Time{}
		}
		s.mu.Unlock()
	}
}

// handleAlerts 进程快照列表 / 详情 / 删除。
// GET  ?id=N  返回详情；GET 无 id 返回列表；DELETE ?id=N 删除指定快照及其进程明细。
func (s *Server) handleAlerts(w http.ResponseWriter, r *http.Request) {
	// DELETE: 删除指定快照（含关联的进程明细记录）
	if r.Method == http.MethodDelete {
		idStr := r.URL.Query().Get("id")
		id, err := strconv.ParseInt(idStr, 10, 64)
		if err != nil {
			http.Error(w, "参数错误", http.StatusBadRequest)
			return
		}
		if err := s.store.DeleteProcessSnapshot(id); err != nil {
			http.Error(w, "删除失败", http.StatusInternalServerError)
			return
		}
		writeJSON(w, map[string]bool{"ok": true})
		return
	}
	if idStr := r.URL.Query().Get("id"); idStr != "" {
		id, err := strconv.ParseInt(idStr, 10, 64)
		if err != nil {
			http.Error(w, "参数错误", http.StatusBadRequest)
			return
		}
		detail, err := s.store.GetProcessSnapshot(id)
		if err != nil {
			http.Error(w, "查询失败", http.StatusInternalServerError)
			return
		}
		if detail == nil {
			http.Error(w, "未找到", http.StatusNotFound)
			return
		}
		writeJSON(w, detail)
		return
	}
	limit := 50
	if l := r.URL.Query().Get("limit"); l != "" {
		if v, err := strconv.Atoi(l); err == nil && v > 0 {
			limit = v
		}
	}
	list, err := s.store.ListProcessSnapshots(limit)
	if err != nil {
		http.Error(w, "查询失败", http.StatusInternalServerError)
		return
	}
	writeJSON(w, list)
}

// handleProcesses 返回当前系统进程列表（按 CPU 占用降序），供前端"查看进程"弹窗实时轮询。
// 采集含两次 CPU 采样（约 500ms）；仅在用户打开弹窗时调用，首页默认不加载。
// 返回条数受 config.process_list_limit 控制（0=不限），默认 100。
func (s *Server) handleProcesses(w http.ResponseWriter, r *http.Request) {
	procs := collector.CollectProcesses()
	if limit := s.cfg.ProcessListLimit; limit > 0 && len(procs) > limit {
		procs = procs[:limit]
	}
	if procs == nil {
		procs = []collector.ProcessInfo{}
	}
	writeJSON(w, procs)
}

// handleSnapshotCapture 手动采集当前进程快照并持久化（source=manual），供后期分析。
// 与 checkAlert 自动抓取（source=alert）通过 source 字段区分。
func (s *Server) handleSnapshotCapture(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "方法不允许", http.StatusMethodNotAllowed)
		return
	}
	procs := collector.CollectProcesses()
	if limit := s.cfg.ProcessListLimit; limit > 0 && len(procs) > limit {
		procs = procs[:limit]
	}
	now := time.Now()
	s.mu.Lock()
	var cpuOverall, memPercent float64
	if s.latest != nil {
		cpuOverall = s.latest.CPUOverall
		memPercent = s.latest.MemPercent
	}
	s.mu.Unlock()
	id, err := s.store.SaveProcessSnapshot(now.Unix(), cpuOverall, memPercent, "", "manual", procs)
	if err != nil {
		http.Error(w, "保存失败", http.StatusInternalServerError)
		return
	}
	writeJSON(w, struct {
		OK bool  `json:"ok"`
		ID int64 `json:"id"`
	}{OK: true, ID: id})
}

func (s *Server) handleInfo(w http.ResponseWriter, r *http.Request) {
	info := collector.GetSystemInfo()
	s.mu.Lock()
	pub := s.pubIP
	s.mu.Unlock()
	writeJSON(w, map[string]interface{}{
		"sysinfo":  info,
		"publicip": pub,
	})
}

func (s *Server) handlePublicIP(w http.ResponseWriter, r *http.Request) {
	ip := collector.GetPublicIP(r.URL.Query().Get("refresh") == "1")
	s.mu.Lock()
	s.pubIP = ip
	s.mu.Unlock()
	writeJSON(w, ip)
}

// handleStatic 静态资源处理，未匹配时返回 index.html
func (s *Server) handleStatic(fileServer http.Handler) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		clean := strings.TrimPrefix(r.URL.Path, "/")
		// 根路径、index.html、或不存在的文件：直接写出 index.html 内容
		// 注意：不能把路径改写成 /index.html 再交给 FileServer，因为 FileServer
		// 会把 /index.html 301 重定向回 /，从而造成 ERR_TOO_MANY_REDIRECTS 死循环。
		if clean == "" || clean == "index.html" {
			s.serveIndex(w, r)
			return
		}
		// 存在的静态文件交给 FileServer 处理（如 style.css、app.js）
		if _, err := fs.Stat(s.webFS, clean); err == nil {
			fileServer.ServeHTTP(w, r)
			return
		}
		// 其余未匹配路径回退 index.html（SPA 风格）
		s.serveIndex(w, r)
	}
}

// serveIndex 直接从嵌入资源读取并返回 index.html
func (s *Server) serveIndex(w http.ResponseWriter, r *http.Request) {
	data, err := fs.ReadFile(s.webFS, "index.html")
	if err != nil {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	_, _ = w.Write(data)
}

func writeJSON(w http.ResponseWriter, v interface{}) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(v)
}

func genToken() string {
	b := make([]byte, 24)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}
