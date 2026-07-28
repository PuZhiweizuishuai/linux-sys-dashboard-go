package config

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sync"
)

// Config 应用配置，保存在运行目录下的 config.json
type Config struct {
	Port             int         `json:"port"`
	Auth             Auth        `json:"auth"`
	DBPath           string      `json:"db_path"`
	CollectInterval  int         `json:"collect_interval_seconds"`
	RetentionDays    int         `json:"retention_days"`
	PublicIPInterval int         `json:"public_ip_check_interval_seconds"`
	ProcessListLimit int         `json:"process_list_limit"` // 进程列表最大显示条数，0=不限
	Alert            AlertConfig `json:"alert"`
}

// Auth 鉴权配置
type Auth struct {
	Enabled  bool   `json:"enabled"`
	Username string `json:"username"`
	Password string `json:"password"`
}

// AlertConfig CPU 告警配置：CPU 占用持续超过阈值指定时长时记录进程快照
type AlertConfig struct {
	Enabled         bool    `json:"enabled"`
	CPUThreshold    float64 `json:"cpu_threshold"`     // CPU 占用百分比阈值，默认 80
	DurationSeconds int     `json:"duration_seconds"`   // 持续时长（秒），默认 60
	CooldownSeconds int     `json:"cooldown_seconds"`   // 记录后冷却时长（秒），避免频繁记录，默认 300
}

var (
	mu       sync.Mutex
	current  *Config
	filePath string
)

// Default 返回默认配置
func Default() *Config {
	return &Config{
		Port:             8080,
		Auth:             Auth{Enabled: false, Username: "admin", Password: "admin"},
		DBPath:           "data/rpi-status.db",
		CollectInterval:  60,
		RetentionDays:    7,
		PublicIPInterval: 300,
		ProcessListLimit: 100,
		Alert: AlertConfig{
			Enabled:         true,
			CPUThreshold:    80,
			DurationSeconds: 60,
			CooldownSeconds: 300,
		},
	}
}

// Load 从运行目录加载配置，不存在则生成默认配置文件
func Load() (*Config, error) {
	mu.Lock()
	defer mu.Unlock()

	exe, err := os.Executable()
	if err != nil {
		exe, _ = os.Getwd()
	}
	dir := filepath.Dir(exe)
	filePath = filepath.Join(dir, "config.json")

	data, err := os.ReadFile(filePath)
	if err != nil {
		if os.IsNotExist(err) {
			cfg := Default()
			if werr := write(cfg); werr != nil {
				return nil, werr
			}
			current = cfg
			return cfg, nil
		}
		return nil, err
	}

	cfg := Default()
	if err := json.Unmarshal(data, cfg); err != nil {
		return nil, err
	}
	if cfg.Port == 0 {
		cfg.Port = 8080
	}
	if cfg.CollectInterval <= 0 {
		cfg.CollectInterval = 60
	}
	if cfg.RetentionDays <= 0 {
		cfg.RetentionDays = 7
	}
	if cfg.PublicIPInterval <= 0 {
		cfg.PublicIPInterval = 300
	}
	if cfg.ProcessListLimit < 0 {
		cfg.ProcessListLimit = 100
	}
	if cfg.Alert.CPUThreshold <= 0 {
		cfg.Alert.CPUThreshold = 80
	}
	if cfg.Alert.DurationSeconds <= 0 {
		cfg.Alert.DurationSeconds = 60
	}
	if cfg.Alert.CooldownSeconds <= 0 {
		cfg.Alert.CooldownSeconds = 300
	}
	current = cfg
	return cfg, nil
}

// Save 保存配置到文件
func Save(cfg *Config) error {
	mu.Lock()
	defer mu.Unlock()
	current = cfg
	return write(cfg)
}

// Path 返回配置文件路径
func Path() string {
	mu.Lock()
	defer mu.Unlock()
	return filePath
}

func write(cfg *Config) error {
	data, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(filePath, data, 0644)
}
