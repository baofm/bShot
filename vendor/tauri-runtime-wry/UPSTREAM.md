# tauri-runtime-wry 上游与补丁追踪

基线为 crates.io `tauri-runtime-wry 2.12.3` 发布包，Git 提交为 `993038c49185307dfc895ab7657d77ca0d5ed7c7`，上游仓库路径为 `crates/tauri-runtime-wry`。

2026-12-08 已逐文件比对原始发布包（文本比较忽略 CRLF/LF 差异）。下载地址、压缩包 SHA-256、原始文件摘要及差异清单见 `UPSTREAM.json`；完整差异见 `bshot.patch`。`.cargo-ok` 是本地 Cargo 缓存标记。

- `src/lib.rs`：Windows 设置窗口图标时同步任务栏图标；重挂接视图前释放窗口 ID 锁，避免同步焦点回调死锁；转移焦点归属与视图记录，失败恢复原归属；为子视图和重挂接窗口安装无边框缩放区域。
- `src/lib.rs`：macOS 在启用 `unstable` 时仍将独立窗口主视图作为 `WindowContent`，保留 Command 按键和菜单响应链；显式子视图仍使用 `WindowChild`。
- `src/undecorated_resizing.rs`：重复安装时将已有缩放命中区域提到子窗口前方，避免新建或重挂接视图盖住边缘。

根目录 `Cargo.toml` 的 `[patch.crates-io]` 固定使用此目录。升级需重新比对发布包并逐项确认上游是否包含等效修复，更新版本、摘要及补丁。重点回归 Windows 图标、无边框缩放、视图重挂接和焦点，以及 macOS Command 快捷键和菜单。Windows 验证不能替代 macOS 真机验证。许可证保留上游原文。
