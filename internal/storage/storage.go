package storage

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"time"

	_ "modernc.org/sqlite"
	"rpi-status/internal/collector"
)

// Store SQLite 存储层
type Store struct {
	db *sql.DB
}

// HistoryPoint 历史曲线点
type HistoryPoint struct {
	Timestamp int64   `json:"timestamp"`
	CPU       float64 `json:"cpu"`
	Mem       float64 `json:"mem"`
	Temp      float64 `json:"temp"`
}

// ProcessSnapshotSummary 进程快照摘要
type ProcessSnapshotSummary struct {
	ID           int64   `json:"id"`
	Timestamp    int64   `json:"timestamp"`
	CPUOverall   float64 `json:"cpu_overall"`
	MemPercent   float64 `json:"mem_percent"`
	Reason       string  `json:"reason"`
	ProcessCount int     `json:"process_count"`
	Source       string  `json:"source"` // alert=告警自动抓取, manual=手动采集
}

// ProcessSnapshotDetail 进程快照详情
type ProcessSnapshotDetail struct {
	ProcessSnapshotSummary
	Processes []collector.ProcessInfo `json:"processes"`
}

// Open 打开/创建数据库
func Open(path string) (*Store, error) {
	if dir := filepath.Dir(path); dir != "" {
		if err := os.MkdirAll(dir, 0755); err != nil {
			return nil, err
		}
	}
	db, err := sql.Open("sqlite", path+"?_pragma=journal_mode(WAL)&_pragma=busy_timeout(5000)")
	if err != nil {
		return nil, err
	}
	if err := db.Ping(); err != nil {
		return nil, err
	}
	s := &Store{db: db}
	if err := s.init(); err != nil {
		return nil, err
	}
	return s, nil
}

func (s *Store) init() error {
	schema := `
	CREATE TABLE IF NOT EXISTS metrics (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		timestamp INTEGER NOT NULL,
		cpu_overall REAL,
		cpu_cores TEXT,
		mem_percent REAL,
		mem_used INTEGER,
		mem_total INTEGER,
		disk_percent REAL,
		disk_used INTEGER,
		disk_total INTEGER,
		temp REAL,
		net_io TEXT
	);
	CREATE INDEX IF NOT EXISTS idx_metrics_ts ON metrics(timestamp);

	CREATE TABLE IF NOT EXISTS process_snapshots (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		timestamp INTEGER NOT NULL,
		cpu_overall REAL,
		mem_percent REAL,
		reason TEXT,
		source TEXT
	);
	CREATE INDEX IF NOT EXISTS idx_ps_ts ON process_snapshots(timestamp);

	CREATE TABLE IF NOT EXISTS process_records (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		snapshot_id INTEGER NOT NULL,
		pid INTEGER,
		name TEXT,
		user_name TEXT,
		cpu_percent REAL,
		mem_percent REAL,
		rss INTEGER,
		cpu_time REAL,
		command TEXT
	);
	CREATE INDEX IF NOT EXISTS idx_pr_sid ON process_records(snapshot_id);`
	_, err := s.db.Exec(schema)
	if err != nil {
		return err
	}
	// 迁移：旧库 process_snapshots 无 source 列，补充以区分告警/手动快照
	if err := s.addColumnIfMissing("process_snapshots", "source", "TEXT"); err != nil {
		return err
	}
	// 迁移：旧库 process_records 无 user_name / cpu_time 列，补充以支持新增展示字段
	if err := s.addColumnIfMissing("process_records", "user_name", "TEXT"); err != nil {
		return err
	}
	return s.addColumnIfMissing("process_records", "cpu_time", "REAL")
}

// addColumnIfMissing 为已存在的表补充列（SQLite 不支持 ADD COLUMN IF NOT EXISTS，故先查 PRAGMA）
func (s *Store) addColumnIfMissing(table, column, colType string) error {
	rows, err := s.db.Query(fmt.Sprintf("PRAGMA table_info(%s)", table))
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var cid, notNull, pk int
		var name, typ string
		var dflt sql.NullString
		if err := rows.Scan(&cid, &name, &typ, &notNull, &dflt, &pk); err != nil {
			return err
		}
		if name == column {
			return nil // 列已存在
		}
	}
	_, err = s.db.Exec(fmt.Sprintf("ALTER TABLE %s ADD COLUMN %s %s", table, column, colType))
	return err
}

// Save 保存一次快照
func (s *Store) Save(snap *collector.Snapshot) error {
	coresJSON, _ := json.Marshal(snap.CPUCores)
	netJSON := collector.MarshalNetInterfaces(snap.NetInterfaces)
	_, err := s.db.Exec(
		`INSERT INTO metrics (timestamp, cpu_overall, cpu_cores, mem_percent, mem_used, mem_total,
			disk_percent, disk_used, disk_total, temp, net_io)
		 VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
		snap.Timestamp, snap.CPUOverall, string(coresJSON),
		snap.MemPercent, snap.MemUsed, snap.MemTotal,
		snap.DiskPercent, snap.DiskUsed, snap.DiskTotal,
		snap.Temp, netJSON,
	)
	return err
}

// Cleanup 删除超过 retentionDays 的数据（含 metrics 与进程快照）
func (s *Store) Cleanup(retentionDays int) (int64, error) {
	cutoff := time.Now().Add(-time.Duration(retentionDays) * 24 * time.Hour).Unix()
	// 先删除进程明细，再删除快照（外键引用）
	_, _ = s.db.Exec(`DELETE FROM process_records WHERE snapshot_id IN
		(SELECT id FROM process_snapshots WHERE timestamp < ?)`, cutoff)
	res, err := s.db.Exec("DELETE FROM process_snapshots WHERE timestamp < ?", cutoff)
	if err != nil {
		return 0, err
	}
	n, _ := res.RowsAffected()
	res2, err := s.db.Exec("DELETE FROM metrics WHERE timestamp < ?", cutoff)
	if err != nil {
		return n, err
	}
	m, _ := res2.RowsAffected()
	return n + m, nil
}

// SaveProcessSnapshot 保存一次 CPU 告警进程快照，返回快照 id
func (s *Store) SaveProcessSnapshot(ts int64, cpuOverall, memPercent float64, reason, source string, procs []collector.ProcessInfo) (int64, error) {
	tx, err := s.db.Begin()
	if err != nil {
		return 0, err
	}
	res, err := tx.Exec(
		`INSERT INTO process_snapshots (timestamp, cpu_overall, mem_percent, reason, source) VALUES (?,?,?,?,?)`,
		ts, cpuOverall, memPercent, reason, source)
	if err != nil {
		_ = tx.Rollback()
		return 0, err
	}
	id, _ := res.LastInsertId()
	stmt, err := tx.Prepare(
		`INSERT INTO process_records (snapshot_id, pid, name, user_name, cpu_percent, mem_percent, rss, cpu_time, command)
		 VALUES (?,?,?,?,?,?,?,?,?)`)
	if err != nil {
		_ = tx.Rollback()
		return 0, err
	}
	defer stmt.Close()
	for _, p := range procs {
		if _, err := stmt.Exec(id, p.PID, p.Name, p.User, p.CPUPercent, p.MemPercent, p.RSS, p.CPUTime, p.Command); err != nil {
			_ = tx.Rollback()
			return 0, err
		}
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return id, nil
}

// DeleteProcessSnapshot 删除指定进程快照及其关联的进程明细记录
func (s *Store) DeleteProcessSnapshot(id int64) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	// 先删子表（进程明细），再删主表（快照摘要），避免外键引用残留
	if _, err := tx.Exec(`DELETE FROM process_records WHERE snapshot_id = ?`, id); err != nil {
		_ = tx.Rollback()
		return err
	}
	if _, err := tx.Exec(`DELETE FROM process_snapshots WHERE id = ?`, id); err != nil {
		_ = tx.Rollback()
		return err
	}
	return tx.Commit()
}

// ListProcessSnapshots 查询最近的进程快照摘要列表（按时间倒序）
func (s *Store) ListProcessSnapshots(limit int) ([]ProcessSnapshotSummary, error) {
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	rows, err := s.db.Query(
		`SELECT ps.id, ps.timestamp, ps.cpu_overall, ps.mem_percent, ps.reason, COALESCE(ps.source,'alert'),
		        (SELECT COUNT(*) FROM process_records pr WHERE pr.snapshot_id = ps.id) AS cnt
		 FROM process_snapshots ps ORDER BY ps.timestamp DESC LIMIT ?`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var list []ProcessSnapshotSummary
	for rows.Next() {
		var p ProcessSnapshotSummary
		if err := rows.Scan(&p.ID, &p.Timestamp, &p.CPUOverall, &p.MemPercent, &p.Reason, &p.Source, &p.ProcessCount); err != nil {
			return nil, err
		}
		list = append(list, p)
	}
	return list, nil
}

// GetProcessSnapshot 查询单个进程快照详情（含进程列表）
func (s *Store) GetProcessSnapshot(id int64) (*ProcessSnapshotDetail, error) {
	var d ProcessSnapshotDetail
	err := s.db.QueryRow(
		`SELECT id, timestamp, cpu_overall, mem_percent, reason, COALESCE(source,'alert'),
		        (SELECT COUNT(*) FROM process_records pr WHERE pr.snapshot_id = ps.id)
		 FROM process_snapshots ps WHERE id = ?`, id).
		Scan(&d.ID, &d.Timestamp, &d.CPUOverall, &d.MemPercent, &d.Reason, &d.Source, &d.ProcessCount)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	rows, err := s.db.Query(
		`SELECT pid, name, user_name, cpu_percent, mem_percent, rss, cpu_time, command
		 FROM process_records WHERE snapshot_id = ? ORDER BY cpu_percent DESC`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var p collector.ProcessInfo
		if err := rows.Scan(&p.PID, &p.Name, &p.User, &p.CPUPercent, &p.MemPercent, &p.RSS, &p.CPUTime, &p.Command); err != nil {
			return nil, err
		}
		d.Processes = append(d.Processes, p)
	}
	return &d, nil
}

// History 查询最近 hours 小时的历史数据，超过 maxPoints 时进行降采样
func (s *Store) History(hours int) ([]HistoryPoint, error) {
	from := time.Now().Add(-time.Duration(hours) * time.Hour).Unix()
	rows, err := s.db.Query(
		`SELECT timestamp, cpu_overall, mem_percent, temp FROM metrics
		 WHERE timestamp >= ? ORDER BY timestamp ASC`, from)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var all []HistoryPoint
	for rows.Next() {
		var p HistoryPoint
		if err := rows.Scan(&p.Timestamp, &p.CPU, &p.Mem, &p.Temp); err != nil {
			return nil, err
		}
		all = append(all, p)
	}

	const maxPoints = 800
	if len(all) <= maxPoints {
		return all, nil
	}
	return downsample(all, maxPoints), nil
}

// downsample 通过分桶平均降采样
func downsample(points []HistoryPoint, maxPoints int) []HistoryPoint {
	if len(points) == 0 {
		return points
	}
	bucket := len(points) / maxPoints
	if bucket < 1 {
		bucket = 1
	}
	result := make([]HistoryPoint, 0, maxPoints+1)
	for i := 0; i < len(points); i += bucket {
		end := i + bucket
		if end > len(points) {
			end = len(points)
		}
		var cpu, mem, temp float64
		var ts int64
		n := float64(end - i)
		for j := i; j < end; j++ {
			cpu += points[j].CPU
			mem += points[j].Mem
			temp += points[j].Temp
		}
		ts = points[i].Timestamp
		result = append(result, HistoryPoint{
			Timestamp: ts,
			CPU:       cpu / n,
			Mem:       mem / n,
			Temp:      temp / n,
		})
	}
	return result
}

// Latest 获取最近一条记录（用于启动时初始化速率基线）
func (s *Store) Latest() (*collector.Snapshot, error) {
	row := s.db.QueryRow(
		`SELECT timestamp, cpu_overall, cpu_cores, mem_percent, mem_used, mem_total,
		        disk_percent, disk_used, disk_total, temp, net_io
		 FROM metrics ORDER BY timestamp DESC LIMIT 1`)

	var snap collector.Snapshot
	var coresJSON, netJSON string
	err := row.Scan(&snap.Timestamp, &snap.CPUOverall, &coresJSON,
		&snap.MemPercent, &snap.MemUsed, &snap.MemTotal,
		&snap.DiskPercent, &snap.DiskUsed, &snap.DiskTotal,
		&snap.Temp, &netJSON)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("scan latest: %w", err)
	}
	_ = json.Unmarshal([]byte(coresJSON), &snap.CPUCores)
	_ = json.Unmarshal([]byte(netJSON), &snap.NetInterfaces)
	return &snap, nil
}

// Close 关闭数据库
func (s *Store) Close() error {
	return s.db.Close()
}
