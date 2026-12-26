# 壁纸分类基准（Wallpaper Taxonomy）

本文档定义 `physics-wallpaper` 仓库中所有壁纸、物理模式与面板配置的长期分类基准。后续新增壁纸、注入方式、扰动方式或配置项时，均应遵循本规范。

## 1. 基本特性模型（4 + 1）

每款实时 GPU 流体壁纸均由 4 个正交的底层物理维度与 1 个横向表现/运行层构成：

| 层级 | 回答的问题 | 现有实现 | 常见扩展方向 |
| --- | --- | --- | --- |
| **1. 介质（Medium）** | 画面中的“物质”是什么、是否守恒？ | • **开放耗散染料**：连续单渐变（density + hue），自然衰减（`DENSITY_DISSIPATION: 0.12`，半衰期约 5.8 s），需持续注入<br>• **无染料速度场**：直接显示求解后的物理量，无颜料输运<br>• **守恒相分离颜料**：双色不混溶、不衰减、不混灰，靠质量反馈调节总量，无需常规注入<br>• **边界等离子体**：密度与涡量沿磁力线展开成三维发光丝状体 | 粒子/尘埃、烟雾/温度浮力场、反应扩散纹样 |
| **2. 染料注入（Dye Source）**<br>原生动力 A | 物质以何种节奏与形状进入？ | • **柔和随机滴墨**（`soft-drops`）：稀疏、宽而柔、渐入，**不带动量**<br>• **闪电事件注入**（`lightning`）：间歇/点击触发，沿分支路径**耦合染料、动量冲击与瞬时闪光**；自动触发频率由 `lightning_frequency` 独立控制，不随 `flow_vitality` 变化<br>• **仅鼠标注入**（`pointer-only`）：无自动注入，仅响应指针<br>• **无常规注入**：守恒介质（如 `Fluid Drift`） | 边缘渗入、雨滴涟漪、周期性圆环、中心涌泉 |
| **3. 速度扰动（Forcing）**<br>原生动力 B | 流体整体如何被推动？ | • **结构化解析流场**：涡旋、剪切、环流、双环流、多节点模态等，宏观结构清晰，支持定时轮换与交叉淡入<br>• **随机傅里叶强迫**：多模态 + OU 随机过程，无固定宏观图案，各向同性撕扯<br>• **事件脉冲扰动**：由闪电等瞬间事件带入的局部速度冲击 | 慢速随机漫游、热对流浮力、阵风/潮汐脉冲、无背景扰动 |
| **4. 动力学体制（Regime）** | 流体本身有多“稠”、多“急”？ | • **平静阻尼态**：强线性阻尼（`VELOCITY_DISSIPATION: 0.5`）、强迫 `30`、`CURL: 8`<br>• **周期受迫湍流**：频域投影、黏性扩散与线性阻尼，直接显示场量<br>• **强迫耗散湍流态**：低线性阻尼（`0.12`）、强迫 `900`、显式粘性 `1.5`、MacCormack 平流、1.5× 压力迭代 | 粘稠油墨态、超低阻尼惯性态 |
| **5. 表现与运行（横切层）** | 如何着色、交互与控制能效？ | `color_palette`、渲染器（`Silk Dye` / `Marbling Display`）、`initial_seed`、`flow_vitality`、`mouse_mode`、`power_mode` | 新着色器、新调色板（不作为分类依据） |

> **关键区分**：扰动“形状”是否随机（第 3 层）与流体是否高速强撕扯（第 4 层）是两个独立维度；闪电（第 2 层 + 第 3 层局部脉冲）本质上是事件型注入源，而非流场预设。

`Separatrix` 求解等离子体的漂移约化流体方程，介质与体制均独立成包：密度由芯部补给、沿开放磁力线流失，曲率驱动交换湍流，因此不设 `dye_source` 与 `flow_pattern`；`viewpoint`、`confinement`、`heating` 为其专属参数。

**非流体壁纸**（目前为 `Aurelia`、`Clearwater`、`Morphogen`、`Murmuration`、`Thunderhead` 与 `Event Horizon`）不求解流体方程，第 2–4 层不适用，只按第 1 层“介质”（水母群、水面波与折射光、反应扩散、鸟群、体积云、弯曲时空中的光）与第 5 层归类，每种介质各自成包。它们沿用全部横切控件的键名与语义，其中 `flow_vitality` 控制场景自身的时间流速（0 为静止）。`sunbeams`、`jelly_count`、`pulse_frequency`、`time_of_day`、`lightning_frequency`、`view_tilt`、`size`、`placement`、`pool_floor`、`water_depth`、`rainfall`、`pattern_size`、`relief`、`growth_pattern`、`landscape`、`flock_size`、`cohesion` 属于专属参数，按第 5 节归入所属分组。

## 2. 三条分类规则

由于 WallpaperMachine 的 `project.json` 面板为平铺控件，且按独立壁纸包保存预览图、配色与功耗设置（`wallpapers/*/` 中每个目录必须完全自包含并逐个导入），仓库采用以下 3 条规则划分边界：

1. **第一刀：何时拆成独立壁纸**
   - **介质不同（第 1 层不同）**：必须拆为独立壁纸（如开放耗散染料 vs 守恒双色相分离）。
   - **动力学体制不同（第 4 层不同）**：优先拆为独立壁纸（如平静阻尼态 vs 强迫耗散湍流态），因为时间尺度、阻尼、能效特征与桌面氛围截然不同，应各自拥有独立预览图、配色与功耗档位。
   - **专属参数或交互显著改变**：当某个新注入或新扰动需要一组独立滑块/开关、且在其他模式下无效时，拆为独立壁纸，而非塞入旧壁纸的下拉框。

2. **第二刀：壁纸内部如何划分控件**
   - **一控件一维度**：禁止把启动方式、轮换策略、流场预设与物理模式混进同一个下拉框。
   - **开放介质壁纸**：内部拆清 **染料注入（`dye_source`）** 与 **速度扰动（`flow_pattern`）**；若当前壁纸仅有一种扰动方式，不添加冗余的单选项下拉框。
   - **守恒介质壁纸**：不设注入控件，仅保留 **速度扰动（`flow_pattern`）** 与专属材质参数。

3. **第三刀：准入与横切一致性**
   - 任何新注入或新扰动加入既有壁纸前，必须在该壁纸的**同一动力学体制**下完成亮度与速度调平，避免切换后出现速度突变或静默无效项。
   - 横切底座（`color_palette`、`initial_seed`、`flow_vitality`、`mouse_mode`、`power_mode`）保持统一键名与语义。
   - 控件的分组、顺序与文案统一遵循第 5 节，由 `tools/verify_package.py` 强制校验。

## 3. 当前壁纸矩阵

| 目录 | 标题 | 介质 | 动力学体制 | 染料注入（`dye_source`） | 速度扰动（`flow_pattern`） | 控件数 |
| --- | --- | --- | --- | --- | --- | --- |
| `wallpapers/fluid-flow` | Fluid Flow | 开放耗散染料（Silk Dye） | 平静阻尼态 | `soft-drops`（默认）/ `pointer-only` | `random-cycle`（默认）+ 5 个平静解析流场 | 8 |
| `wallpapers/fluid-storm` | Fluid Storm | 开放耗散染料（Silk Dye） | 强迫耗散湍流态 | `soft-drops` / `drops-lightning`（默认）/ `lightning-only`，另设 `lightning_frequency` 独立调节自动闪电频率 | 固定为高速随机湍流（暂不设单选项控件） | 7 |
| `wallpapers/fluid-drift` | Fluid Drift | 守恒双色相分离（Marbling） | 平静阻尼态 | 无（守恒介质） | `random-cycle`（默认）+ 4 个平静解析流场 | 10 |
| `wallpapers/fluid-vorticity` | Fluid Vorticity | 无染料，显示涡量、速率或局部涡量平方的一半 | 周期受迫湍流 | 无 | 固定为频带随机外力，可调尺度与强度 | 12 |
| `wallpapers/aurelia` | Aurelia | 水母群（伞体收缩与触须摆动） | 不适用 | 无（`pulse_frequency` 调节自动发光频率） | 无，水母随伞体收缩游动，触须随水流摆动 | 8 |
| `wallpapers/clearwater` | Clearwater | 水面波与折射光（波动方程高度场） | 不适用 | 无（`rainfall` 调节雨滴频率） | 无，固定涌浪叠加雨滴与鼠标涟漪 | 8 |
| `wallpapers/morphogen` | Morphogen | 反应扩散（Gray–Scott 双组分） | 不适用 | 无，自动萌发新的生长点 | 无（`growth_pattern` 选择纹样类型） | 8 |
| `wallpapers/murmuration` | Murmuration | 鸟群（七邻居集群模型） | 不适用 | 无，猎鹰定时闯入 | 无（`cohesion` 控制聚散） | 8 |
| `wallpapers/separatrix` | Separatrix | 边界等离子体（漂移约化双场模型） | 曲率驱动的交换湍流，可切换 L 模与 H 模 | 无（`heating` 调节芯部补给） | 无，曲率驱动加剪切流 | 8 |
| `wallpapers/thunderhead` | Thunderhead | 体积云（非流体，光线步进） | 不适用 | 无（`lightning_frequency` 独立调节自动闪电频率） | 无，由种子决定云胞生命周期 | 7 |
| `wallpapers/event-horizon` | Event Horizon | 弯曲时空中的光（非流体，测地线查表） | 不适用 | 无 | 无，盘面按轨道速度剪切 | 8 |
| `wallpapers/fluid-baseline` | Fluid Baseline | 冻结的 Stage 1 上游基线 | 上游默认 | 不参与分类扩展 | 不参与分类扩展 | 0 |

## 4. 后续演进参考

- **慢速随机漫游**：将“随机傅里叶强迫”从“高速湍流体制”解耦并在平静阻尼态下调平后，可作为新扰动选项加入 `Fluid Flow`。
- **闪电与扰动进一步解耦**：后续可在单独任务中评估将闪电（及“是否附带动量推力”开关）解耦至平静流场或无背景扰动。
- **共享源码与零打包同步校验（已落地）**：仓库保持零外部构建器/零 npm 依赖及单包静态自包含特性；跨壁纸共享底座收拢于 `shared/`（`host-bridge.js`、`controller-core.js`、`page-shell.js`、`gl.js`、WebGL 2 的 `gl2.js`、Silk 渲染层与按需插拔的 `lightning.js`），通过 `python3 tools/sync_shared.py` 分发至各包，并由 `tools/verify_package.py` 与 `tools/tests/wallpaper-contract.test.js` 自动强制校验字节同步与面板分类契约。

## 5. 设置面板规范

面板给看壁纸的人用，不给写代码的人用。每个设置只回答一个问题：**调它，画面会怎么变？** 说不清就不要加。

### 5.1 固定三段

每款壁纸都按同样的三段排列，段标题在 WallpaperMachine 中可折叠。不适用的控件直接省略，三个段标题都保留。

| 分组（`type: group`） | 放什么 | 固定位置 |
| --- | --- | --- |
| `section_look` 画面 | 不改变运动、只改变样子的设置：配色、时段、水底、水深、视角、大小、位置、覆盖、显示内容 | `color_palette` 固定第一 |
| `section_motion` 动态 | 决定怎么动的设置：速度、雨势、来源、频率、流动方式、物理参数 | `flow_vitality` 固定第一，其后依次为 `dye_source`、`flow_pattern`、`auto_rotate` |
| `section_general` 互动与性能 | 所有壁纸完全相同 | 固定为 `mouse_mode`、`power_mode`、`initial_seed` |

依附于另一设置的控件紧跟其后（如 `lightning_frequency` 跟在 `dye_source` 后），不起作用时用 `condition` 隐藏，不留调了没反应的控件。

### 5.2 文案只有一份

- 全部文案在 `shared/settings-text.json`，中文（`zh-chs`）与英文（`en-us`）各一份，WallpaperMachine 按应用语言选用，其他语言显示英文。
- 文案由键名和选项值唯一决定：`power_mode` 的 `eco` 选项永远是 `ui_pw_power_mode_eco`。同一个键在任何壁纸里都是同一个词，不能单独改写。含义不同就换一个键。
- `project.json` 只写键、类型、取值和条件。运行 `python3 tools/sync_shared.py`，自动填入 `order`、`text`、`label` 与 `general.localization`。
- 键名与选项值是已保存设置的标识，发布后不改名。改说法只改文案表。

### 5.3 用词

- **说效果，不说原理**：写“轮换间隔”，不写 Auto-Rotate Interval；写“旋转强度”，不写拟能密度。公式、单位与物理含义写在各包的 `UPSTREAM.md`。
- **短**：中文名称和选项不超过 8 个字，英文不超过 20 个字符。不带括号、单位和标点。
- **选项之间要能区分**：同一下拉框内不能出现同名选项。
- **说明只在必要时加**：仅滑块和文本框可带一行说明，写作 `名称<br><small>说明</small>`，用来交代端点或方向（“0 为静止”“越小颜色越浓”）。中文不超过 24 个字，不加句号。下拉框和开关靠名称与选项自己说明白。
- `title` 用英文产品名。`description` 用中文，两三句话说清看到什么、点击会怎样。宿主不翻译这两项。

### 5.4 新增设置的步骤

1. 在 `project.json` 对应分组内加入键、类型、默认值与选项值，在 `controller.js` 声明同样的默认值与范围。
2. 在 `shared/settings-text.json` 补齐中英文文案，已有的词直接复用。
3. 在 `tools/verify_package.py` 的 `TAXONOMY_SEQUENCE` 中为新键排定位置，它同时决定所属分组和在所有壁纸中的顺序。
4. 运行 `python3 tools/sync_shared.py`，再运行 `sh scripts/smoke.sh`。缺少翻译、超长、未使用、手工改动、未排位的键或顺序不符都会报错。
