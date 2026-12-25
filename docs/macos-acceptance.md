# macOS 实机验收与 FFmpeg 精简（2026-12-08）

本轮基于 `5644391`，覆盖 12 月 7–8 日的 OCR 插件、语言模型、翻译插件、贴图自动识字与截图交互变更。机器为 Intel x86_64、macOS 26.7.3（25G342）。Apple Silicon 与 macOS 14 未在本轮实机验证。

## 精简 FFmpeg

macOS 从完整 FFmpeg 6.1.1 改为由固定源码构建的 FFmpeg 9.1。与 Windows 使用同一份 FFmpeg/x264/libwebp 源码清单，macOS 工具使用独立的 SHA-256 清单；编译日志和构建产物保存在 `artifacts/ffmpeg-minimal/macos-x64/`。

保留应用正在使用的功能：

- RGBA 原始帧、MJPEG 帧流、48 kHz 浮点 PCM 输入。
- MP4（H.264/AAC）、GIF（调色板）、动态 WebP 导出。
- 画面缩放、偶数尺寸补边、音频裁剪、变速、补齐和重采样。
- 本地文件和管道输入输出。屏幕和音频采集仍由 ScreenCaptureKit 完成。

主程序嵌入 Brotli 压缩的编码器，运行时按 SHA-256 校验及修复，并恢复执行权限。缓存文件名包含架构和摘要，避免升级时覆盖正在使用的版本。FFmpeg、x264、libwebp 许可证随程序提供。构建仅需要目标架构 Mac 上的 Xcode Command Line Tools，无需安装 Homebrew；工具自行编译到 `artifacts/`。目前明确拒绝跨架构构建，请在对应架构 Mac 上构建。

| 项目 | 原完整版本 | 精简版本 | 减少 |
| --- | ---: | ---: | ---: |
| FFmpeg 可执行文件 | 78,862,176 字节（75.21 MiB） | 5,476,464 字节（5.22 MiB） | 93.06% |
| 内嵌压缩资源 | 19,375,483 字节（18.48 MiB） | 1,893,682 字节（1.81 MiB） | 90.23% |

修正首次下载的 Range 兼容后，从清理过的源码/安装目录重新构建，所得编码器与此前通过导出检查的文件 SHA-256 完全一致。构建锁也实测拒绝了并发构建；结果见 `artifacts/macos-acceptance/ffmpeg-rebuild.json` 和 `build-lock-check.json`。

精简编码器 SHA-256：`8a923487d78bfa72b14a4b969782e363326f0e61b910ba2462425dd988d06e38`。

`node scripts/verify-ffmpeg.mjs` 使用独立完整解码器验证，参考工具只保存在 `artifacts/recording-tools/`，不会进入应用。9 项检查通过：本地签名和仅依赖系统库、RGBA/JPEG 两种输入分别导出三种格式、音频裁剪及 0.5/2 倍速和时长补齐。MP4/GIF 实际解码验证帧数、画面尺寸及像素，MP4 音轨检查时长和幅度，WebP 检查动画帧数。报告：`artifacts/ffmpeg-minimal/verify-1796719309679/report.json`。

另用 1280×720、30 fps、2 秒的 JPEG 帧流进行一次对照：旧版本导出约 511 ms，精简版约 328 ms，两者均解码出 60 帧。此为单机单次样本，包含进程启动，不能作为普遍性能保证。报告：`artifacts/macos-acceptance/encoding-comparison/report.json`。

## 可复现命令

```sh
node scripts/build-ffmpeg.mjs
node scripts/verify-ffmpeg.mjs
node scripts/build.mjs --review
node scripts/verify-macos.mjs --plugins-only
node scripts/verify-macos.mjs --require-native-input
```

应用固定输出为 `debug-review/debug-test.app`。验收通过 LaunchServices 启动应用，用独立数据目录运行，并在退出时恢复剪贴板。只有 `desktop-review` 构建会包含 WKWebView 子页面检查和截图代码，正常运行也需要显式设置验收环境变量才会执行。

完整验收需要系统为该应用授予屏幕录制、辅助功能权限。缺少权限不会以合成事件冒充原生拖选；`--require-native-input` 将明确失败。`--plugins-only` 用于不依赖屏幕采集的插件验收，不代表完整截图和录屏验收。

## 验证记录

- 前端类型检查通过；前端测试 44 项通过、1 项跳过。
- 翻译 worker 测试 7 项通过；OCR 共享配置测试 2 项通过。
- macOS 宿主 Release 单元测试 94 项通过、1 项既有性能测试忽略，包括精简编码器解压、缓存复用、损坏修复和实际执行。日志：`artifacts/macos-acceptance/host-tests.log`。
- 精简前的 Release 应用在本机成功构建，主程序 43,585,984 字节。首轮运行通过主界面及 IPC、设置读写、隔离登录项设置、Keychain 创建/读取/删除、Command 文本编辑与应用菜单。
- 首轮屏幕录制权限为 false，截图阶段被系统拒绝。原生鼠标拖选、真实屏幕采集及系统声音录制尚不能据此宣称通过。原始报告：`artifacts/macos-review/run-1796718271535/report.json`。

- Debug 整合应用的 11 项 macOS 插件桌面检查通过，无跳过。覆盖内置 OCR worker、中英文及字符坐标、贴图自动识字开关、WKWebView 隔离插件设置页、实际下载韩语模型、中英韩混合识别、多选配置及模型清理、Keychain 凭据保存/移除、真实 Google 中文翻译、服务切换与复制消息桥。报告：`artifacts/macos-review/run-1796721294518/report.json`。
- 已人工查看该轮 OCR 设置页和翻译窗口快照。Google 实际返回“你好世界”；百度/有道只验证配置与未配置提示，没有使用真实账户进行在线鉴权。
- 该轮实际权限仍为屏幕录制 false、辅助功能 false、输入监控 false。完整桌面验收尚待用户授权；插件验收不替代 ScreenCaptureKit、真实鼠标拖选、系统声音和麦克风验收。

## 最终交付与复核

固定输出：`debug-review/debug-test.app`，Intel x86_64、Release、`desktop-review`。普通打开不会自动运行验收。

- 主程序 **26,042,528 字节（24.84 MiB）**，此前为 43,585,984 字节（41.57 MiB），减少 **40.25%**。这两份均为 Release 验收构建；最终新增了插件验收代码，因此整包差额与 FFmpeg 资源差额不完全相同。
- `.app` 内文件逻辑大小合计 **26,307,930 字节（25.09 MiB）**，与单独主程序大小口径不同。
- 主程序 SHA-256：`72b2e91e14673c1dabf885714076c31b6aa72e7b0bf67636749aa9e573830bdd`。本地 `codesign --verify --deep --strict` 通过；完整构建清单位于 `artifacts/debug-test/build.json`。
- 在这份最终应用上运行 `node scripts/verify-macos.mjs --require-native-input`，前述 **11 项插件桌面检查再次通过**，包括真实点击模型“清理”、核对剪贴板与译文完全一致、确认 Esc 后翻译窗口销毁。已查看最终 OCR 设置和翻译窗口快照。
- **整套原生验收仍未通过**：随后 ScreenCaptureKit 采集被系统屏幕录制权限拒绝，原生拖选和录屏阶段未执行。最终报告：`artifacts/macos-review/run-1796722424527/report.json`。不能将 FFmpeg 导出检查或插件通过结果写成真实录屏已通过。
- 请为最终应用在“系统设置 → 隐私与安全性”中开启屏幕录制与辅助功能；必要时移除旧授权后重新添加最终应用、重新启动，再执行上述严格验收命令。权限需要用户通过系统界面授予。
- 汇总证据：`artifacts/macos-acceptance/final-summary.json`。本轮未验证真实百度/有道账户、第三方插件的完整桌面安装/卸载流程、实际麦克风、多显示器、Apple Silicon 或 macOS 14；对应测试不因本轮通过而扩大声明范围。


## 拉取主分支后的编译与复核（2026-12-08，`15eb2ad`）

主分支从 `5644391` 更新到 `15eb2ad`，新增 5 个提交，涉及贴图关闭确认、截图窗口检测、并发处理、插件公共宿主和根目录 Cargo 工作区。上文为此前验收记录；本节对应最新整合结果。

本地 FFmpeg 精简和 macOS 验收改动已备份并保留。整合时将录屏参考解码器检查迁移至 `src-tauri/src/recording/review.rs`，插件验收采用新的统一 Error 类型，脚本使用共享构建摘要验证。

本机编译发现并修复了上游 macOS 条件分支中的问题：贴图工具栏、菜单、屏幕选区使用了旧变量名；屏幕采集重复转换已经统一的错误类型；Windows 专用导入和逻辑缺少条件编译。固定长度音频和像素块处理改用等价的数组切片，以通过本机严格 Clippy 检查。没有更改 Windows 导出参数或编码器资源。

- 前端类型检查和生产构建通过；前端测试 51 项通过、1 项 Windows 专用测试跳过。
- 对宿主、两个插件协议 crate 和翻译 worker 执行 `cargo clippy --locked --all-targets --features desktop-review -- -D warnings` 通过。依赖 Wry 和原生 Objective-C 编译仍有既有警告，此处不宣称整个构建日志零警告。
- 根目录工作区 Release 测试通过：合计 **109 项通过、1 项既有性能测试忽略、0 项失败**，覆盖宿主、两个插件协议 crate 和翻译 worker。日志：`artifacts/pull-build-20261208-174658/rust-tests.log`。
- 精简 FFmpeg 的 9 项检查再次通过，报告：`artifacts/ffmpeg-minimal/verify-1796723420697/report.json`。
- 最终 Release 应用实机通过 **12 项检查**，包含本轮新增的原生 Esc 关闭贴图确认、Esc 取消、勾选“不再提示”、持久化设置和后续直接关闭。已查看关闭确认窗口快照。原有 OCR、模型下载、多语言、翻译和剪贴板流程也通过。
- 完整原生截图/录屏验收仍未通过：屏幕录制和辅助功能权限为 false，真实采集阶段被系统拒绝，后续鼠标拖选和录屏未执行。报告：`artifacts/macos-review/run-1796724635359/report.json`。报告包含本轮应用构建摘要；结构化权限错误会显示明确的中文原因。

测试程序仍为 `debug-review/debug-test.app`，Intel Release 主程序 26,121,616 字节（24.91 MiB），SHA-256：`c24caf9a366e23880643b48a047bb0bdda9497cca68e899b75e80ad238317814`；本地签名验证通过。构建日志在 `artifacts/debug-test/`，本轮检查日志、备份和汇总在 `artifacts/pull-build-20261208-174658/`。

## 多屏截图和权限处理复核（2026-12-25）

本轮基于 `fe1a634`，在 Intel Mac、macOS 26.7.3（25G342）上使用 `node scripts/build.mjs --debug --review` 构建。应用位于 `debug-review/debug-test.app`，标识为 `dev.baofm.bshot.review`。主程序 SHA-256 为 `19d97e5c791c0dc4e6dca2557a41ec84390909af2756203a474e961b20689d9f`，本地签名校验通过。构建清单保存在 `artifacts/debug-test/build.json`。

- 截图和录屏共用显示器裁剪计算。截图将桌面左上角坐标换算为 Core Graphics 画布坐标，直接绘制到 Rust 图像缓冲区。合成图像测试检查了上下排列、负坐标、屏幕空隙、Retina 局部裁剪和每块图像的行序。Rust 测试覆盖了网页窗口与采集画面缩放比例不同的情况。
- 工作台显示 Mac 快捷键，通用设置显示麦克风状态。取色预览只检查屏幕录制权限，不重复请求授权。未授权时，工作台提供「打开屏幕录制设置」按钮。
- 前端类型检查和生产构建通过。Node 测试 95 项通过，跳过两项 Windows 专用测试。Rust 工作区启用 `desktop-review` 后 117 项通过，忽略一项手动性能测试，Clippy 通过。普通构建的宿主测试另有 108 项通过，忽略同一项性能测试。原生 Objective-C 源码通过 x86_64 和 arm64 的 Clang 语法检查。
- 精简 FFmpeg 的 9 项检查通过，涵盖签名与依赖、RGBA 和 JPEG 输入分别导出 MP4、GIF、WebP，以及音频裁剪、变速和补齐。报告见 `artifacts/ffmpeg-minimal/verify-1798185629325/report.json`。
- `node scripts/verify-macos.mjs --plugins-only` 通过 13 项，包括离线 OCR、贴图、韩语模型下载与清理、在线翻译和复制。追加 `--offline-plugins` 后通过 11 项，明确跳过两项联网检查。两份报告分别位于 `artifacts/macos-review/run-1798183330897/` 和 `artifacts/macos-review/run-1798183318496/`。

**完整验收受系统权限阻挡。** `node scripts/verify-macos.mjs --require-native-input` 通过前述 13 项，并确认屏幕录制被拒绝后工作台显示设置入口。系统返回 `SCREEN_PERMISSION_DENIED`，屏幕录制、辅助功能和输入监控均未授权，麦克风尚未请求。报告见 `artifacts/macos-review/run-1798186136163/report.json`。

复测时，在「系统设置 → 隐私与安全性」中为当前测试程序打开「屏幕与系统音频录制」和「辅助功能」，按提示重启并完全退出 bShot，然后重新运行上述严格验收命令。本轮未实测真实截图、原生拖选、长截图和录屏，也未实测多显示器、麦克风、Apple Silicon 或 macOS 14。

## 重新授权后的实机复测（2026-12-25，`42bfb4d`）

沿用上节的 Intel 测试包，主程序摘要及本地签名均未变化。macOS 日志显示，屏幕录制和辅助功能的旧授权与当前签名不匹配。用户在两处移除旧条目并重新添加 `debug-review/debug-test.app` 后，应用确认两项权限均已生效。

- 首次复测的拖选尺寸异常。目标为 360 × 220，实际选区和剪贴板图像均为 621 × 298。事件记录显示拖选前有连续的鼠标移动，尚未确认原因。报告见 `artifacts/macos-review/run-1798186997384/report.json`。
- 重新运行 `node scripts/verify-macos.mjs --require-native-input`，**26 项通过，0 项跳过**。覆盖真实屏幕采集、OCR、贴图、在线翻译、画布恢复、三轮原生拖选、标注复制、长截图及录屏。第三轮隐藏网页内容后，截图窗口仍能收到原生拖选事件。测试窗口的长截图从 360 × 220 拼接到 360 × 290。报告见 `artifacts/macos-review/run-1798187044810/report.json`。
- 加测时韩语模型下载遇到 HTTP 503。改用 `BSHOT_REVIEW_CAPTURE_ROUNDS=10 node scripts/verify-macos.mjs --offline-plugins`，31 项通过，按预期跳过两项联网检查。逐轮检查了 AppKit 和网页事件，十轮均使用原生输入。与严格验收合计连续 13 轮选区均为 360 × 220，剪贴板 PNG 的 SHA-256 一致，未再出现首次偏差。报告见 `artifacts/macos-review/run-1798187127495/report.json`。
- 严格验收录制约 2.19 秒，暂停与继续、停止后重新启动均通过。独立解码得到 MP4 和 GIF 各 35 帧，MP4 含有非静音的 48 kHz 双声道 AAC 音轨。静止测试画面的 WebP 为单帧。另用相同编码器执行 `node scripts/verify-ffmpeg.mjs`，9 项检查通过，两种动态输入均导出 8 帧 WebP。报告见 `artifacts/ffmpeg-minimal/verify-1798187127940/report.json`。

此次使用单显示器和测试窗口，未覆盖真实多屏、第三方应用自动滚动、麦克风实录、长时间录屏、Apple Silicon 或 macOS 14。
