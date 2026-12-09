# WebView 依赖来源

OCR 的固定提交源码也纳入本目录，来源和裁剪范围见 [ocr-rs/UPSTREAM.md](ocr-rs/UPSTREAM.md)。

迁移自 bTools `07a30bd727340f4a60b97890871874e555963ed6` 的本地 wry / tauri-runtime-wry 源码补丁，保留各自上游许可证。源码已完整复制到本项目，Cargo 的 path 依赖只指向本项目内文件。

补丁处理 Windows WebView 的父 HWND、焦点归属、窗口关闭回调及锁重入。bShot 使用独立窗口，未迁移 bTools 插件宿主、插件会话或 WebView 分离界面。目前保留已验证的依赖基线；后续升级应单独回归截图遮罩、贴图、OCR 与浮动工具栏的焦点和关闭行为。

macOS 的独立 WebviewWindow 使用 WindowContent 创建主 WebView，保留 WebKit 的 Command 快捷键和应用菜单响应链；显式创建的子 WebView 继续使用原路径。此项目仍保留 Windows 的已有子窗口补丁，修改后需分别回归平台行为。
