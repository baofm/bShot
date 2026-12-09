# bShot 项目全面优化与改进建议

> 审查日期：2026-12-08
>
> 审查基线：`main` 分支（最新提交 `e792cc9`）
>
> 审查范围：前端 `src/`、Rust 后端 `src-tauri/`、插件与共享 crate（`plugins/`、`crates/`、`vendor/`）、测试与验收脚本（`tests/`、`scripts/`）及构建发布配置。

---

## 一、项目现状与基线评估

### 1.1 代码规模与实测基线

| 维度 | 实测结果 |
| --- | --- |
| 源码规模 | 219 个核心源码/脚本文件（不含 `target/`、`node_modules/`、`dist/`），约 **33,364 行** |
| 前端类型检查 | `pnpm check`（`vue-tsc --noEmit`）通过，**0 错误**；源码中零 `any`、零 `@ts-ignore` |
| 前端单元测试 | `pnpm test`（`node --test tests/*.test.mjs`）**48 / 48 通过**（耗时 ~0.63s） |
| Rust 单元测试 | `cargo test --lib` **106 通过 / 0 失败 / 1 忽略** |
| Rust 静态检查 | `cargo clippy --all-targets -- -W clippy::all` 检出 **37 个库代码警告 + 5 个测试警告** |
| 前端产物拆分 | 按窗口类型动态 `import()` 懒加载，主入口 `index.js` 仅 **36.9 KB** |
| CI/CD 流水线 | 无 `.github/workflows/`，尚无自动化门禁 |

### 1.2 现有工程亮点

- **前端打包与窗口隔离良好**：`src/main.ts` 按 `?window=` 参数动态加载各窗口视图，首屏资源精简，类型约束严格（零 `any`）。
- **核心算法与边界测试扎实**：撤销栈、框选几何、控件悬停检测、水印、长截图拼接、录屏回放缓存与 WebView2 延迟内存回收均有针对性单元测试与桌面验收脚本。
- **包体积与内存意识明确**：已建立 `scripts/measure-package-size.mjs` 体积度量工具和主窗口 WebView2 延迟回收机制。

---

## 二、改进项优先级总览

| 优先级 | 编号 | 改进项 | 所属领域 | 预期收益 | 改造复杂度 |
| :---: | :---: | --- | --- | --- | :---: |
| **P0** | 1 | 移除正式版默认开启的 `tauri/devtools` 特性 | 安全 / 发布 | 收敛生产攻击面、略减包体 | 低 |
| **P0** | 2 | 治理 190+ 处生产路径 `.lock().unwrap()` 及未检查 `Option::unwrap()` | 稳定性 / 并发 | 消除锁中毒级联崩溃与 `Drop` 双重 panic | 中 |
| **P0** | 3 | 异步化阻塞磁盘 I/O 与锁竞争的同步 `#[tauri::command]` | 性能 / 响应性 | 消除主线程卡顿与启动期主线程阻塞 | 中 |
| **P0** | 4 | 消除 Paddle 模型重复全文件 SHA-256 哈希与锁内 I/O | 性能 / 内存 | 降低 OCR 触发与模型管理延迟与内存峰值 | 低 |
| **P1** | 5 | 引入统一代码格式化与 Lint 门禁（Prettier/ESLint/rustfmt/clippy） | 工程化 / 可读性 | 解决单行长达 4,600+ 字符问题，清零 42 项 clippy 警告 | 低 |
| **P1** | 6 | 拆分 Rust 巨型模块并抽离 OCR / 翻译共享插件宿主层 | 架构 / 可维护性 | 消除 ~1,000 行级重复代码，降低维护与扩展成本 | 高 |
| **P1** | 7 | 统一后端错误类型（废弃 `storage::Result<String>` 双轨制） | 架构 / 健壮性 | 保留机器可读错误码，消除大量 `.map_err` 样板 | 中 |
| **P1** | 8 | 优化前端 IPC 封装层与贴图窗口初始化 6 次串行 IPC | 性能 / 类型安全 | 缩短贴图首帧耗时，建立前后端契约单一真相源 | 中 |
| **P1** | 9 | 拆分前端巨型组件并修复异步事件监听卸载竞态 | 前端架构 / 稳定性 | 降低 `AnnotationEditor` / `ImagePreview` 复杂度，防止监听泄漏 | 中 |
| **P1** | 10 | 建立统一 Cargo Workspace 并梳理 `vendor/` 补丁追踪 | 构建 / 工程化 | 消除 4 套重复 `target/` 缓存，统一依赖版本 | 中 |
| **P1** | 11 | 抽离 35 个 `verify-*.mjs` 公共测试脚手架并补齐 CI/CD | 测试 / 工程化 | 削减数千行重复脚本，建立 PR/提交自动质量门禁 | 中 |
| **P2** | 12 | 优化大图像 IPC 零拷贝传输与缩略图惰性生成 | 性能 / 内存 | 减少高分屏截图/贴图的 32 MiB 级同步内存拷贝 | 中 |
| **P2** | 13 | 修复插件取消路径漏锁、20ms 忙轮询与录屏崩溃临时文件残留 | 稳定性 / 资源清理 | 降低 CPU 空转，避免 `%TEMP%` 长期堆积数百 MB 残留 | 低 |
| **P2** | 14 | 统一配置与文档细节（`pnpm`、Capabilities、跨平台错误文案、README 同步） | 规范 / 文档 | 消除构建工具链与文档漂移 | 低 |

---

## 三、分维度详细优化建议

### 3.1 安全与发布卫生

#### 1. 【P0】Release 构建无条件启用了 `tauri/devtools`
- **位置**：[src-tauri/Cargo.toml](../src-tauri/Cargo.toml#L22)
- **现状与问题**：`tauri` 依赖的 `features` 数组中直接包含了 `"devtools"`，未使用 feature gate 或开发配置隔离。
- **影响**：正式发布包同样允许在主窗口及各类高权限设置窗口（如 `main`、`ocr-plugin-settings-*`）中打开 DevTools 并调用对应 capability 允许的 Tauri 命令，既增加本地攻击面，也增大可执行文件体积。
- **改进建议**：
  - 将 `"devtools"` 从默认 `tauri` features 中移除，改为可选 feature：`devtools = ["tauri/devtools"]`。
  - 仅在本地开发或 `desktop-review` 调试构建时按需开启。

#### 2. 【P2】Capabilities 声明风格不一致
- **位置**：`src-tauri/capabilities/recording.json`、`screen.json`、`screenshot-history.json`、`screenshot.json`
- **现状与问题**：上述 4 个文件省略了显式 `"local": true`（其余 11 个 capability 文件均有声明），且 `recording.json`、`screen.json` 使用 `"windows"` 字段而其余文件使用 `"webviews"`。
- **改进建议**：统一所有 capability 文件显式声明 `"local": true` 与 `"webviews"`，保持最小权限模型一致且易于审计。

---

### 3.2 稳定性与并发安全

#### 3. 【P0】生产路径存在 190+ 处 `.lock().unwrap()` 及未检查的 `Option::unwrap()`
- **位置**：分布于 28 个 Rust 源码文件共 190 处非测试锁调用，以及部分 `Option::unwrap()`：
  - [src-tauri/src/recording.rs](../src-tauri/src/recording.rs#L418-L436)（35 处锁 `unwrap`，且第 422、431 行存在 `d.clock.as_mut().unwrap()`）
  - [src-tauri/src/screen_selection.rs](../src-tauri/src/screen_selection.rs#L59)（28 处，包含 `ScrollStart::drop` 析构路径与第 487 行 `unwrap`）
  - [src-tauri/src/image_preview.rs](../src-tauri/src/image_preview.rs#L98)（22 处）
  - [src-tauri/src/commands.rs](../src-tauri/src/commands.rs#L51-L230)（11 处）
  - [src-tauri/src/screenshot/editor.rs](../src-tauri/src/screenshot/editor.rs#L251)（10 处，含 `OutputGuard::drop`）
  - [src-tauri/src/windows/main_memory.rs](../src-tauri/src/windows/main_memory.rs#L50)（4 处）
- **现状与问题**：`std::sync::Mutex` / `RwLock` 在任意持锁线程发生 panic 后会进入 poisoned 状态，后续任何 `.lock().unwrap()` 都会触发级联崩溃；若发生在 `Drop` 实现（如 `ScrollStart`、`OutputGuard`）中，更会导致进程直接 abort。
- **改进建议**：
  - 优先评估引入 `parking_lot::Mutex` / `RwLock`（无锁中毒语义、体积更小、性能更好），或封装统一辅助函数（如 `lock_recover` / `lock_or_err`）。
  - 将 `recording.rs:422, 431` 等生产命令中的 `Option::unwrap()` 替换为 `.ok_or("录制时钟未初始化")?`。

#### 4. 【P2】插件安装取消路径漏锁、20ms 忙轮询与 `TempDir` 移动细节
- **位置**：
  - 取消路径未加锁：[src-tauri/src/ocr_plugins.rs](../src-tauri/src/ocr_plugins.rs#L513)、[src-tauri/src/translation/plugins.rs](../src-tauri/src/translation/plugins.rs#L524)
  - 20ms 轮询：[src-tauri/src/translation/plugins.rs](../src-tauri/src/translation/plugins.rs#L437-L455)、[src-tauri/src/ocr_plugins.rs](../src-tauri/src/ocr_plugins.rs#L315-L336)
  - `TempDir` 移动后未消费：[src-tauri/src/ocr_plugins.rs](../src-tauri/src/ocr_plugins.rs#L263)、[src-tauri/src/translation/plugins.rs](../src-tauri/src/translation/plugins.rs#L353)
- **现状与问题**：
  - 用户在目录选择框点取消时，直接执行 `store()?.info()` 而未经过 `MUTATION` 锁和 `spawn_blocking`，可能与并发修改交错。
  - 翻译插件执行期间启动了两个 20ms `tokio::time::sleep` 轮询循环检查代数变化和子进程状态。
  - `fs::rename(stage.path(), &destination)` 成功后未调用 `stage.keep()` / `into_path()`，导致 `Drop` 时尝试清理已移动路径。
- **改进建议**：
  - 取消路径放入 `spawn_blocking` 并获取 `MUTATION` 锁（或直接返回 `Option<SettingsInfo>` 由前端保持原状态）。
  - 使用 `tokio::sync::watch` / `Notify` 配合 `tokio::select!` + `child.wait().await` 替代 20ms 忙轮询。
  - `fs::rename` 成功后调用 `let _ = stage.keep();`。

#### 5. 【P2】录屏临时目录放在系统全局 `%TEMP%`，异常退出会产生数百 MB 残留
- **位置**：[src-tauri/src/recording.rs](../src-tauri/src/recording.rs#L144-L149)
- **现状与问题**：录屏会话的 JPEG 帧与 PCM 音频保存在操作系统全局临时目录的 `bshot-recording-*` 中。若进程崩溃或被强制结束，`TempDir::drop` 不会执行，残留目录永远不会被清理。
- **改进建议**：改存到应用自有 `<data_dir>/recording-tmp/` 目录，并在应用启动时异步扫描清理非活跃会话的陈旧目录。

#### 6. 【P1】前端异步事件监听存在卸载竞态风险
- **位置**：[src/ImagePreview.vue](../src/ImagePreview.vue#L372-L382)、[src/App.vue](../src/App.vue#L72-L74)、[src/plugins/TranslationWindow.vue](../src/plugins/TranslationWindow.vue#L59)
- **现状与问题**：`ImagePreview.vue` 第 365、371 行在 `await previewWindow.listen(...)` 后检查了 `disposed`，但第 372–382 行连续 6 个 `await previewWindow.listen(...)` 均未检查 `disposed`。若窗口在注册期间关闭，后续 resolve 的监听器将失去解绑机会。
- **改进建议**：封装一个通用的 `useTauriListeners()` 组合式函数，自动追踪组件卸载状态；若 `listen()` 在卸载后才 resolve，立即调用返回的 `unlisten()`。

---

### 3.3 性能与资源管理

#### 7. 【P0】同步 `#[tauri::command]` 与启动阶段在主线程执行重型磁盘 I/O 与锁竞争
- **位置**：
  - [src-tauri/src/commands.rs](../src-tauri/src/commands.rs#L169)（`save_settings`：持锁 + `sync_all()` 原子写入 + 写系统启动项 + 重新注册全局快捷键）
  - [src-tauri/src/ocr_plugins.rs](../src-tauri/src/ocr_plugins.rs#L474)（`get_ocr_plugins`）、[src-tauri/src/ocr_plugins/settings.rs](../src-tauri/src/ocr_plugins/settings.rs#L103)、[src-tauri/src/translation.rs](../src-tauri/src/translation.rs#L127)、[src-tauri/src/translation/plugins/settings.rs](../src-tauri/src/translation/plugins/settings.rs#L74)
  - [src-tauri/src/lib.rs](../src-tauri/src/lib.rs#L139-L140)（`setup()` 同步执行内置 OCR 和翻译插件初始化，每次启动均对内嵌二进制与模型文件进行全量读取 + SHA-256 校验，首次/升级时还在主线程执行 Brotli 解压）
- **影响**：Tauri 同步命令运行在主/UI 线程上，当 `MUTATION` 锁被后台安装/模型下载持有，或杀毒软件扫描大文件时，会导致所有窗口界面假死；启动阶段的全量哈希也会拉长冷启动耗时。
- **改进建议**：
  - 将上述 I/O 与持锁命令改为 `async fn` 并使用 `tauri::async_runtime::spawn_blocking`。
  - 启动初始化阶段将内置插件校验/解压移至后台任务，或基于文件大小 + mtime + 版本标记做快速路径校验（仅在校验失败或首次执行时触发完整哈希与修复）。

#### 8. 【P0】Paddle 模型管理重复全文件 SHA-256 哈希、持锁 I/O 与整文件内存缓冲
- **位置**：
  - [src-tauri/src/ocr_plugins/models.rs](../src-tauri/src/ocr_plugins/models.rs#L129-L131)：`status()` 对同一模型连续调用两次 `installed(&root, model)`，每次都把数 MB 模型文件读入内存计算 SHA-256。
  - [src-tauri/src/ocr_plugins.rs](../src-tauri/src/ocr_plugins.rs#L438-L440)：**每次 OCR 识别**时，`models::validate_settings()` 调用 `active_models()` 对所有启用模型做全量哈希，紧接着第 440 行又立即调用一次 `models::active_models()`。
  - [src-tauri/src/ocr_plugins/models.rs](../src-tauri/src/ocr_plugins/models.rs#L336-L356)：`remove_model()` 在持有 `DOWNLOAD.lock()` 期间执行文件删除、读取配置、全盘哈希与写配置。
  - [src-tauri/src/ocr_plugins/models.rs](../src-tauri/src/ocr_plugins/models.rs#L167-L182)：`download_files()` 将所有下载的模型字节完整缓存在 `Vec<Vec<u8>>` 内存中后再落盘。
- **改进建议**：
  - `status()` 中缓存 `let is_installed = installed(&root, model);` 复用结果。
  - 让 `validate_settings()` 直接返回校验后的模型路径列表，避免 `ocr_plugins.rs:438-440` 重复哈希。
  - `remove_model()` 中仅在状态检查/标记阶段持有 `DOWNLOAD` 锁，磁盘 I/O 前释放锁。
  - 下载模型时流式写入 `NamedTempFile` 并同步增量更新 `Sha256::new()`，校验通过后原子替换，消除大内存峰值。

#### 9. 【P1】贴图窗口初始化存在 6 次串行 IPC 往返
- **位置**：[src/ImagePreview.vue](../src/ImagePreview.vue#L385-L393)
- **现状与问题**：每打开一张贴图窗口，前端依次 `await` 6 个独立 IPC 调用（`ocr-settings` → `get_image_preview` → `shadow-settings` → `window-state` → `pin_opacity` → `read_image_preview`），最后再发 `ready`。
- **改进建议**：将元数据、阴影配置、窗口状态、透明度、自动 OCR 开关合并进单一 `get_image_preview` 初始化快照返回（或至少与图像读取 `Promise.all` 并行），减少首帧等待延迟。

#### 10. 【P2】大图像 IPC 同步拷贝与 `CapturedImage` 急切生成缩略图/Base64
- **位置**：
  - [src-tauri/src/image_preview.rs](../src-tauri/src/image_preview.rs#L713-L720)、[src-tauri/src/screenshot/editor.rs](../src-tauri/src/screenshot/editor.rs#L209-L213)（同步命令克隆最高 32 MiB 的 PNG `Vec<u8>`）
  - [src-tauri/src/capture_image.rs](../src-tauri/src/capture_image.rs#L106-L111)（每次截图/加载 PNG 均急切生成 240×160 历史缩略图 + 128×128 Base64 缩略图，即便仅用于复制剪贴板或 OCR）
  - [src-tauri/src/screenshot/collage.rs](../src-tauri/src/screenshot/collage.rs#L106)（最多 20 张拼图缩略图以 Base64 内嵌在 JSON 中传输）
- **改进建议**：
  - 将大图像读取改为 `async` 或通过自定义协议直接返回不可变 `Arc<Vec<u8>>` 切片，避免大块内存拷贝。
  - 将 `history_thumbnail` 与 Base64 `summary.thumbnail` 改为惰性计算（仅在写入历史或展示摘要时生成）。

---

### 3.4 架构与代码可维护性

#### 11. 【P1】Rust 巨型模块与 OCR / 翻译插件系统高度重复
- **位置**：
  - 巨型单文件：
    - [src-tauri/src/screen_selection.rs](../src-tauri/src/screen_selection.rs)（**1,145 行**）：混杂遮罩生命周期、冻结截图、控件吸附、长截图编排、取色与录屏切换。
    - [src-tauri/src/image_preview.rs](../src-tauri/src/image_preview.rs)（**1,070 行**）：混杂贴图窗口生命周期、缩放旋转数学、工具栏定位、剪贴板/保存动作与命令分发。
    - [src-tauri/src/recording.rs](../src-tauri/src/recording.rs)（**889 行**）：混杂窗口预热、采集循环、回放导出及 115 行 macOS `desktop-review` 测试驱动（第 778–892 行）。
    - [src-tauri/src/screenshot/editor.rs](../src-tauri/src/screenshot/editor.rs)（**772 行**）。
  - 重复插件基础设施：
    - [src-tauri/src/ocr_plugins.rs](../src-tauri/src/ocr_plugins.rs)（540 行）与 [src-tauri/src/translation/plugins.rs](../src-tauri/src/translation/plugins.rs)（592 行）高度重复了清单校验、`Store` 增删查、安装卸载与原子替换逻辑。
    - `ocr_plugins/builtin.rs` 与 `translation/plugins/builtin.rs`、`ocr_plugins/settings.rs` 与 `translation/plugins/settings.rs` 同样存在成片复制粘贴逻辑。
- **改进建议**：
  - 在 `src-tauri/src/` 中抽离通用的 `plugin_host`（泛型化插件类型、清单校验钩子、内置资源 Brotli 解压校验与设置窗口协议构造），消除两套插件基础设施的维护分裂。
  - 将 `screen_selection.rs`、`image_preview.rs` 按职责拆分为子模块；将 `recording.rs:778-892` 移至 `macos_review/`。

#### 12. 【P1】后端错误类型双轨制（`crate::error::Error` vs `storage::Result<String>`）
- **位置**：[src-tauri/src/error.rs](../src-tauri/src/error.rs#L1-L55)、[src-tauri/src/storage.rs](../src-tauri/src/storage.rs#L2)
- **现状与问题**：项目同时存在结构化错误 `crate::error::Result<T>`（含 `{ code, message }`）与纯字符串 `storage::Result<T> = Result<T, String>`，且 `crate::error::Error` 未实现 `std::error::Error`。模块间频繁进行 `.map_err(|e| e.message)` 转换，导致错误码丢失。
- **改进建议**：为 `crate::error::Error` 实现 `std::error::Error`（或引入轻量错误宏），全仓库统一使用单一 `Result<T>`，移除 `storage::Result<T>`。

#### 13. 【P1】前端巨型组件与裸 `invoke()` 调用高度分散
- **位置**：
  - [src/screenshot/AnnotationEditor.vue](../src/screenshot/AnnotationEditor.vue)（**787 行**，15 个 props，集中了承载画布绘制、手势状态机、文字编辑、水印编辑、马赛克笔刷、多边形/折线、快捷键和工具栏同步）
  - [src/ImagePreview.vue](../src/ImagePreview.vue)（**422 行**，单文件包含 **29 处**裸 `invoke` 调用）
  - [src/FrozenSelection.vue](../src/FrozenSelection.vue)（**349 行**，11 处 `invoke`）
  - 全局共 **32 个前端文件**直接硬编码调用 `invoke('command_name', ...)`（累计 129+ 处）。
- **改进建议**：
  - 按功能域在 `src/api/` 下建立强类型 IPC 封装模块（如 `capture.ts`、`pin.ts`、`settings.ts`、`recording.ts`、`plugins.ts`），后续可进一步评估引入 `tauri-specta` 自动同步前后端类型。
  - 将 `AnnotationEditor.vue` 中的水印编辑（`useWatermark`）、文字编辑（`useTextEditor`）、画布手势状态机（`useAnnotationGesture`）拆分为独立 composables，降低单文件心智负担。

---

### 3.5 工程化、代码风格与质量门禁

#### 14. 【P1】缺乏统一代码格式化与 Lint 规范，多文件出现数千字符超长单行
- **位置**：
  - 前端超长单行（实测单行字符数）：
    - [src/recording/Recorder.vue](../src/recording/Recorder.vue)：单行最长 **4,642 字符**
    - [src/components/ShortcutSettings.vue](../src/components/ShortcutSettings.vue)：单行最长 **3,546 字符**
    - [src/components/SettingsPanel.vue](../src/components/SettingsPanel.vue)：单行最长 **2,196 字符**
    - [src/screenshot/AnnotationToolbar.vue](../src/screenshot/AnnotationToolbar.vue)：单行最长 **1,576 字符**
    - [src/ScreenshotHistory.vue](../src/ScreenshotHistory.vue)：单行最长 **1,444 字符**
    - [src/App.vue](../src/App.vue#L137)：单行最长 **1,259 字符**
  - Rust 未格式化紧凑语句与 Clippy 警告：
    - `cargo clippy --all-targets -- -W clippy::all` 报出 **37 个库警告 + 5 个测试警告**，包括：
      - 可疑格式 `value.enabled=!value.enabled;`（[src-tauri/src/image_preview.rs](../src-tauri/src/image_preview.rs#L786)）
      - 测试代码未检查读取字节数 `unused_io_amount`（[src-tauri/src/ocr_plugins/models.rs](../src-tauri/src/ocr_plugins/models.rs#L487) 与第 543 行）
      - `items_after_test_module`（[src-tauri/src/recording/encoder.rs](../src-tauri/src/recording/encoder.rs#L61)）
      - 3 处未使用变量（`menu`、`window`、`screen`）、多处 `needless_borrow`、`collapsible_if`、`manual_range_contains` 等。
- **影响**：极长的压缩单行会严重破坏 `git diff` 可读性，增加多人协作或分支合并冲突成本，也不利于断点调试与静态分析定位。
- **改进建议**：
  - 前端引入 Biome 或 Prettier + ESLint（配合 `eslint-plugin-vue`），配置 `pnpm format` / `pnpm lint` 脚本。
  - Rust 侧添加 `rustfmt.toml`，先执行一次独立格式化提交（`cargo fmt`）并清理全部 42 项 clippy 警告（32 项可直接通过 `cargo clippy --fix` 自动修复），随后在 CI 中强制 `cargo fmt --check` 与 `cargo clippy -- -D warnings`。

#### 15. 【P1】缺少统一 Cargo Workspace 且 `vendor/` 维护成本高
- **位置**：`src-tauri/`、`crates/ocr-plugin-api/`、`crates/translation-plugin-api/`、`plugins/paddle-ocr/`、`plugins/translation/`、`vendor/wry/`、`vendor/tauri-runtime-wry/`
- **现状与问题**：
  - 5 个 Rust 包各自维护独立的 `Cargo.lock` 与 `target/` 目录（共 4 套 `target/` 缓存），`serde`、`tokio`、`reqwest`、`image`、`sha2` 等公共依赖被重复编译和缓存，磁盘占用大、全量构建慢，且存在版本漂移风险。
  - `src-tauri/Cargo.toml` 通过 `[patch.crates-io]` 引用了全量 vendored 的 `vendor/wry` 和 `vendor/tauri-runtime-wry`，并将 `tauri` 锁死在 `=2.12.5`，后续跟进 Tauri/Wry 安全更新与上游修复阻力大。
- **改进建议**：
  - 在仓库根目录创建统一 `Cargo.toml` Workspace，共享 `Cargo.lock`、`target/` 与 `[workspace.dependencies]`（`plugins/paddle-ocr` 在 Windows 的 `+crt-static` 构建仍可通过 `--target` 正常隔离）。
  - 为 `vendor/wry` 和 `vendor/tauri-runtime-wry` 补充类似 `vendor/ocr-rs/UPSTREAM.md` 的上游基线与补丁清单（或以 `.patch` 文件记录改动），并持续追踪向上游合入以尽早退役 vendor fork。

#### 16. 【P1】35 个桌面验收脚本样板高度重复，且缺乏 CI/CD 与前端组件测试
- **位置**：`scripts/verify-*.mjs`（35 个文件共 **5,836 行**）、`tests/`（13 个纯算法测试文件）
- **现状与问题**：
  - 35 个 `verify-*.mjs` 中，31 个重复了 `build.json` 读取与 SHA-256 校验，32 个重复了 WebView2 环境变量组装，30 个重复了进程启停、报告输出和清理逻辑。
  - 仓库根目录无 `.github/workflows/`，所有类型检查、单元测试、Clippy 与双平台构建均依赖人工本地执行。
  - `tests/` 覆盖了纯算法逻辑，但缺少 Vue 组件交互测试与前端 IPC 契约测试。
- **改进建议**：
  - 抽离 `scripts/lib/review-harness.mjs`，统一封装构建产物校验、隔离数据目录、应用生命周期、WebView2 附着与报告生成，预计可精简 40%+ 验收脚本代码。
  - 新增 `.github/workflows/ci.yml`，在 Windows / macOS runner 上自动运行 `pnpm check`、`pnpm test`、`cargo test --locked`、`cargo clippy -- -D warnings` 及格式化检查。
  - 视演进节奏引入轻量组件测试（如 Vitest + `@vue/test-utils`）覆盖关键设置页与弹窗状态机。

---

### 3.6 配置与文档一致性

#### 17. 【P2】包管理器配置不一致、过时错误提示与文档漂移
- **位置**：
  - [src-tauri/tauri.conf.json](../src-tauri/tauri.conf.json#L7-L9)：`beforeDevCommand` / `beforeBuildCommand` 调用 `npm run dev` / `npm run build`，与 [package.json](../package.json#L6) 声明的 `pnpm@11.22.0` 及 `pnpm-lock.yaml` 不一致。
  - [src-tauri/src/translation/secrets.rs](../src-tauri/src/translation/secrets.rs#L56)：默认分支报错仍提示 `"翻译密钥加密目前仅支持 Windows"`，而第 72–80 行已实现 macOS Keychain。
  - [src-tauri/src/plugin_package.rs](../src-tauri/src/plugin_package.rs#L55)：Windows 重解析点检查使用了魔数 `0x400`，建议提取命名常量 `FILE_ATTRIBUTE_REPARSE_POINT`。
  - [README.md](../README.md) 与 [docs/development-plan.md](../docs/development-plan.md) / [docs/macos-adaptation-plan.md](../docs/macos-adaptation-plan.md)：README 仍存在滞后描述（如录屏麦克风支持情况），且 `docs/releases/` 尚无正式发行说明模板；macOS 适配的真机验收（混合缩放、Apple Silicon、签名公证）与物理麦克风实录仍待收尾。
- **改进建议**：将 `tauri.conf.json` 中的 `npm run` 统一为 `pnpm`；修正过时文案与魔数；同步更新 `README.md` 并建立 `docs/releases/` 发行说明模板。

---

## 四、建议落地路线图

### 第一阶段：快速止血与门禁建立（1–2 天，低风险高收益）
1. 将 `tauri/devtools` 改为可选 feature，不在 Release 默认开启。
2. 修复 Paddle 模型重复哈希（`models.rs` / `ocr_plugins.rs`）与 `remove_model` 锁内 I/O，改为流式下载校验。
3. 清理 `cargo clippy` 全部 42 项警告，修复 `recording.rs:422, 431` 未检查 `unwrap()`、`tauri.conf.json` 的 `pnpm` 一致性及过时文案。
4. 引入 `rustfmt` + Prettier/Biome 做一次独立格式化提交，并上线基础 `.github/workflows/ci.yml`。

### 第二阶段：并发健壮性与性能升级（3–5 天）
1. 全局替换 190+ 处 `.lock().unwrap()`（引入 `parking_lot` 或统一无中毒锁封装）。
2. 将阻塞磁盘 I/O 的同步 `#[tauri::command]` 与启动期插件校验异步化，消除主线程卡顿。
3. 合并 `ImagePreview.vue` 初始化 6 次串行 IPC，封装前端 `useTauriListeners()` 解决卸载竞态，整理 `src/api/` 强类型 IPC 层。
4. 录屏临时目录迁入 `<data_dir>/recording-tmp/` 并增加启动清理。

### 第三阶段：架构解耦与工程升级（1–2 周）
1. 建立根目录统一 Cargo Workspace，收拢 4 套 `target/` 与重复依赖。
2. 抽离 `src-tauri/src/plugin_host` 消除 OCR/翻译插件重复代码，统一 `crate::error::Result<T>`。
3. 拆分 `screen_selection.rs`、`image_preview.rs` 与 `AnnotationEditor.vue`。
4. 抽离 `scripts/lib/review-harness.mjs` 重构 35 个验收脚本，完善 `vendor/` 补丁追踪文档。

### 第三阶段推进记录（2026-12-08）

本轮从第二阶段提交 `d804d5d` 继续，先审阅并保留工作区中已有的插件资源抽取、水印 composable、录屏验收拆分和验收脚手架草稿，再完成以下接入。

| 方向 | 本轮落地 |
| --- | --- |
| Cargo Workspace | 根目录统一 5 个自有包、共享依赖声明、锁文件及 `target/`；删除 3 份成员锁文件。构建、体积统计、CI 缓存同步新路径。OCR 保留显式 Windows 目标和静态 CRT，使用继承 Release 的 `ocr-release` profile 保持 thin LTO；其他 Release 保持 fat LTO。旧缓存不自动删除。 |
| 插件宿主 | `plugin_host/` 复用标识、平台、文件清单及设置页校验，配置读写、目录检查、插件发现、暂存安装、卸载文件清理、内置资源解包校验与安全 HTML 响应。OCR 能力校验、翻译窗口及密钥规则、进程执行和取消仍由各业务模块负责；翻译卸载通过回调保留密钥清理顺序。 |
| 错误类型 | 移除应用内 `storage::Result<T, String>` 和局部字符串错误别名，统一 `crate::error::Result<T>`，实现标准错误接口；移除取 `.message` 的跨模块转换。所有前端 `invoke` 经 `src/api/invoke.ts`，将 `{ code, message }` 转为保留错误码且可读的 `CommandError`。状态摘要和插件协议中的展示字符串保持原用途。 |
| Rust 模块拆分 | `screen_selection.rs` 从 1,171 行减至 507 行，抽出冻结画面与长截图编排；`image_preview.rs` 从 1,102 行减至 385 行，抽出图像命令、工具栏与几何计算；macOS 录屏验收归入 `recording/review.rs`。顺带清理拆分模块中第二阶段遗漏的多行锁 `unwrap()`。 |
| 标注编辑器 | 水印事务、预览、样式及偏好进入 `useWatermark.ts`；文字输入、排版、焦点和提交进入 `useTextEditor.ts`。取消水印不生成历史，应用为一步撤销，连续滑条预览合并撤销；文字编辑异步挂载后校验当前编辑对象。 |
| 验收脚本 | 35 个验收入口直接或间接复用 `review-harness.mjs` 的构建校验、隔离环境、报告或摘要工具。`verify-translation-plugins.mjs` 继续复用翻译套件；FFmpeg 和 macOS 保留各自执行方式。贴图关闭确认与自动 OCR 两套场景完整采用公共会话、夹具、启动/重启、连接关闭及报告流程。CDP 适配结构化命令错误，关闭连接时释放未完成请求。 |
| vendor 追踪 | 对 crates.io `wry 0.57.1`、`tauri-runtime-wry 2.12.3` 原始发布包逐文件比较，补齐 `UPSTREAM.md`、`UPSTREAM.json` 和 `bshot.patch`。Wry 发布包自身标记 dirty，明确以发布包 SHA-256 为可重现基线。未更改 vendor 功能源码。 |

验证记录：

- Windows：`pnpm build`、52 项 Node 测试通过；主程序 110 项 Rust 测试通过、1 项原有测试忽略，协议与翻译插件另 9 项通过。
- 普通构建及 `desktop-review` 的主程序、两个协议 crate、翻译插件 Clippy `-D warnings` 通过。OCR 通过专用脚本完成 Windows 静态 CRT 优化构建；其上游 C++ 编译仍报告原有警告，未声称整个 native 工具链零警告。
- 35 个验收入口及 2 个公共脚本语法检查通过。测试程序为 `debug-review/debug-test.exe`（Debug + desktop-review），构建记录在 `artifacts/debug-test/`；本轮检查日志在 `artifacts/phase3-*.log`，桌面报告保留在各验收场景的运行目录。
- 已完成 9 套桌面回归：贴图关闭确认、自动 OCR、水印与导出、OCR 插件管理和真实中英文识别、翻译插件（模拟服务、真实子进程）、屏幕选择与刷新、录屏（暂停/继续/回放、GIF/WebP/MP4 导出与取消）、完整标注与文字编辑、内置快捷键与长截图。快捷键验收补齐了第二张 OCR 贴图关闭确认步骤后重跑通过。

后续深化与验证边界：画布手势状态机和工具栏命令仍在 `AnnotationEditor.vue`，可继续按边界提取；除上述两套完整会话迁移外，其余验收场景仍自行维护原生夹具及启动/退出时序。本轮未运行全部 35 套桌面验收，未执行 macOS 构建或真机验证，也未进行性能基准或正式发布。
