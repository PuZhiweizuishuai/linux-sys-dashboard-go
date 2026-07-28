# Linux System Status Monitor Dashboard

## [中文](./README_zh_CN.md)

A lightweight Linux system monitoring dashboard built with Go.

## Features

- Monitor real-time system status including CPU, memory, disk, and network usage
- Monitor system process usage
- Visualize current and historical system metrics
- Toggle between light and dark themes
- Support for multiple languages (English, Chinese, Korean, Japanese) or more
- Built-in username and password authentication
- System anomaly tracking and logging

## Screenshots

### Light Theme

![亮色主题](./img/home-light-en.png)


### Dark Theme

![暗黑主题](./img/home-dark-en.png)


## Quick Start

Configure the GO environment

Configure the config.json configuration file    

```
go mod tidy

go build -o rpi-monitor main.go
```





