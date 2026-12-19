# 维护与发布

在 Windows x64 上使用 Node.js 24，运行 `npm ci`、`npm test`、`npm start`。`npm run dist` 会把安装包、便携版、完整 ZIP 和 SHA256 清单生成在 `dist/<版本号>/`。构建器使用独立的 electron-builder 26.18.0，首次构建可能需要联网。

`v1.0.0` 是从本机解包目录恢复的运行文件快照，缺少原始构建环境。`v1.1.0` 保存了加入更新功能前的源码。自 `v1.2.0` 起使用下列发布流程。

1. 更新 `CHANGELOG.md` 与 `README.md`，用 `npm version minor --no-git-tag-version`（或对应版本级别）同步 `package.json` 和 `package-lock.json`。提交代码后创建带注释的 `vX.Y.Z` 标签。
2. 在已登录 GitHub CLI 的 Windows 机器上执行 `npm run release`（或 `powershell -NoProfile -ExecutionPolicy Bypass -File .\publish.ps1 -GitHubCLI <gh.exe路径>`）。脚本会校验 `MA-CCQ/glass-dock` 为公开仓库（`PUBLIC`）、运行 `npm test` 并重新构建，将源码和标签推送到 `origin`（`main` + `vX.Y.Z`），再把安装版、便携版、`Share.zip` 和 `SHA256SUMS.txt` 上传至 GitHub Releases。
3. 在未登录的浏览器中验证最新发布页和下载链接。

Electron 应用中的运行代码可以从安装文件中读取，切勿在仓库或应用内放置密钥或用户数据。
