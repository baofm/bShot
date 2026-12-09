# 应用内更新

在「关于 bShot → 应用更新」中手动检查正式版，查看中文发行说明并下载。下载完成且签名校验通过后，点击「安装并重启」并确认，Windows 会显示安装进度并重新启动应用。检查不会自动下载，下载不会自动安装；支持取消检查、取消下载和失败重试。关闭设置页不会中断下载，退出应用则清除本次下载状态。

检查更新与下载安装包会自动使用系统代理，GitHub 重定向后的下载同样适用，无需在应用内重复配置。Windows 支持系统设置中的 HTTP/HTTPS 手动代理及绕过列表；进程中的 `HTTP_PROXY`、`HTTPS_PROXY`、`NO_PROXY` 环境变量可覆盖对应配置。每次检查和开始下载都会重新读取代理设置；下载中修改代理后，可取消并重试。代理连接失败会显示错误，不会自动改为直连重试。

更新会保留正式版的数据目录。安装前应完成截图、贴图编辑和录屏，程序会拒绝在这些操作未结束时安装；未开启「重启后恢复贴图」时，当前贴图随程序退出关闭。

首个公开版本 0.1.0 尚无此功能，需要先手动安装一次 0.1.1 或更新版本。尚未发布更新清单时会提示无法获取清单，不会误报为最新版本。当前发布脚本提供 Windows x64 更新包；macOS 在没有对应制品时显示暂无适用更新包。

## 发布者配置

- 官方更新地址为 `https://github.com/baofm/bShot/releases/latest/download/latest.json`，由 `src-tauri/tauri.conf.json` 的 `plugins.updater.endpoints` 写入构建。Fork 应配置自己的 GitHub 仓库；应用只接受该配置仓库中对应版本的更新附件，不信任更新清单提供的其他仓库地址。
- 使用 Tauri Updater 2 的 Minisign 签名，并启用 `requireSignedVersion`；更新包内容、签名公钥与签名内的版本必须匹配。只接受比当前版本更新的正式版本。
- 私钥默认放在用户主目录的 `.bshot/updater.key`，公钥写入 `src-tauri/tauri.conf.json`。私钥不在 Git 中；请独立备份，丢失后不能继续向使用原公钥的版本发布更新。
- 可使用 `TAURI_SIGNING_PRIVATE_KEY` 指定私钥内容或路径，使用 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` 指定密码。Tauri 更新签名与 Windows Authenticode 代码签名不同，更新签名不会消除 Windows 的未知发布者提示。
- 发布前统一更新 `package.json`、`src-tauri/Cargo.toml`、`src-tauri/tauri.conf.json` 的版本，并更新 Cargo.lock。中文发行说明保存为 `docs/releases/<版本>.md`。
- 构建与发布必须显式指定 `--repo owner/repo`；不提供参数即停止，不使用 `GH_REPO` 或 GitHub CLI 的默认仓库。默认检查 `origin` 的所有拉取和推送地址，支持 GitHub HTTPS、SSH；使用其他 remote 时显式添加 `--remote <名称>`。
- `pnpm release:build --repo baofm/bShot` 生成安装包、`.exe.sig`、`latest.json`、`SHA256SUMS.txt`，位于 `artifacts/release/`；只有签名校验和版本绑定通过才生成清单。构建记录保存发布仓库、应用标识、更新地址和公钥，发布时逐项核对，缺失或不符必须重新构建。
- 提交、推送代码及 `v<版本>` 标签后，执行 `pnpm release:publish --repo baofm/bShot --notes docs/releases/<版本>.md`。脚本核对目标仓库的标签，验证安装包与签名，使用指定中文说明生成指向该仓库的更新清单，并上传全部制品。
- Fork 请将上述 `baofm/bShot` 换成自己的仓库，同时设置独立应用标识、签名密钥及对应公钥，将 `plugins.updater.endpoints` 设为唯一地址 `https://github.com/<owner>/<repo>/releases/latest/download/latest.json`。构建前要求该地址与 `--repo` 一致；不自动改写源码中的更新配置。

## 开发验证

```sh
pnpm test
pnpm desktop:build --review --target x86_64-pc-windows-msvc
pnpm verify:updater
```

测试程序始终位于 `debug-review/debug-test.exe`，禁止启动正式安装程序。自动化验收使用本地服务、临时测试签名和隔离数据目录，覆盖版本筛选、说明展示、下载进度、取消、重试、错误提示及签名拒绝；通过仅测试进程使用的代理环境变量，验证检查、下载、重定向均经过代理，以及代理失败后的重试。测试服务地址和公钥覆盖仅编入 `desktop-review` 功能，正式构建不读取这些覆盖变量。

实际覆盖安装与重启应在专用 Windows 测试环境执行，macOS 需单独验证应用替换、签名和系统权限。
