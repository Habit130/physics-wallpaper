# physics-wallpaper

基于开源 WebGL Fluid Simulation 开发实时 GPU 物理仿真网页壁纸，供 WallpaperMachine 加载，并长期维护和扩展仿真算法、可视化效果及性能配置。

## 壁纸包

仓库下 `wallpapers/` 中每个目录均为完全自包含、离线可运行的 Wallpaper Engine `web` 格式壁纸包：

- `wallpapers/aurelia`（**Aurelia**）：深海里的水母一收一放，触须随水流飘动。鼠标划过，浮游生物泛起微光。轻点暗处，水母由近及远依次亮起，光从伞顶漫过伞缘，沿触须流下。
- `wallpapers/clearwater`（**Clearwater**）：阳光下的一池清水，水波把光折射聚焦成游动的光网，落在瓷砖、细沙或卵石上；可调水深与雨势，移动鼠标划水，点击溅起涟漪。
- `wallpapers/morphogen`（**Morphogen**）：反应扩散长出的斑点、迷宫与珊瑚纹样，像青花、赤陶浮雕瓷片，缓慢变化不停；移动鼠标抹开纹样，它会自己长回来，拖动种下新的生长点。
- `wallpapers/murmuration`（**Murmuration**）：黄昏里成千上万只椋鸟在湖面、远山或芦苇荡上空聚散翻卷，偶尔有猎鹰闯入；鼠标经过惊散鸟群，随后自己合拢。
- `wallpapers/separatrix`（**Separatrix**）：托卡马克边界湍流。解析 Grad–Shafranov 平衡给出带 X 点的磁场位形，GPU 实时求解漂移约化方程，等离子体丝沿磁力线缠绕并落向偏滤器；可从真空室内或极向剖面观看，在 L 模湍动与 H 模爆发间切换，点击射出一团等离子体。
- `wallpapers/thunderhead`（**Thunderhead**）：海上雷暴，光线步进的真实体积云。云塔生长、展开云砧、降雨、消散，闪电从云内部照亮云体；天色跟随本地时钟，夜间为真实月相，点击可召来闪电。
- `wallpapers/event-horizon`（**Event Horizon**）：史瓦西黑洞与吸积盘，光线按测地线弯曲；可调视角、大小与摆放位置，点击可投入一团气体。
- `wallpapers/fluid-flow`（**Fluid Flow**）：平静阻尼态开放耗散染料（Silk Dye），支持正交的注入源与 5 类解析流场轮换。
- `wallpapers/fluid-storm`（**Fluid Storm**）：强迫耗散湍流态开放耗散染料（Silk Dye），支持滴墨与分支闪电事件注入及独立自动闪电频率控制，闪电会照亮周围染料。
- `wallpapers/fluid-drift`（**Fluid Drift**）：守恒双色相分离颜料（Marbling），双色不混灰、不衰减，支持 4 类循环流场与材质参数调节。
- `wallpapers/fluid-vorticity`（**Fluid Vorticity**）：无染料二维周期受迫湍流谱求解器，直接显示带标定色标与等值线的涡量、速率或拟能密度场。
- `wallpapers/fluid-baseline`（**Fluid Baseline**）：冻结的 Stage 1 上游基线包。

## 文档

- 分类基准：[docs/taxonomy.md](docs/taxonomy.md)（后续新增壁纸、注入方式、扰动方式与配置项需遵循该规范，设置面板的分组与用词见第 5 节）
- 构建与验证：[docs/build.md](docs/build.md)
- GitHub 仓库：https://github.com/Habit130/physics-wallpaper
