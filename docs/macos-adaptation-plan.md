# bShot macOS 适配分析与实施计划

分析日期：2026-12-04。基线：`main` 的 `76ea7d6`（设置备份恢复与失败回滚）。适配分支：`feature/macos`。

本分支已开始实现，当前提供 macOS 本地测试程序。下面新增的“实施进度”记录当前状态；原始分析与阶段表保留作为验收清单，不能把计划目标当作已验证能力。

## 实施进度（2026-12-04）

- 构建：已分离前端与原生资源准备，生成固定路径 `debug-review/debug-test.app`；Rust/C++/Objective-C 完整链接已在 Intel 构建通过，Apple Silicon 交叉编译也已产生 Mach-O arm64 程序。最低部署版本设置为 14.0，尚未在 macOS 14 真机或 Apple Silicon 真机运行。
- 依赖：`vendor/ocr-rs` 保留原锁定提交的 26 个构建源码文件，逐一校验 Git blob 和 SHA-256，未复制其约 200 MB 模型数据。MNN Universal 与两种架构 FFmpeg 制品均使用固定摘要，缓存位于 `artifacts/macos-tools/`。
- 截图：接入 ScreenCaptureKit、屏幕权限、统一桌面坐标、窗口边界检测、刷新、取色和二进制像素传输；透明遮罩、贴图和录屏控件可进入全屏空间。当前按主屏缩放比例统一采样，保留既有像素上限；混合缩放多屏尚需真机验收。
- 编辑与系统集成：适配 Safari 构建目标、Cmd 默认按键、系统字体、Dock 重开、Keychain 凭据与事务清理、SMAppService 登录项；需用户批准的登录项状态会在设置页提示。隔离测试不会修改真实登录项。
- 长截图：接入鼠标穿透区域与自动滚动目标校验；控件检测使用 Accessibility，未授权时退回窗口边界。自动滚动需要辅助功能权限，手动滚动不要求此权限；穿透时按键转发仍需实测。
- 录屏：SCStream 持续视频流、系统声音、AVAudioEngine 麦克风与重采样、双音源混音、暂停/继续、光标与输入事件、按架构内嵌 FFmpeg 导出均已接入。按键监听仅在录制前开启选项且有输入监控权限时工作。设备格式变化停止并保留录制内容。
- 验收工具：`desktop-review` 可选编译特性提供 WKWebView 与原生测试驱动；正常构建不包含该驱动。`scripts/verify-macos.mjs` 使用隔离数据并恢复剪贴板，报告区分通过与权限不足而跳过的项目。

尚未完成的发行门槛：Windows 真机回归、混合缩放与全屏/Spaces 组合、macOS 14 与 Apple Silicon 真机、麦克风物理实录/双音源、真实登录启动、权限撤销恢复，以及 Developer ID 签名、公证和正式分发材料。当前测试程序不是正式发布版。

## 1. 目标与技术路线

保留 Rust + Tauri 2 + Vue 3 / TypeScript，复用标注、图片处理、历史、翻译和录屏编辑逻辑，按能力替换操作系统接口。Windows 实现继续保留在同一套代码中，通过条件编译选择平台实现。

建议初始支持 macOS 14+，分别构建 `aarch64-apple-darwin` 和 `x86_64-apple-darwin`，完成原生验证后再评估 Universal 包。这是计划假设，最低版本须在 P0 根据 WKWebView、OCR/MNN 和系统 API 的实测结果固定。若需要 macOS 13，则增加截图取流首帧等兼容路径，不能直接使用仅在较新系统提供的截图接口。

首个可用里程碑：菜单栏或全局快捷键启动截图 → 框选 → 标注 → 复制/保存/贴图，支持取消、权限失败恢复和历史重编辑。录屏、自动长截图、控件吸附分阶段补齐；阶段内未完成的能力在界面显示明确状态。

发行先按直接分发的 `.app` / `.dmg` 规划；Mac App Store 不作为本轮验收目标。透明 WebView 涉及现有供应商代码中的私有 KVC 调用，需要在 P0 核实实际配置与兼容性。

## 2. 代码现状与阻塞点

| 范围 | 已核实的现状与证据 | 适配方向 |
| --- | --- | --- |
| 应用结构 | `src/App.vue` 按窗口用途选择界面；`src-tauri/src/lib.rs` 注册命令、托盘、单实例、全局快捷键；主技术栈本身可跨平台 | 保留命令和数据模型，新增平台能力与权限状态 |
| 构建入口 | `package.json` 的 `dev` / `build` 都先执行 `scripts/prepare-recording.mjs`；它固定下载 Windows FFmpeg ZIP，并通过 PowerShell 解压 | 分离前端构建与原生资源准备，按目标系统、架构选择制品；不能只判断构建主机 |
| 输出与打包 | `scripts/build.mjs` 固定复制 `bshot.exe`；Tauri 配置关闭 bundle、只配置 `nsis`，已有 `icon.icns` | 增加 macOS 配置、应用包和签名流程；保留 Windows 交付路径 |
| 截图与取色 | `desktop.rs` 的 `capture_rgba` / `color` 只有 `cfg(windows)` 定义，`screen_selection.rs`、`screenshot/scroll.rs` 和非 Windows 录屏路径仍调用它们 | 明确的源码编译阻塞；实现 macOS 采集与取色接口 |
| 启动项 | `startup.rs` 的 `read` / `write` 仅 Windows 可用；`get_app_info`、设置保存与备份恢复无条件调用 | 不仅影响登录启动，也影响设置页；先解耦查询、能力与设置事务，再实现系统登录项 |
| 录屏音频 | `recording/audio.rs` 的设备枚举调用 `native::devices()`，`native` 模块却只有 Windows 版本 | 明确的源码编译阻塞；为设备枚举与音频采集建立平台实现 |
| 编码器 | `recording/encoder.rs` 无条件嵌入 `ffmpeg.exe.gz` / `sha256.txt`，并解压为 `ffmpeg-9.1.exe`；资源未纳入 Git | 新检出会缺少嵌入文件；macOS 需要对应的 Mach-O 编码器、执行权限、签名与资源校验 |
| 窗口/控件吸附 | `screenshot/windows.rs` 使用 Win32 窗口枚举和 UI Automation；非 Windows 目标列表为空、控件检测退回窗口边界 | 窗口列表接入 CoreGraphics / ScreenCaptureKit，控件检测接入 Accessibility |
| 长截图 | 拼接算法在 `screenshot/scroll.rs` 可复用；滚动注入、覆盖窗交互区域和键盘钩子由 Windows 实现；非 Windows 返回不支持 | 先验证手动滚动，再实现自动滚动与事件监听 |
| 录屏采集与效果 | `recording/capture.rs` 用 GDI，`jpeg.rs` 用 WIC，`input.rs` 用 Win32 钩子，音频用 WASAPI；缓存、时间轴、混音与导出编排可复用 | ScreenCaptureKit 接管连续视频/系统音频；麦克风另建原生后端；键鼠效果单独适配 |
| 贴图与透明窗口 | 已用 Tauri 置顶、透明、穿透、位置等接口；Windows 的 DWM 隐藏同步和 WebView2 资源管理有专门优化 | 核实 AppKit / WKWebView 的焦点、阴影、Spaces、全屏空间与隐藏后内存行为 |
| 截图像素传输 | WebView2 共享缓冲区仅 Windows；`src/screenshot/frozen-pixels.ts` 与 Rust 命令已有二进制 IPC 回退 | 先使用既有回退，测量大图延迟与峰值内存，再决定是否优化 |
| 剪贴板与保存 | `clipboard_image.rs` 已有非 Windows 的 arboard 路径，文字/图片写入也使用 arboard，文件对话框使用 rfd | 优先复用并验证透明 PNG、中文路径、取消/覆盖和跨应用粘贴 |
| 翻译凭据 | `translation/secrets.rs` 使用 DPAPI，非 Windows 明确报错；HTTP 服务逻辑可复用 | 使用 Keychain；Windows 密文不跨平台解密，凭据需在 Mac 重新配置 |
| OCR | 锁定 `ocr-rs` 提交，内置 PP-OCRv5 模型；上游该提交提供 macOS Universal MNN 路径，但预编译下载标签为 `dev` | 优先保留 OCR；核实库架构、最低系统版本和链接框架，固定制品摘要；必要时固定源码构建 |
| 前端兼容 | `vite.config.ts` 仅以 `chrome110` 为目标；使用 Worker、OffscreenCanvas、createImageBitmap、网页剪贴板和浮点 WAV 播放 | 增加与最低 macOS 对应的 Safari 构建目标，在 WKWebView 内实测并补回退 |
| 快捷键与文字 | 已识别 `metaKey` / `Super`，但默认按键以 Ctrl 为主、Super 显示为 Win；字体优先 Windows 字体 | 平台化默认值、显示标签和字体；校验 Cmd 菜单动作与已有内置键位冲突 |
| 桌面验收 | `scripts/lib/webview-test.mjs` 发现 WebView2 CDP 端口；原生脚本使用 PowerShell / Win32 | 纯算法测试复用；原生 macOS 流程需要独立驱动，不能直接复用 CDP 连接方式 |

补充说明：上述“编译阻塞”来自函数定义、模块条件和调用点的静态检查。本次 Cargo 检查被依赖缓存阻塞，尚未获得完整的 macOS 编译错误清单。

README 有滞后内容，例如仍称不支持麦克风；当前代码和 `docs/development-plan.md` 已记录麦克风与混音功能。本计划以代码及最近提交为准。当前未跟踪 GitHub Actions 工作流和发布脚本，发行说明目录也尚无已跟踪文件。

## 3. 平台边界设计

按实际调用边界引入 `src-tauri/src/platform/`，先迁移截图、系统权限、启动项与音频，随后迁移窗口检测和输入事件；现有通用窗口生命周期不因 `windows.rs` 文件名而整体重写。

- 屏幕采集：统一返回像素格式、宽高、行跨度、时间戳和显示器映射；视频采用帧流，避免反复创建截图会话。
- 显示器坐标：区分 AppKit points、Tauri logical/physical 坐标、采集像素和图像局部坐标；逐屏保存缩放与原点转换，明确跨屏导出的采样尺度。
- 系统能力：分别报告是否实现、系统版本是否满足、权限是否授予、设备是否可用；拒绝权限与未实现不能伪装成空设备列表或成功。
- 系统服务：启动项用“状态查询/启用/停用”模型，避免让 macOS 模拟 Windows 注册表命令字符串；凭据用保存/读取/删除服务接口，处理 Keychain 引用与旧配置格式。
- 窗口与输入：隔离目标枚举、控件检测、滚动注入、光标/按键采样，保留 Windows 原有实现和通用拼接、效果模型。

开发阶段允许尚未实现的能力返回明确错误，但必须通过能力信息禁用相应入口；用于通过编译的占位实现不算功能完成。Tauri capability 继续限制窗口可以调用的命令，macOS 系统权限单独管理。

## 4. 分阶段编排

顺序：`P0 → P1 → P2 → P3 → P4 → P5 → P6`。每阶段按可审查的接口改动、平台实现和必要验证拆分提交，记录实际测试结果。P0 的 OCR 和透明窗口试验必须前置，避免基础截图完成后才发现依赖无法交付。

| 阶段 | 工作与主要落点 | 验收门槛 | 状态 |
| --- | --- | --- | --- |
| P0 构建与可行性 | 配置 pnpm 11.22.0；拆分资源准备；处理截图/启动项/音频的非 Windows 编译缺口；验证 OCR/MNN、透明 WKWebView、平台能力接口；确定最低系统版本与调试应用身份 | 本机 `cargo check` / 原生构建通过；主窗口、菜单栏、设置读取与保存可用；未实现入口有状态；Windows 编译仍可通过 | 已接入，按下方记录继续验收 |
| P1 权限与截图基础 | 实现 ScreenCaptureKit 采集；按需请求屏幕录制权限；建立逐屏坐标映射、截图会话和自身窗口排除；连接框选、取消、刷新、取色 | 单屏 1×/2× 截图、像素取色、拒绝后恢复通过；混合缩放多屏跨屏选区不偏移，超限有提示 | 已接入，按下方记录继续验收 |
| P2 截图与贴图闭环 | WKWebView 标注和导出回退；复制/保存/历史/拼图；透明贴图、工具栏、穿透恢复、会话恢复；macOS 默认快捷键 | 截图→标注→复制/保存/贴图→历史重编辑完整通过；全屏/Spaces 与多屏移动验证；取消不遗留遮罩 | 已接入，按下方记录继续验收 |
| P3 OCR 与系统集成 | 完成离线 OCR 和划词/历史搜索；Keychain 翻译凭据；SMAppService 登录项；设置备份跨平台兼容、失败回滚与权限引导 | 断网 OCR 可用；配置/删除/读取凭据正常；登录启动状态反映系统实际状态；备份不泄露凭据且冲突可恢复 | 已接入，按下方记录继续验收 |
| P4 窗口检测与长截图 | 窗口吸附；Accessibility 控件检测；手动/自动滚动、穿透区域、暂停/继续、横纵拼接；补相关输入事件接口 | 不授予辅助功能仍可手动框选截图；支持的目标应用长截图无重复/缺口，失效目标可取消恢复 | 已接入，按下方记录继续验收 |
| P5 录屏与音频 | 先无声区域录屏与导出，再系统音频/麦克风混音，最后键鼠效果；复用时间轴、标注、剪辑与缓存限制；按架构打包 FFmpeg | MP4/GIF/WebP、暂停/继续、剪辑/变速和取消通过；音画同步、设备断开、权限拒绝、缓存清理有实测记录 | 已接入，按下方记录继续验收 |
| P6 双平台回归与分发 | Windows/macOS 构建检查；Intel 与 Apple Silicon 原生验收；最低支持系统验收；应用包、签名、公证、DMG、中文说明 | 干净机器安装/启动/授权/升级通过；编码器可执行且许可证齐备；发布正文与已测行为一致 | 构建检查已开展，正式分发待完成 |

### P0：先解决能否构建与交付

1. 前端 `check` / `build` 不再无条件准备 Windows FFmpeg。录屏尚未接入时可用能力开关隔离编码器资源；启用录屏的构建必须校验对应平台资源完整，不能静默生成缺少编码器的包。
2. 目标平台与架构由构建参数决定；FFmpeg 下载地址、摘要、格式、许可证、解压命令及嵌入资源随目标选择。当前只有 Windows 制品经过项目固定校验，macOS 制品来源需要选定。
3. 对锁定 OCR 提交的 MNN 依赖记录下载摘要、构建参数、架构与 deployment target；确认 libclang / CMake 和 Apple 框架链接。先 CPU 推理，Metal 优化在正确性和内存基线之后。
4. 验证透明窗口配置，包括 Tauri 的 macOS private API 相关开关与已修改的 vendor 代码；验证不能只打开普通不透明主窗口。
5. 在生成用户交付物之前，同步补充 `AGENTS.md` 的 macOS 输出规则：建议 Windows 继续 `debug-review/debug-test.exe`，macOS 使用固定 `debug-review/debug-test.app`，不增加版本/功能子目录。该建议尚未修改现行规则；本次不生成测试程序。`.app` 用于稳定的 Bundle ID、权限描述和签名身份，不能把 Windows EXE 改后缀当作适配。
6. 构建日志、覆盖配置、依赖记录和测试报告统一放入 `artifacts/`；Mac 调试使用独立 `.review` 身份和隔离数据目录。新增计划已通过 `.gitignore` 定向例外纳入可跟踪范围。

### P1–P2：首个可用版本的关键约束

- macOS 14+ 优先验证 `SCScreenshotManager`；连续采集采用 `SCStream`。Rust 接入优先评估 objc2 绑定，缺失接口再考虑小型 Swift / Objective-C 桥接，避免同时维护两套完整业务层。
- 权限在首次使用相应能力时请求。屏幕录制被拒绝时给出明确恢复路径；回到应用后重新检查状态，必要的重启要求按实测说明。普通截图不依赖辅助功能权限。
- 现有冻结截图将所有显示器合成一个物理坐标大矩形；macOS 混合缩放下不能直接套用一个 scale。先验证各坐标系原点方向、负坐标、屏幕间空隙、显示器旋转与插拔，再确定合成策略。
- 当前截图上限为 `16 * 1024 * 1024` 像素，5K 单屏可能可用而外接多屏联合桌面可能超限。评估逐屏缓存/选区合成，或保留限制并明确提示；不能无限制扩容。颜色需验证 sRGB / Display P3 与取色、剪贴板、保存结果的一致性。
- 用采集过滤及会话同步防止截图包含自身遮罩、工具栏或隐藏动画残影，明确已有贴图是否参与截图的行为。
- 确认 Worker 所需 CSP、OffscreenCanvas 编码、createImageBitmap 尺寸调整、浮点 WAV 播放与网页剪贴板；按真实缺口补主线程 canvas / 原生复制等回退。构建目标修改不能代替 WKWebView 实测。
- Cmd+C/S/Z 等默认动作按平台生成，并保留用户自定义按键。Cmd+Shift+Z 的重做与当前“清除标注”键位冲突需要单独设计，不能全局替换字符串。测试中文输入法、组合键释放、Option 拖动和触控板滚轮。
- 菜单栏、应用菜单与 Dock 重开行为按 macOS 习惯处理；关闭主窗口后的驻留、Cmd+Q 退出、重复启动唤起、穿透恢复均需验收。贴图在其他应用全屏空间中的行为须实际确认。

### P3–P5：高级能力按权限和成本拆分

- 开机启动采用系统服务状态模型，处理用户在系统设置禁用、需要用户批准等状态；设置保存失败时恢复先前状态并报告无法回滚的实际结果。`BSHOT_DATA_DIR` 测试隔离不能注册真实用户登录项。
- Keychain 项按正式/调试身份隔离；备份沿用排除凭据的语义，Windows 备份中的无效路径、快捷键冲突和登录项偏好恢复均需检查。翻译网络继续复用现有 reqwest 服务逻辑。
- 控件检测与滚动注入按需请求辅助功能。窗口列表和控件列表分开实现，目标窗口退出或移动后重新校验，不能把滚动发到错误应用。
- 录屏先以 ScreenCaptureKit 视频流接入现有帧缓存，保留时间戳、暂停排除与 60 分钟/4 GiB 限制；JPEG 先用可移植路径完成，再按性能结果评估 ImageIO / VideoToolbox。
- 系统声音使用 ScreenCaptureKit 可用的音频接口；麦克风采用兼容最低系统版本的 AVFoundation / CoreAudio 路径，较新系统的一体化能力作为可选优化。补麦克风用途描述及打包配置，统一 48 kHz 立体声时间轴和混音策略。
- 键鼠效果独立接入 CGEvent 等系统事件接口，根据实际监听/注入方式处理输入监控或辅助功能权限；不授予这些权限时仍可录制画面，只有相应效果不可用。
- 编码器需控制子进程生命周期、失败和取消清理；打包后校验可执行位与签名。若保持首次解压方案，应验证解压后的签名仍有效，否则调整为包内固定资源。

## 5. 验证与发布门槛

| 层级 | 验证范围 |
| --- | --- |
| 通用逻辑 | 现有 Node / Rust 测试；新增坐标转换、能力判定和跨平台设置迁移的行为测试 |
| 原生集成 | 权限状态、真实屏幕像素、剪贴板、文件对话框、全局快捷键、窗口焦点与生命周期 |
| macOS 桌面 | Intel/Apple Silicon；最低支持版本和当前版本；1×/2×/混合缩放、多屏负坐标、Spaces、全屏、休眠唤醒、显示器插拔 |
| 特殊状态 | 首次授权、拒绝、撤销后重试；麦克风断开；损坏历史/恢复数据；导出取消；应用升级与多次启动 |
| 性能 | 截图就绪时间、连续贴图内存、OCR 空闲释放、录屏实际帧率、音画同步、回放缓存、编码耗时及退出清理；先记录基线再设阈值 |
| Windows 回归 | 截图/贴图、全局键位、长截图、OCR、启动项、设置恢复、录屏音频与导出；按每阶段修改范围执行 |

现有 WebView2 CDP 驱动不能直接连接 WKWebView。P0/P2 应验证原生 Accessibility 驱动或仅限调试构建的测试桥接方案；通用界面测试可使用浏览器 WebKit，但它不能代替 Tauri 原生权限和窗口验收。原生验收串行执行，隔离数据并恢复剪贴板，报告写入 `artifacts/`。

发布前补齐签名、公证、依赖/编码器许可证和两种架构的运行记录。遵守仓库约定：审查自上一版本以来的实际改动，将中文发行正文保存为 `docs/releases/<版本号>.md`，通过发布脚本 `--notes` 或默认路径发布；首次建立发行目录时同时调整其 Git 跟踪规则。明确测试范围及未验证事项，比较链接只能作为补充。应用内更新检查按既有开发计划继续暂缓，不列入本轮必做项。

## 6. 本次验证记录

- 初始工作区干净，已从本地 `main` 的 `76ea7d6` 创建并切换到 `feature/macos`。创建时本地 `main` 与本地记录的 `origin/main` 一致；本次未 fetch，也未推送新分支。
- 当前机器报告为 Intel `x86_64`、macOS `26.7.3`；Node `v26.14.0`、Rust / Cargo `1.100.1`，已配置 Command Line Tools / macOS SDK。当前 PATH 无 pnpm，项目无 `node_modules`。
- 运行下列无需安装前端依赖的测试：20 项通过，1 项 Windows 进程树测试按条件跳过。日志：`artifacts/macos-analysis/unit-tests.log`。

  ```sh
  node --test tests/builtin-shortcuts.test.mjs tests/frame-draw.test.mjs tests/pin-shadow.test.mjs tests/preview-rate.test.mjs tests/process-tree.test.mjs tests/recording-playback.test.mjs tests/screenshot-geometry.test.mjs
  ```

- `cargo check --manifest-path src-tauri/Cargo.toml --locked --offline` 未通过：缺少锁定的 `ocr-rs` Git 依赖缓存，在依赖解析阶段退出。该结果既不是完整编译诊断，也不是 macOS 可构建证明。日志：`artifacts/macos-analysis/cargo-check-offline.log`。
- 只读检查了 [ocr-rs 锁定提交的构建辅助代码](https://github.com/zibo-chen/ocr-rs/blob/f838a085c39beb722a315727ec13a90eed496f2c/build_support.rs) 与 [构建脚本](https://github.com/zibo-chen/ocr-rs/blob/f838a085c39beb722a315727ec13a90eed496f2c/build.rs)：macOS 使用 `mnn-dev-macos-universal` 制品命名，实际下载内容、架构、最低版本和模型运行尚未验证。读取的源码副本在 `artifacts/macos-analysis/ocr-rs/`。
- 未运行完整前端测试、类型检查、生产构建、Rust 单元测试、真实桌面功能或 Apple Silicon 测试；没有生成可运行的 macOS 程序，也未发布版本。

以上为最初分析时的基线记录；最新实施情况与验证结果见本文顶部及末尾的增量记录。

## 增量验证记录（适配开发）

- 当前 Intel Mac 上完成原生应用构建；Apple Silicon 目标也完成完整交叉编译与链接，产物经 `file` 确认为 Mach-O arm64，运行时依赖为系统框架，不依赖开发机的 MNN dylib。
- 前端类型检查、生产构建与 Node 测试通过（29 项通过，1 项 Windows 进程树测试跳过）；Rust 单元测试 77 项通过、1 项原有忽略项。新增画布二进制输入边界验证覆盖空尺寸、截断、长度不符和整数溢出。
- 桌面验收通过主界面 IPC、设置保存恢复、隔离登录项读写、Keychain 凭据创建/读取/删除、真实屏幕采集方向与颜色、离线 OCR、透明贴图和关闭生命周期、冻结截图二进制传输与取消。
- 完成含矩形标注的截图复制，核对输出尺寸、背景颜色和标注像素。WKWebView 的 canvas PNG 导出在此流程出现过空结果/尺寸异常，macOS 现改为先同步读取 RGBA，再在 Rust 工作线程编码；沿用已有图像大小限制。Windows 保留浏览器编码路径。
- 使用原生测试窗口改变内容位置，验证连续截图与拼接算法将 360×220 画面扩展为 360×290；此项不代表已验证其他应用的自动滚动、控件树或穿透鼠标操作。
- 完成约 2.17 秒 / 34 帧的真实录屏，核对画面方向、暂停时钟、系统测试音、MP4 音轨及 MP4/GIF/WebP 三种导出。未以该短测试证明高分辨率/60 FPS、长时间同步或麦克风质量。
- 原生鼠标自动拖选因事件发送权限不足明确跳过；框选和绘制界面使用 WKWebView 内的指针事件驱动继续验证，报告包含 `nativeInput: false`，不能写成真实物理输入已验收。
- 首轮通过报告：`artifacts/macos-review/run-1796391063848/report.json`（12 项通过、1 项跳过）。日志、像素截图、长截图和导出视频均保留在同一报告目录；后续最终构建复验记录追加于下方。

未发布 GitHub Release，未推送分支，也未承诺 Windows 或 Apple Silicon 真机已验证。正式签名、公证需要发行身份和对应机器的后续验收。

最终桌面复验：`artifacts/macos-review/run-1796391208986/report.json`，12 项通过、1 项原生事件发送权限不足而跳过；已移除 canvas 诊断拦截后复验。最新 Apple Silicon 完整编译日志：`artifacts/macos-analysis/arm64-build.log`。前端与 Rust 日志分别为 `artifacts/macos-analysis/frontend-tests.log`、`frontend-check.log`、`rust-tests.log`。交付程序使用普通构建，不包含 `desktop-review` 测试驱动。

交付确认：`debug-review/debug-test.app` 为 x86_64 普通调试构建，`review: false`，Info.plist 最低系统版本 14.0；构建摘要见 `artifacts/debug-test/build.json`。额外验证 ScreenCaptureKit 单像素采集成功，日志为 `artifacts/macos-analysis/color-probe.log`。


## 分支审查修复（2026-12-04）

- 修复录屏初始化期间停止被覆盖的问题：原生采集初始化返回后，在状态锁内重新检查取消标记和 `countdown`，只有仍可启动时才创建时钟并进入录制。扩展桌面测试覆盖开始后 30 / 80 / 150 毫秒停止、停止后无新增帧，以及同一会话再次录制。
- macOS 独立窗口的主 WebView 改用 `WindowContent`，恢复 Command 快捷键与 AppKit 菜单响应链。显示贴图、恢复主窗口、退出标注等路径同时聚焦 WebView；贴图和工具栏切换焦点时也更新键盘响应者。Windows 仍使用原有路径。
- 为贴图工具栏、菜单和录屏窗口补齐全部 Spaces / 全屏辅助窗口配置。桌面驱动断言工具栏的原生配置位；真实全屏与 Spaces 切换仍需人工验收。
- 实测发现 `getImageData` 可能抛出 `InvalidStateError`，随后原画布及冻结背景可变为空白，直接重试可能输出透明图片。macOS 标注导出改用独立可读画布，从原图和标注文档重绘；冻结截图从 Rust 保留的原始像素重新载入，不重新采集当前桌面。读取失败时等待下一帧、重建原图与标注后仅重试一次，持续失败会报错。临时导出画布在完成或失败后释放。
- 增加仅限 `desktop-review` 的原生 Command 文本编辑、菜单最小化、贴图复制、Space / Esc、工具栏撤销重做与隐藏恢复测试。截图测试首轮主动模拟画布丢失，随后逐轮检查剪贴板尺寸、背景颜色和标注像素；可通过 `BSHOT_REVIEW_CAPTURE_ROUNDS` 设置 1–20 轮。

本轮通用验证：前端 Node 测试 29 项通过、1 项 Windows 测试跳过；类型检查与生产构建通过；Rust 77 项通过、1 项原有忽略项；Apple Silicon 目标编译检查通过。日志位于 `artifacts/macos-fixes-20261204/`。Apple Silicon 编译结果不代表真机运行验收；Windows、macOS 14、混合缩放多屏、麦克风及物理输入的限制仍按前述门槛保留。

压力测试环境补充：`system_profiler` 报告显示器为 Reims Display，图形设备名称为 `AMD - GeForce RTX 4060`，使用 ReimsGraphics 驱动。连续截图测试中出现 WebKit GPU 进程无响应并重启；进程采样停在 Reims Metal 命令等待，导致个别测试超过原 180 秒总时限。已保存 `artifacts/macos-fixes-20261204/display-hardware.json`、`gpu-hang-sample.txt` 和 `webkit-run15.log`，不能将这次环境的表现推广为标准 Intel / Apple Silicon Mac 的图形行为。恢复逻辑保护截图输出，但不宣称修复操作系统或图形驱动的卡顿。

截图恢复验证：`artifacts/macos-review/run-1796395666810/` 的 12 轮标注截图全部通过背景及标注像素断言，也通过模拟双画布丢失后的恢复；该轮总报告在后续录屏边界检查失败，原因是测试误用 `stopping` 状态下不含运行时钟的 duration 推断初始化阶段。已改为检查实际时钟，保留停止后状态、帧数和再次启动的断言，最终复验记录追加于下。

最终完整桌面复验：`artifacts/macos-review/run-1796396689442/report.json`，18 项通过、3 次原生鼠标拖选因权限不足跳过。包括 3 轮截图像素核对、主动丢失画布后的恢复、AppKit Command 文本编辑和菜单、贴图快捷键与工具栏、长截图、录屏系统声音及三种格式导出；30 / 80 毫秒停止均在初始化阶段，返回 ready、0 帧、0 时长；150 毫秒时已开始录制，正常结束到 playback，三次均可再次录制。驱动通过 LaunchServices 激活从后台终端启动的测试应用，并等待原生焦点实际生效；超时退出时也请求恢复剪贴板。

本轮交付：`debug-review/debug-test.app` 已重新生成普通 x86_64 调试构建（`review: false`），最低系统版本 14.0；校验可执行文件摘要并确认不含原生 review 驱动符号。摘要见 `artifacts/macos-fixes-20261204/delivery.json`，普通构建日志见 `normal-native-build-final.log`。


## 原生拖选与画布恢复修复（2026-12-05）

- 已授权的真实鼠标测试复现截图窗口向下偏移 30 个像素，导致复制画面相对选区向上偏移。macOS 改为在主线程一次设置完整 NSWindow 桌面边界；桌面驱动同时比较实际窗口边界与冻结像素的原点、尺寸。
- 原生事件记录确认，WebKit GPU 重启后透明遮罩会把按下、拖动、松开发给下层窗口。冻结选区增加原生不透明背景保护鼠标命中；进入长截图时恢复透明背景，停止或启动回滚时恢复保护。桌面回归第三轮主动隐藏全部网页像素，检查原生拖选仍由遮罩接收。
- macOS 放大镜改为保留当前冻结帧的 RGBA 数据并直接取色，避免每次鼠标移动同步等待 GPU 画布读取；刷新和恢复时更新缓存，窗口销毁时释放。Windows 不保留已释放的共享像素映射。
- macOS 标注导出恢复时新建原图和导出画布，按原标注文档重绘。冻结桌面必须是不透明像素；发现透明读回会按画布丢失处理，最多恢复两次，持续失败会报错，不把空白图写入剪贴板。普通透明图片仍允许导出。
- 验收通过 LaunchServices 启动，以测试包自身身份检查权限；新增 `--require-native-input` 严格模式，原生拖选不能跳过，并记录 AppKit 和网页指针事件、窗口边界及放大镜读回次数。
- 本地测试包构建后校验签名，未签名包补 ad-hoc 签名。此签名随构建变化，macOS 可能要求重新添加权限；当前测试不等同于 Developer ID 签名或公证。

本轮 Node 测试 33 项通过，1 项 Windows 进程树测试跳过；前端类型检查、生产构建和 Intel 原生应用构建通过。Rust 测试 77 项通过、1 项原有忽略项。日志保存在 `artifacts/macos-capture-fix/`。严格原生桌面复验已通过，详细结果如下。

最终复验报告：`artifacts/macos-review/run-1796458338683/report.json`，**18 项通过、0 项跳过**。三轮均为原生鼠标事件，选区为 `(100, 200)` / `360×220`，实际窗口边界为 `(0, 0)` / `2336×1320`；第三轮网页完全透明时，AppKit 按下、拖动、松开仍全部落在截图遮罩，网页收到可信指针事件。三轮放大镜同步 GPU 读回均为 0；首轮主动异常及透明读回恢复通过，复制背景与标注像素正确。冻结截图和长截图之间的原生背景切换断言通过；真实长截图拼接为 `360×290`。

同轮通过 OCR、贴图快捷键、Command 文本编辑、设置与 Keychain、约 2.18 秒 / 35 帧的系统声音录屏、暂停、MP4/GIF/WebP 导出。30 / 80 / 150 毫秒停止均落在初始化阶段，结束后 0 帧 / 0 时长，随后均可再次录制。短测试不代表长时间录屏或麦克风质量验收。

当前交付保留已实测且已授权的 `debug-review/debug-test.app`（Intel，`review: true`），不再重建替换签名；验收驱动仅在同时设置专用 review 和隔离数据环境变量时启动，普通打开可直接使用。可执行文件 SHA-256 与签名校验通过，记录为 `artifacts/macos-capture-fix/delivery.json`。本轮未使用 WebKit 私有开关或持久偏好覆盖；此前 GPU 无响应、焦点和穿透失败记录仍保留，当前环境的 Reims 图形驱动卡顿未声称已修复。Windows / Apple Silicon / macOS 14 真机、多屏及实际应用长截图穿透仍需后续验证。
