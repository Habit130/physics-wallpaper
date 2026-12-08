# physics-wallpaper

## 项目方向

基于开源 WebGL Fluid Simulation 开发实时 GPU 物理仿真网页壁纸，供 WallpaperMachine 加载，并长期维护和扩展仿真算法、可视化效果及性能配置。

- 仿真起点是 PavelDoGreat/WebGL-Fluid-Simulation（MIT）；优先复用成熟开源仿真算法，不重复开发壁纸引擎。
- WallpaperMachine 官方发行版已安装，仅作外部壁纸宿主（GPL-3.0），本项目不修改或维护其源码。
- 集成接口是标准网页壁纸格式（Wallpaper Engine web 项目：project.json 中 type 为 web，入口 index.html）；据 WallpaperMachine 文档，它在 WKWebView 中以 file:// 加载页面，两个项目保持解耦。
- 目标设备为 MacBook Air M5（24GB），兼顾视觉效果、实时计算与长期运行能效。

## 当前事实

- 项目类型:tool
- 计划的 GitHub 仓库(是否已连接以 `git remote -v` 为准):https://github.com/habit130/physics-wallpaper
