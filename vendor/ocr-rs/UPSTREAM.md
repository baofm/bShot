# OCR 源码来源

来自 https://github.com/zibo-chen/ocr-rs 的固定提交 `f838a085c39beb722a315727ec13a90eed496f2c`，与适配前 Cargo.lock 锁定的提交一致。保留 Apache-2.0 许可证；源码内容未修改，文件摘要见 `UPSTREAM.json`。

纳入 Cargo 清单、构建脚本、Rust/C++ 源码及清单列出的示例、基准。未复制上游约 200 MB 的模型、图片及测试数据；bShot 使用自身 `src-tauri/resources/paddleocr/` 下的模型。

macOS 构建通过 `mnn-static` 使用 `scripts/prepare-macos.mjs` 校验过的 MNN Universal 静态库。Windows 继续使用此提交原有的 MNN 构建逻辑。不要单独升级或替换本目录文件；升级时同步更新来源、摘要和原生验证记录。
