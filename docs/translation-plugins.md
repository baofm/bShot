# 翻译插件

翻译功能由一个“在线翻译”插件提供，插件内包含 Google、百度、有道三种服务。**点击“翻译”后，整个翻译界面由插件包中的 `translation.html` 实现**，包括原文/译文编辑区、语言选择、服务商切换、复制、重试、设置入口和快捷键。主程序只创建通用窗口容器，提供源文字、受限调用桥、加密存储和 worker 生命周期管理；不再包含固定的翻译结果 Vue 页面。

## 使用

“翻译设置”只列出一个内置“在线翻译”插件。选择默认插件立即生效；点击它的“设置”，在同一页选择默认服务，填写百度、有道的两组凭据，保存后用于新开的翻译窗口。Google 无需密钥，需要可访问 Google 的网络。窗口顶部可临时切换三种服务，不修改插件默认服务。旧请求被取消，迟到结果不会覆盖新译文。

截图、历史编辑栏、贴图编辑栏和贴图划词菜单均通过所选插件打开翻译窗口。图片先由当前 OCR 插件提取文字；翻译插件只接收文字。原文可编辑，单次最多 5000 个 Unicode 字符，支持复制、重试、Ctrl+Enter 翻译和 Esc 关闭。目标语言由宿主保存并传给插件，首次为简体中文。

可安装其他带翻译界面的插件：解压插件包后选择包含 `plugin.json` 的文件夹。新插件可以提供完全不同的页面与窗口尺寸。安装只检查并复制文件，不运行插件，不切换默认选择。卸载会终止请求、关闭该插件的翻译窗口和设置页、删除托管副本及配置，保留原始包。内置插件随程序更新，不能覆盖或卸载。“不启用翻译”阻止新开翻译窗口，并在调用入口时引导到插件设置；已有窗口仍绑定原插件。

第三方可执行程序拥有当前用户的系统权限，仅安装可信来源。HTML 页面在隔离 iframe 中加载，不能访问宿主 DOM、Tauri 命令或网络；这不代表可执行程序受系统沙箱限制。

## 配置与迁移

| 路径（相对于应用数据目录） | 内容 |
| --- | --- |
| `translation/settings.json` | 默认插件；`active: null` 表示停用 |
| `translation/builtin/online-translation/` | 内置 worker、翻译页、设置页与许可证 |
| `translation/plugins/<id>/` | 第三方插件 |
| `translation/plugin-settings/online-translation.json` | 三服务的默认选择、应用 ID 及加密密钥 |

首次启动自动合并旧配置：兼容最早的 `translation.json`，也兼容上一版拆成 `google`、`baidu`、`youdao` 三个插件的数据。已选百度/有道时，默认插件改为“在线翻译”，插件内部保留原服务选择及凭据；明确停用和第三方插件选择保留。新合并配置存在后不再用旧文件覆盖它，旧文件保留但不再加载。

普通字段为 `defaultEngine`、`baiduAppId`、`youdaoAppId`；密钥分别为 `baiduSecret`、`youdaoSecret`。Windows 使用 DPAPI，macOS 使用钥匙串。页面只收到密钥存在标志，保存时留空保留、填写替换、移除按钮清除。主程序通过 stdin 管道向本次调用的插件传入解密配置，不把密钥写入命令行、请求临时文件或日志。内置 worker 只向当前选择的服务提交该服务所需的鉴权信息。

普通设置备份保存默认插件标识和目标语言，不包含插件设置、应用 ID、密钥或插件文件。原有备份中的三个服务标识映射到“在线翻译”；插件内部默认服务使用本机已保存配置。缺失第三方插件时恢复预览提示停用翻译。恢复失败保留原配置。

## 协议 v2：插件拥有窗口

v2 要求提供翻译 HTML 页面，不再接受仅提供 worker 的 v1 插件。共享 Rust 类型位于 `crates/translation-plugin-api`，插件实现语言不限。

```json
{
  "protocolVersion": 2,
  "kind": "translation",
  "id": "example-translate",
  "name": "示例翻译",
  "version": "1.0.0",
  "platform": "windows-x86_64",
  "executable": "translate.exe",
  "files": ["translate.exe", "translation.html", "settings.html"],
  "offline": false,
  "window": {
    "page": "translation.html", "width": 640, "height": 560,
    "minWidth": 420, "minHeight": 420
  },
  "settings": {
    "page": "settings.html", "secretFields": ["apiKey"],
    "requiredFields": ["endpoint", "apiKey"]
  }
}
```

`online-translation` 是内置插件保留标识。标识以小写字母开头，仅含小写字母、数字、短横线，最长 80 字节。平台必须匹配宿主，如 `windows-x86_64`、`macos-x86_64`、`macos-aarch64`。包最多 128 个声明文件、总计 1 GiB；`plugin.json` 不写入 `files`。文件路径使用 `/`，不可越界，不接受符号链接或 Windows 联接。

翻译页和可选设置页必须在清单中，使用 UTF-8 独立 HTML，各不超过 512 KiB，脚本和样式内联。窗口尺寸为逻辑像素，最小宽 320–1600、最小高 240–1200，初始宽/高不得低于最小值且不超过 2000/1600。

### 翻译窗口消息桥

页面使用 `parent.postMessage(message, '*')`，接收时验证 `event.source === parent`，消息固定 `channel: "bshot-translation"`。宿主只接受当前 iframe 的消息。窗口与插件标识在后端绑定，页面不能通过请求参数切换到其他插件。

| 方向 | type | 数据与用途 |
| --- | --- | --- |
| 页面 → 宿主 | `ready` | 请求初始化 |
| 宿主 → 页面 | `init` | `text`、`loading`、`sourceError`、`values`、`secrets` 存在标志、`theme`、`target`；OCR 完成后再次发送 |
| 宿主 → 页面 | `settings` | 配置变化后的 `values` 和 `secrets`；页面应丢弃旧译文 |
| 宿主 → 页面 | `theme` | `light` / `dark` |
| 页面 → 宿主 | `translate` | `requestId`、`text`、`source`、`target`、可选 `engine` |
| 页面 → 宿主 | `cancel` | `requestId`，取消本窗口请求 |
| 页面 → 宿主 | `reload-source` | `requestId`，重新读取/识别源文字 |
| 页面 → 宿主 | `settings` | `requestId`，打开本插件设置页 |
| 页面 → 宿主 | `copy` | `requestId`、`text`，复制译文 |
| 页面 → 宿主 | `close` | `requestId`，关闭本窗口 |
| 宿主 → 页面 | `response` | 对应 `requestId`、可选 `result` 或 `error` |

`requestId` 最长 80 字符；`engine` 为插件自定义的服务标识，最长 80 字符，宿主不解释它。翻译 `result` 包含 `text` 和 `detectedLanguage`。页面负责状态、取消旧请求后重译、忽略迟到响应和展示错误。宿主也按窗口取消和绑定实际 worker。源图片不传给页面或 worker；识别完成后释放源图片。

### Worker

直接执行插件程序，不经过 shell，工作目录为插件目录，参数为 `--response <临时响应 JSON 绝对路径>`。stdin 为一个 UTF-8 JSON 对象，写完关闭管道，最多 128 KiB：

```json
{"protocolVersion":2,"text":"Hello","source":"auto","target":"zh-CN","engine":"service-a","settings":{"endpoint":"https://example.invalid/translate","apiKey":"解密后的密钥"}}
```

语言代码为 `zh-CN`、`zh-TW`、`en`、`ja`、`ko`、`fr`、`de`、`es`、`ru`、`pt`、`it`、`ar`、`th`、`vi`，原语言额外支持 `auto`。插件负责服务商代码映射。

响应写到指定文件并正常退出：

```json
{"protocolVersion":2,"text":"你好","detectedLanguage":"en","error":null}
```

业务错误返回 `{"protocolVersion":2,"error":"供用户阅读且不含凭据的错误"}`。stdout/stderr 不作为协议通道。空译文、错误 JSON、不兼容协议、异常退出均为失败。响应上限 1 MiB，宿主全局最多三个请求，每个窗口仅保留当前请求，单次最长 30 秒；取消、关闭、超时、卸载均终止并回收 worker。插件应在自身进程中完成工作，不创建后台进程。

Google 网页服务和百度/有道 API 的原有签名、系统代理和错误脱敏保留，网络连接超时 10 秒、请求超时 25 秒。失败不自动换服务。配置完整不代表真实账户鉴权通过。

### 设置页

沿用 `channel: "bshot-plugin-settings"`：页面发送 `ready`，宿主回复 `init`（`values`、`secrets`、`theme`）；页面发送 `save`（`requestId`、`values`、可选 `secrets`），宿主回复 `saved`（对应标识及可选 `error`）。主题改变发送 `theme`。为避免弹出时先显示空白或错误主题，可在 `ready` 中附带 `renderReady: true`，应用主题、设置并准备好首屏后发送 `initialized`，宿主随后显示窗口；旧页面可继续使用原消息协议。

普通 `values` 整体替换。密钥必须在清单 `secretFields` 声明并通过 `secrets` 传入，不得放进 `values`；省略字段保留、非空字符串替换、空字符串删除。单个密钥最长 4096 字节，普通配置与本次密钥变更合计最多 64 KiB。`requiredFields` 可声明插件通用必填项，服务商特定的校验由插件页面和 worker 完成。

## 构建与验证

`pnpm desktop:build` 自动构建并嵌入一个“在线翻译”插件，测试程序统一为 `debug-review/debug-test.exe` 或 `debug-review/debug-test.app`。`pnpm translation:build` 单独生成 `artifacts/translation-plugins/online-translation-<平台>/` 和同名 ZIP，支持 `--target <Rust 三元组>`。生成嵌入资源在 `src-tauri/resources/translation/<平台>/`，不提交 Git。

插件源文件为 `plugins/translation/translation.html`、`settings.html`、`src/main.rs` 和 `src/providers.rs`。宿主通用页面容器在 `src/plugins/TranslationWindow.vue`，窗口会话和插件管理在 `src-tauri/src/translation/`。

### 本轮验证（2026-12-08，Windows x64）

- `pnpm check`、Release 构建通过；宿主 Rust 101 项、插件 Rust 7 项、前端 45 项测试通过，1 项既有性能测试按原设置忽略。迁移测试覆盖旧内置配置、旧三插件配置、默认服务、加密凭据、停用、第三方选择及重复迁移。
- `pnpm verify:translation-plugins` 通过：列表只有一个内置插件、HTML 确实来自插件包、宿主页面无翻译控件、两组凭据加密且不回显、三服务切换和迟到结果处理、最小窗口、权限隔离。另安装提供完全不同 HTML 布局的测试插件，实际打开其窗口并执行真实 worker，验证会话绑定、错误响应、取消、新请求、30 秒超时、关闭、卸载、配置清理和停用引导。模拟译文均明确标记；报告：`artifacts/translation/run-1796703999452/report.json`。
- `node scripts/verify-translation.mjs` 通过插件窗口中的真实 Google 中文/日文翻译、重试、复制消息桥、鼠标划词、贴图编辑入口、目标语言记忆、多窗口和 Esc 关闭；报告：`artifacts/translation/run-1796704057078/report.json`。复制验收拦截宿主调用，未改写系统剪贴板。
- `node scripts/verify-settings-backup.mjs` 通过真实对话框导出/恢复、敏感配置排除、写入失败回滚与缺失插件提示；报告：`artifacts/settings-backup/run-1796704077059/report.json`。
- 已查看单插件列表、统一翻译窗口、最小尺寸和第三方自带窗口截图。测试程序：`debug-review/debug-test.exe`，Release 主程序 26.52 MiB，SHA-256：`08cf3db43a1dc698199cdde11a2621a5171bc65ccc0c95bb1f36bf7a791f236c`。

macOS 本机未实测。百度/有道本轮使用合成凭据及本地 HTTP 测试，未进行真实账户鉴权。

### macOS 插件验收（2026-12-08）

Intel Mac 上已通过真实 WKWebView 翻译设置页、Keychain 凭据保存/不回显/移除，以及插件自带翻译窗口中的真实 Google 中文翻译、服务切换、复制消息桥和关闭。详见 [macOS 实机验收记录](macos-acceptance.md)。百度/有道没有使用真实账户在线鉴权，Apple Silicon 尚未实机验证。
