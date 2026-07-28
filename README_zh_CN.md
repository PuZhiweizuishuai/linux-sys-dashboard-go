# Linux 系统状态监控面板

## [English](./README.md)

一款使用 GO 开发的 Linux 系统状态监控面板

## 功能

- 监控 CPU、内存、磁盘、网络等系统状态
- 监控系统进程状态
- 可视化展示系统状态，历史状态
- 支持主题切换（暗黑/亮）
- 支持多语言（English, 中文, 韩文, 日文）其它语言你可以使用 AI 翻译增加
- 支持配置账号密码验证
- 支持系统异常监控记录

## 截图

### 亮色主题

![亮色主题](./img/home-light.png)


### 暗黑主题

![暗黑主题](./img/home-dark.png)


## 快速运行

配置 GO 环境

配置 config.json 配置文件

```
go mod tidy

go build -o rpi-monitor main.go
```





