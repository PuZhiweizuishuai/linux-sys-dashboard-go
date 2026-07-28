package collector

import (
	"encoding/json"
	"io"
	"net/http"
	"os"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/shirou/gopsutil/v3/cpu"
	"github.com/shirou/gopsutil/v3/disk"
	"github.com/shirou/gopsutil/v3/host"
	"github.com/shirou/gopsutil/v3/mem"
	"github.com/shirou/gopsutil/v3/net"
	"github.com/shirou/gopsutil/v3/process"
)

// Snapshot 一次完整的状态快照
type Snapshot struct {
	Timestamp int64 `json:"timestamp"`

	CPUOverall float64   `json:"cpu_overall"`
	CPUCores   []float64 `json:"cpu_cores"`
	CPUModel   string    `json:"cpu_model"`
	CPUCoresCount int    `json:"cpu_cores_count"`

	MemPercent float64 `json:"mem_percent"`
	MemUsed    uint64  `json:"mem_used"`
	MemTotal   uint64  `json:"mem_total"`

	DiskPercent float64 `json:"disk_percent"`
	DiskUsed    uint64  `json:"disk_used"`
	DiskTotal   uint64  `json:"disk_total"`

	Temp float64 `json:"temp"`

	// 网络接口流量（瞬时速率 字节/秒，相对上次采集）
	NetInterfaces []NetIface `json:"net_interfaces"`
}

// NetIface 单个网卡信息
type NetIface struct {
	Name        string   `json:"name"`
	IPv4        []string `json:"ipv4"`
	IPv6        []string `json:"ipv6"`
	MAC         string   `json:"mac"`
	BytesSent   uint64   `json:"bytes_sent"`
	BytesRecv   uint64   `json:"bytes_recv"`
	SentRate    float64  `json:"sent_rate"`  // 字节/秒
	RecvRate    float64  `json:"recv_rate"`  // 字节/秒
	IsUp        bool     `json:"is_up"`
	IsLoopback  bool     `json:"is_loopback"`
}

// SystemInfo 静态/半静态系统信息
type SystemInfo struct {
	Hostname  string `json:"hostname"`
	OS        string `json:"os"`
	Platform  string `json:"platform"`
	Kernel    string `json:"kernel"`
	Uptime    uint64 `json:"uptime"`
	BootTime  uint64 `json:"boot_time"`
	CPUModel  string `json:"cpu_model"`
	CoreCount int    `json:"core_count"`
}

// PublicIP 公网 IP 信息
type PublicIP struct {
	IPv4    string `json:"ipv4"`
	IPv6    string `json:"ipv6"`
	Updated int64  `json:"updated"`
}

var (
	prevNet   map[string]net.IOCountersStat
	prevTime  time.Time
	netMu     sync.Mutex
	ipCache   PublicIP
	ipMu      sync.Mutex
)

// Collect 采集一次完整快照
func Collect() (*Snapshot, error) {
	snap := &Snapshot{Timestamp: time.Now().Unix()}

	// CPU
	cores, err := cpu.Percent(0, true)
	if err == nil {
		snap.CPUCores = cores
		total := 0.0
		for _, c := range cores {
			total += c
		}
		if len(cores) > 0 {
			snap.CPUOverall = total / float64(len(cores))
		}
		snap.CPUCoresCount = len(cores)
	}
	if infos, err := cpu.Info(); err == nil && len(infos) > 0 {
		snap.CPUModel = infos[0].ModelName
	}

	// 内存
	if vm, err := mem.VirtualMemory(); err == nil {
		snap.MemPercent = vm.UsedPercent
		snap.MemUsed = vm.Used
		snap.MemTotal = vm.Total
	}

	// 存储（根分区）
	if du, err := disk.Usage("/"); err == nil {
		snap.DiskPercent = du.UsedPercent
		snap.DiskUsed = du.Used
		snap.DiskTotal = du.Total
	}

	// 温度
	snap.Temp = readTemp()

	// 网络
	snap.NetInterfaces = collectNet()

	return snap, nil
}

// SystemInfo 获取系统静态信息
func GetSystemInfo() SystemInfo {
	info := SystemInfo{}
	if h, err := host.Info(); err == nil {
		info.Hostname = h.Hostname
		info.OS = h.OS
		info.Platform = h.Platform + " " + h.PlatformVersion
		info.Kernel = h.KernelArch
		info.Uptime = h.Uptime
		info.BootTime = h.BootTime
	}
	if infos, err := cpu.Info(); err == nil && len(infos) > 0 {
		info.CPUModel = infos[0].ModelName
	}
	// 核心数优先用逻辑 CPU 数 cpu.Counts(true)。
	// 树莓派(ARM)上 /proc/cpuinfo 无 "cpu cores" 字段，cpu.Info() 返回的每个 InfoStat.Cores 常为 1，
	// 直接取 infos[0].Cores 会得到 1，与实际核心数不符。
	if cs, err := cpu.Counts(true); err == nil && cs > 0 {
		info.CoreCount = cs
	} else if infos, err := cpu.Info(); err == nil && len(infos) > 0 {
		info.CoreCount = len(infos)
	}
	return info
}

// ProcessInfo 进程信息（用于 CPU 告警快照）
type ProcessInfo struct {
	PID        int32   `json:"pid"`
	Name       string  `json:"name"`
	User       string  `json:"user"`        // 进程所有者
	CPUPercent float64 `json:"cpu_percent"` // 占总 CPU 容量百分比
	MemPercent float32 `json:"mem_percent"` // 占总内存百分比
	RSS        uint64  `json:"rss"`
	CPUTime    float64 `json:"cpu_time"` // 累计 CPU 时间（秒），对应 top 的 TIME+
	Command    string  `json:"command"`
}

// CollectProcesses 采集进程列表，按 CPU 占用降序返回全部。
// 通过两次采样 cpu 时间差计算瞬时 CPU 占用（占总 CPU 容量百分比）。
// 返回全部进程，由调用方按需截断（实时视图用配置上限，快照固定 30 条入库）。
func CollectProcesses() []ProcessInfo {
	procs, err := process.Processes()
	if err != nil || len(procs) == 0 {
		return nil
	}
	ncpu, _ := cpu.Counts(true)
	if ncpu <= 0 {
		ncpu = 1
	}

	// 第一次采样：各进程累计 CPU 时间
	first := make(map[int32]float64, len(procs))
	for _, p := range procs {
		if t, err := p.Times(); err == nil {
			first[p.Pid] = t.Total()
		}
	}

	const sample = 500 * time.Millisecond
	time.Sleep(sample)

	recs := make([]ProcessInfo, 0, len(procs))
	for _, p := range procs {
		t, err := p.Times()
		if err != nil {
			continue
		}
		prev, ok := first[p.Pid]
		if !ok {
			prev = t.Total()
		}
		delta := t.Total() - prev
		if delta < 0 {
			delta = 0
		}
		// 占总 CPU 容量百分比：(delta秒 / 采样秒) / 核数 * 100
		cpuPct := (delta / sample.Seconds()) / float64(ncpu) * 100

		name, _ := p.Name()
		memPct, _ := p.MemoryPercent()
		var rss uint64
		if mi, err := p.MemoryInfo(); err == nil && mi != nil {
			rss = mi.RSS
		}
		user, _ := p.Username()
		cmd, _ := p.Cmdline()
		if cmd == "" {
			cmd = name
		}
		recs = append(recs, ProcessInfo{
			PID:        p.Pid,
			Name:       name,
			User:       user,
			CPUPercent: cpuPct,
			MemPercent: memPct,
			RSS:        rss,
			CPUTime:    t.Total(),
			Command:    cmd,
		})
	}

	sort.Slice(recs, func(i, j int) bool { return recs[i].CPUPercent > recs[j].CPUPercent })
	return recs
}

// readTemp 读取 CPU 温度，兼容各 Linux 发行版。
// 优先用 gopsutil host.SensorsTemperatures（读取 hwmon/thermal），失败时回退 /sys/class/thermal/thermal_zone0/temp。
func readTemp() float64 {
	if temps, err := host.SensorsTemperatures(); err == nil {
		// 优先匹配 CPU 相关传感器
		for _, t := range temps {
			if t.Temperature > 0 && isCPUSensor(t.SensorKey) {
				return t.Temperature
			}
		}
		// 否则取第一个有效温度
		for _, t := range temps {
			if t.Temperature > 0 {
				return t.Temperature
			}
		}
	}
	// 回退：/sys/class/thermal/thermal_zone0/temp（树莓派及多数嵌入式 Linux 可用）
	if data, err := os.ReadFile("/sys/class/thermal/thermal_zone0/temp"); err == nil {
		if v, err := strconv.ParseFloat(strings.TrimSpace(string(data)), 64); err == nil {
			return v / 1000.0
		}
	}
	return -1
}

// isCPUSensor 判断传感器名是否为 CPU 相关
func isCPUSensor(key string) bool {
	k := strings.ToLower(key)
	return strings.Contains(k, "cpu") || strings.Contains(k, "core") ||
		strings.Contains(k, "package") || strings.Contains(k, "soc") ||
		strings.Contains(k, "tdie") || strings.Contains(k, "tctl")
}

// hasFlag 检查 gopsutil 网卡 Flags（[]string）中是否包含指定标志
func hasFlag(flags []string, name string) bool {
	for _, f := range flags {
		if f == name {
			return true
		}
	}
	return false
}

// collectNet 采集网卡信息与流量速率
func collectNet() []NetIface {
	netMu.Lock()
	defer netMu.Unlock()

	interfaces, err := net.Interfaces()
	if err != nil {
		return nil
	}
	ioCounters, _ := net.IOCounters(true)

	now := time.Now()
	var dt float64
	if !prevTime.IsZero() {
		dt = now.Sub(prevTime).Seconds()
	}

	var result []NetIface
	for _, iface := range interfaces {
		// 跳过未启用与非物理接口细节，保留 loopback 标记
		ni := NetIface{
			Name:       iface.Name,
			MAC:        iface.HardwareAddr,
			IsUp:       hasFlag(iface.Flags, "up"),
			IsLoopback: hasFlag(iface.Flags, "loopback"),
		}
		for _, addr := range iface.Addrs {
			ipStr := addr.Addr
			if strings.Contains(ipStr, ":") {
				ni.IPv6 = append(ni.IPv6, strings.Split(ipStr, "/")[0])
			} else {
				ni.IPv4 = append(ni.IPv4, strings.Split(ipStr, "/")[0])
			}
		}
		// 累计流量与速率
		for _, io := range ioCounters {
			if io.Name == iface.Name {
				ni.BytesSent = io.BytesSent
				ni.BytesRecv = io.BytesRecv
				if dt > 0 && prevNet != nil {
					if prev, ok := prevNet[iface.Name]; ok {
						ni.SentRate = float64(io.BytesSent-prev.BytesSent) / dt
						ni.RecvRate = float64(io.BytesRecv-prev.BytesRecv) / dt
						if ni.SentRate < 0 {
							ni.SentRate = 0
						}
						if ni.RecvRate < 0 {
							ni.RecvRate = 0
						}
					}
				}
				break
			}
		}
		result = append(result, ni)
	}

	// 保存本次状态
	newPrev := make(map[string]net.IOCountersStat, len(ioCounters))
	for _, io := range ioCounters {
		newPrev[io.Name] = io
	}
	prevNet = newPrev
	prevTime = now

	return result
}

// GetPublicIP 获取公网 IPv4/IPv6，带缓存
func GetPublicIP(refresh bool) PublicIP {
	// 非刷新且已有缓存：仅短暂加锁读取后返回
	if !refresh {
		ipMu.Lock()
		cached := ipCache
		ipMu.Unlock()
		if cached.IPv4 != "" || cached.IPv6 != "" {
			return cached
		}
	}

	// 并发获取 IPv4/IPv6：原串行 5s+5s 最长 10s，且全程持锁——与后台定时刷新
	// 争用 ipMu 时，刷新请求可能等待 10s 锁 + 10s 抓取 ≈ 20s，超过 HTTP
	// WriteTimeout(15s) 导致前端拿到被截断的响应、res.json() 抛错被吞掉，
	// 表现为"点了刷新但前端不更新"。并发后约 5s，且不在抓取期间持锁。
	var ipv4, ipv6 string
	var wg sync.WaitGroup
	wg.Add(2)
	go func() { defer wg.Done(); ipv4 = fetchIP("https://api.ipify.org") }()
	go func() { defer wg.Done(); ipv6 = fetchIP("https://api64.ipify.org") }()
	wg.Wait()
	// 排除 IPv4 被填入 IPv6 通道的情况
	if ipv6 != "" && !strings.Contains(ipv6, ":") {
		if ipv4 == "" {
			ipv4 = ipv6
		}
		ipv6 = ""
	}

	result := PublicIP{
		IPv4:    ipv4,
		IPv6:    ipv6,
		Updated: time.Now().Unix(),
	}
	ipMu.Lock()
	ipCache = result
	ipMu.Unlock()
	return result
}

func fetchIP(url string) string {
	client := &http.Client{Timeout: 5 * time.Second}
	resp, err := client.Get(url)
	if err != nil {
		return ""
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return ""
	}
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(body))
}

// MarshalSnapshotJSON 辅助序列化（用于存储网络信息）
func MarshalNetInterfaces(ifaces []NetIface) string {
	b, _ := json.Marshal(ifaces)
	return string(b)
}
