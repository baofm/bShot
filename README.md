<p align="center">
  <img src="src/assets/app-icon.svg" alt="bShot 应用图标" width="112" height="112" />
</p>

<h1 align="center">bShot</h1>

<p align="center">
  轻量级桌面截图、标注、贴图、长截图、录屏与离线文字识别工具
</p>

<p align="center">
  基于 <strong>Rust + Tauri 2</strong> 与 <strong>Vue 3 + TypeScript</strong> 构建
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="License: MIT" /></a>
</p>

---

## 目录

- [应用截图](#应用截图)
- [核心特性](#核心特性)
- [平台支持与权限](#平台支持与权限)
- [默认快捷键](#默认快捷键)
- [项目结构](#项目结构)
- [开发与构建](#开发与构建)
- [测试与验收](#测试与验收)
- [相关文档](#相关文档)
- [开源协议与第三方声明](#开源协议与第三方声明)

---

## 应用截图

以下为当前前端界面的预览截图，使用示例图片和配置。点击图片可查看原图；桌面窗口样式会随平台和主题有所不同。

<table>
  <tr>
    <th width="50%">截图工作台</th>
    <th width="50%">图片标注</th>
  </tr>
  <tr>
    <td><a href="docs/screenshots/workbench.png"><img src="docs/screenshots/workbench.png" alt="bShot 浅色截图工作台，包含截图、贴图、录屏和常用工具入口" width="480" /></a></td>
    <td><a href="docs/screenshots/annotation.png"><img src="docs/screenshots/annotation.png" alt="bShot 图片标注界面，展示箭头、矩形、文字和荧光笔标注" width="480" /></a></td>
  </tr>
  <tr>
    <th>快捷键与动作</th>
    <th>深色主题与通用设置</th>
  </tr>
  <tr>
    <td><a href="docs/screenshots/shortcuts.png"><img src="docs/screenshots/shortcuts.png" alt="bShot 快捷键设置界面，支持搜索动作、自定义按键和应用常用预设" width="480" /></a></td>
    <td><a href="docs/screenshots/settings-dark.png"><img src="docs/screenshots/settings-dark.png" alt="bShot 深色通用设置界面，展示主题选择、启动选项和贴图恢复设置" width="480" /></a></td>
  </tr>
</table>

---

## 核心特性

### 截图与标注
- **智能选区**：支持窗口与控件自动吸附、跨显示器框选、`Tab` 切换窗口/元素检测、像素级放大镜。
- **丰富标注**：几何图形、铅笔、箭头、折线、文字、序号、马赛克、荧光笔、聚光灯、橡皮擦、撤销/重做。
- **图片水印**：支持斜向平铺与 7 种固定位置、多行文字与时间变量、透明度/字号/间距/字体/颜色与自动对比色描边，支持实时预览及截图时自动添加（详见 [水印功能说明](docs/watermark.md)）。
- **外观与刷新**：支持选区圆角（透明背景）、外扩边框（0–8 px，默认无边框）以及按住 `F5` 查看实时桌面并刷新底图。

### 桌面贴图与划词
- **自由贴图**：支持置顶、移动（`Alt + 拖动`）、缩放、旋转、二次标注、PNG/JPEG 导出与关闭全部贴图。
- **窗口阴影**：选中时呈现蓝色光晕、未选中时呈现柔和白色阴影；支持 `Y` 快速开关以及独立调节大小（1–30 px）、强度和选中颜色，且不污染复制或导出的原图（详见 [贴图阴影分析与实现](docs/pin-shadow.md)）。
- **贴图划词**：内置离线 OCR 自动在后台识别贴图文字，支持文本拖选复制、全选、荧光笔、波浪线、直线与删除线标记。

### 长截图
- 支持横向与纵向逐像素拼接。
- 支持手动滚动与自动滚动、实时预览以及首尾裁剪，拼接完成后可直接继续标注或贴图。

### 屏幕录制
- **灵活录制**：支持 5 / 16 / 24 / 30 / 60 FPS、延迟开始、暂停/继续与区域框选录制（选区后按 `G` 进入）。
- **录制中实时标注**：提供紧凑浮动操作栏，支持在准备、录制或暂停期间绘制图形、箭头、文字、荧光笔、聚光灯并支持穿透操作桌面。
- **系统音频**：默认录制系统输出音频，暂停同步，支持回放静音、剪辑与变速保音调处理（MP4 导出为 48 kHz 立体声 AAC）。
- **后期与导出**：支持时间轴首尾裁剪、0.2×–2× 倍速、键鼠效果开关与调整，导出 **MP4 (H.264)**、**GIF** 与 **WebP**；内嵌按需精简编译的 FFmpeg 编码器，无需单独安装。

### 离线 OCR 与在线翻译插件
- **内置离线 OCR**：内置 PaddleOCR（PP-OCRv5）引擎与模型，开箱即用、离线识别，支持自定义识别尺寸与线程数；同时提供插件协议，支持安装与卸载外部 OCR 插件（详见 [OCR 插件说明](docs/ocr-plugins.md)）。
- **在线翻译插件**：内置在线翻译插件（聚合 Google、百度、有道），支持编辑栏与贴图划词直接翻译、系统代理与本机凭据加密保存，并支持扩展第三方翻译插件（详见 [翻译插件说明](docs/translation-plugins.md)）。

### 历史记录与效率工具
- **可编辑历史**：同时保存原图与标注文档，随时重新编辑或再次贴图；支持收藏、条数与容量上限管理。
- **便捷入口**：支持剪贴板贴图、剪贴板图片编辑、恢复最近贴图、文件导入、屏幕取色、系统托盘驻留、单实例激活以及浅色 / 深色 / 跟随系统主题。

---

## 平台支持与权限

| 平台 | 架构 | 状态 | 运行要求 |
| --- | --- | --- | --- |
| **Windows** | x64 | 主力支持 | 需要 Microsoft Edge WebView2 Runtime（Windows 10/11 通常已预装），无需 Node.js / Python / Rust |
| **macOS** | macOS 14+ (Intel / Apple Silicon) | 适配中 | 截图、标注、贴图、OCR、长截图、录屏等能力已接入；正式签名、公证及部分多屏/ARM64 实机验收仍在进行（详见 [macOS 适配进度](docs/macos-adaptation-plan.md)） |

### macOS 系统权限说明
- **屏幕录制**用于截图、取色和录屏。首次使用时按系统提示授权。如果未允许，点击工作台上的「打开屏幕录制设置」，为当前使用的 bShot 开启权限，再按系统提示重启应用。
- **辅助功能**：自动滚动长截图与窗口控件检测需要；普通手动截图无需该权限。
- **输入监控**：仅在开启录屏按键记录时需要。
- **麦克风**仅在用户主动开启麦克风采集时请求。「通用设置」会显示当前授权状态。

> 可在应用「通用设置」中直接跳转至对应系统权限页面。

---

## 默认快捷键

### 全局快捷键

| 操作 | Windows 默认 | macOS 默认 |
| --- | --- | --- |
| 开始截图 | `Ctrl + Alt + A` | `Option + Command + A` |
| 截图并贴图 | `Ctrl + Alt + T` | `Option + Command + T` |
| 剪贴板贴图 | `Ctrl + Alt + V` | `Option + Command + V` |
| 关闭全部贴图 | `Ctrl + Alt + Shift + W` | 可在设置中自定义 |

- 在 **设置 → 快捷键 / 动作** 中可配置全部 10 个全局动作（支持搜索、直接录入、冲突检测、恢复默认），并提供一键应用常用预设（`Ctrl+1` 开始截图、`Ctrl+2` 剪贴板贴图、`Ctrl+3` 恢复最近贴图）。
- 在 **设置 → 内置快捷键** 中可按「截图 / 标注 / 贴图 / 长截图」分组自定义所有窗口内操作按键（如 `Shift+C` 识别并复制文本、`Shift+-` 水印、`G` 录屏、`Y` 开关贴图阴影、`1/2` 旋转贴图、`Space` 切换贴图编辑等）。

---

## 项目结构

```text
bShot/
├── src/                        # 前端界面与交互逻辑（Vue 3 + TypeScript + Vite）
├── src-tauri/                  # 桌面主程序与系统原生能力（Rust + Tauri 2）
│   └── resources/              # 内嵌资源与第三方许可（FFmpeg 等）
├── crates/
│   ├── ocr-plugin-api/         # OCR 插件通信协议与公共类型
│   └── translation-plugin-api/ # 翻译插件通信协议与公共类型
├── plugins/
│   ├── paddle-ocr/             # 内置离线 PaddleOCR 插件（PP-OCRv5）
│   └── translation/            # 内置在线翻译插件（Google / 百度 / 有道）
├── vendor/                     # 本地维护的上游补丁依赖（wry、tauri-runtime-wry、ocr-rs）
├── scripts/                    # 构建脚本、资源打包脚本与桌面端自动化验收脚本
├── tests/                      # 前端与核心算法单元测试
├── docs/                       # 功能设计、插件规范、包体优化与平台验收文档
└── licenses/                   # 第三方依赖许可证文本
```

---

## 开发与构建

### 环境依赖

- **通用**：Node.js 24+、pnpm 11、Rust stable（1.90+）
- **Windows**：Visual Studio Build Tools（MSVC C++ 构建工具 + Windows SDK）、LLVM / `libclang`（用于编译内置 OCR 插件，设置环境变量 `LIBCLANG_PATH` 指向包含 `libclang.dll` 的目录，或放置于 `artifacts/build-tools/clang/`）
- **macOS**：Xcode Command Line Tools

### 安装与运行

```bash
# 安装前端依赖
pnpm install --frozen-lockfile

# 启动桌面开发环境（自动准备录屏与内置插件资源）
pnpm desktop

# 仅运行前端类型检查与打包（不下载原生资源）
pnpm build
```

### 构建桌面程序

```bash
# 构建 Release 优化版本（默认）
# Windows 输出：debug-review/debug-test.exe
# macOS 输出：debug-review/debug-test.app
pnpm desktop:build

# 构建 Debug 版本（保留调试符号、缩短增量编译时间）
pnpm desktop:build --debug

# 构建带自动化验收接口的测试版本
pnpm desktop:build -- --review
```

### 构建和发布 Windows 正式安装包

```bash
# 显式指定发布仓库；Fork 请替换为自己的 owner/repo
pnpm release:build --repo baofm/bShot
```

安装包输出为 `artifacts/release/bShot_<版本号>_x64-setup.exe`，同目录包含 `SHA256SUMS.txt`、构建日志和制品信息。用户无需安装 Node.js、Rust、Python 或 FFmpeg；缺少 WebView2 时，安装程序会联网下载其运行时。

发布前完成测试，将中文发行说明保存到 `docs/releases/<版本号>.md`，提交并推送代码及 `v<版本号>` 标签，然后运行：

```bash
# 使用默认中文发行说明，上传安装包、更新签名、清单和校验文件
pnpm release:publish --repo baofm/bShot

# 也可显式指定发行说明
pnpm release:publish --repo baofm/bShot --notes docs/releases/0.1.2.md
```

构建与发布均要求显式传入 `--repo owner/repo`，不传参数会停止，不从登录账号、`GH_REPO` 或 remote 自动选择目标。默认核对 `origin` 的全部拉取和推送地址；如使用其他 remote，可在两条命令中添加 `--remote fork`。地址必须指向指定的 GitHub 仓库。

Fork 发布前，请将 `src-tauri/tauri.conf.json` 中的应用标识、公钥改为自己的配置，并将更新地址改为 `https://github.com/<owner>/<repo>/releases/latest/download/latest.json`，使用自己的配套签名私钥。脚本会检查更新地址与目标仓库一致；构建记录绑定仓库、应用标识、更新地址和公钥，换仓库或配置后必须重新构建，旧版缺少这些字段的构建记录也需重新生成。

发布脚本要求 GitHub CLI 已登录、工作区已提交且本地及目标仓库的版本标签均指向当前提交。脚本不会自动提交、推送或创建标签。Windows 安装包当前未配置代码签名。

应用内更新位于「关于 bShot → 应用更新」。正式构建使用更新签名私钥生成 `.sig` 和 `latest.json`，发布时一并上传；密钥备份、发布配置及测试方式见 [应用内更新](docs/app-updates.md)。0.1.0 用户需要先手动安装 0.1.1 或更新版本。

### 单独构建原生组件

```bash
# 单独构建内置 PaddleOCR 插件及 Brotli 压缩资源
pnpm ocr:build

# 单独构建内置在线翻译插件及压缩资源
pnpm translation:build

# 强制重新编译精简版 FFmpeg 9.1
pnpm ffmpeg:build --rebuild
```

> **构建说明**：
> - 首次桌面构建会自动下载并校验固定哈希的精简 FFmpeg 源码与工具链、MNN 制品并缓存至 `artifacts/`；内嵌资源采用 Brotli 无损压缩，首次运行时自动解压并校验 SHA-256。
> - 主程序 Release 默认启用全量 LTO（`lto = "fat"`）与符号裁剪以控制包体，详见 [包体优化说明](docs/package-size.md)。
> - macOS Apple Silicon 构建请在对应架构设备上使用 `--target aarch64-apple-darwin`（当前不支持 FFmpeg 跨架构编译）。

### 数据目录

- **正式运行**：Windows 默认位于 `%APPDATA%\dev.baofm.bshot`。
- **本地构建测试版**：Windows 默认位于 `%APPDATA%\bshot-review`，macOS 位于应用数据目录下的 `bshot-review`。
- **自定义隔离目录**：可通过环境变量 `BSHOT_DATA_DIR` 指定独立数据路径，便于开发调试与回归测试。

---

## 测试与验收

### 单元测试

```bash
# 前端类型检查与 Node 单元测试
pnpm check
pnpm test

# Rust 工作区单元测试（主程序测试前需先准备内置插件与录屏资源）
cargo test --locked -p bshot -p bshot-ocr-plugin-api -p bshot-translation-plugin-api -p bshot-translation
```

### 桌面端自动化验收

项目提供完整的真实桌面回归脚本（运行于空闲桌面环境，自动使用隔离数据目录并恢复剪贴板，日志与截图输出至 `artifacts/`）：

```bash
# Windows 常用验收项
pnpm verify:desktop            # 截图、标注、历史与内置 OCR 回归
pnpm verify:advanced           # 长截图拼接与高级交互
pnpm verify:lifecycle          # 全局快捷键、托盘、单实例与重启恢复
pnpm verify:settings           # 设置页与快捷键配置
pnpm verify:pin-capture        # 截图并贴图与关闭全部贴图
pnpm verify:pin-shadow         # 贴图窗口阴影与参数调节
pnpm verify:recording          # 录屏与导出流程
pnpm verify:ocr-plugins        # 内置/外部 OCR 插件全生命周期
pnpm verify:translation-plugins # 翻译插件验证
pnpm verify:ffmpeg             # 精简 FFmpeg 编码能力检查

# macOS 验收
pnpm verify:macos
node scripts/verify-macos.mjs --plugins-only                    # 不采集屏幕，包含联网插件检查
node scripts/verify-macos.mjs --plugins-only --offline-plugins  # 跳过在线模型下载及翻译
node scripts/verify-macos.mjs --require-native-input            # 完整验收，要求通过原生鼠标拖选
```

---

## 相关文档

- [OCR 插件说明](docs/ocr-plugins.md)
- [翻译插件说明](docs/translation-plugins.md)
- [贴图阴影分析与实现](docs/pin-shadow.md)
- [水印功能说明](docs/watermark.md)
- [包体优化说明](docs/package-size.md)
- [macOS 适配进度](docs/macos-adaptation-plan.md)
- [macOS 实机验收记录](docs/macos-acceptance.md)
- [性能与代码优化评审](docs/optimization-review.md)

---

## 开源协议与第三方声明

本项目源代码采用 [MIT License](LICENSE) 开源，允许自由 Fork、修改、分发及用于商业用途，只需保留原始版权声明与许可文本。

本项目同时使用并封装了多项开源组件与模型，各第三方组件仍遵循其原有开源协议（特别是随应用分发的 FFmpeg / x264 等编解码器在二次分发或商用时请注意遵守对应许可条款），相关许可证、来源说明与本地补丁均保留在仓库内：

- **前端与桌面框架**：Tauri 2、[wry](vendor/wry/UPSTREAM.md)、[tauri-runtime-wry](vendor/tauri-runtime-wry/UPSTREAM.md)、Vue 3、Vite、Lucide
- **离线 OCR**：PaddleOCR（PP-OCRv5 模型，见 `plugins/paddle-ocr/models/LICENSE` 与 `NOTICE.txt`）、MNN、[ocr-rs](vendor/ocr-rs)
- **录屏编码**：FFmpeg 9.1（按需裁剪构建，见 `src-tauri/resources/ffmpeg/LICENSE.txt`、`NOTICE.txt` 与 `THIRD_PARTY_LICENSES.txt`）、x264、libwebp
- **其他 Rust 依赖声明**：详见 [licenses/](licenses/) 目录
