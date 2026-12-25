# 双源驱动前端升级重构全局铁律

本项目使用 `frontend-migration-kit`（`.github/skills/migrate-core/`），遵循核心公式：**`目标新项目 = 架构与写法(标杆新项目) × 100% 业务逻辑(老项目)`**。

## 六条红线
1. **只读保护**：`../legacy-ref/**`、标杆新项目目录、`.parity/golden/**`、`.parity/har/**`、`../parity-e2e/.parity/golden/**`、`../parity-e2e/.parity/har/**` 严格只读；严禁读取、修改或记录任何 `.env*`、`.parity/auth*.json`、`../parity-e2e/.parity/auth*.json` 明文密钥、会话凭据或密码。
2. **架构跟标杆，行为跟老项目**：代码风格、基类继承、私有组件标签、状态/HTTP 封装与单测写法严格遵循 `.migrate/exemplar-profile.json` 与标杆 Golden 样板；除非登记在 `.parity/allowed-diffs.md`，所有条件分支、默认值、接口 URL/query/body 字段和提示文案必须 1:1 还原老项目，**严禁质疑老代码是否为历史 Bug**。
3. **波次与门禁驱动**：前置探测、蓝图与迁移通过 `node .github/skills/migrate-core/scripts/migrate.mjs` 驱动；行为对账、修复、复审、清障与黑盒终检通过 `node .github/skills/migrate-core/scripts/parity.mjs` 驱动，强制通过「老文件 100% 归属」「疑点 ID 100% 核销」「独立裁判 `recheck` 交叉复审（严禁修复者在同一会话/上下文自审冒充独立裁判）」。
4. **多栈单测同步（防连坐）**：按目标新项目单测框架（`@web/test-runner` / `Vitest` / `Jest`）同步编写定向关联单测，并通过 `parity.mjs run-tests` 生成可核验的单测执行回执（严禁使用 `--passWithNoTests` 跳过真实用例执行、严禁引入未安装依赖、严禁 `skip` 或弱化断言、严禁因全库无关历史红灯阻塞健康模块）。
5. **原子本地提交与合规门禁**：坚持「1 模块 = 1 笔显式 `git add` 本地 commit」，自适应仓库最近提交规范，严禁 `git add .`、严禁 `--no-verify`、严禁 `git push`；遇外部 `commit-msg` hook / SSO 鉴权失效立即 `quarantine --auth-blocked` 熔断停机。
6. **内部名称清单绝不上传**：探测时自动生成的本机内部名称清单（默认 `<homedir>/.frontend-migration-kit/neutrality-terms.json`，可用 `FMK_NEUTRALITY_HOME` 覆盖目录）只保存在使用者本机、位于仓库之外；`.neutrality-terms.local.json` 等清单文件**绝不入暂存区**，每次 `git commit` 前必须运行 `node .github/skills/migrate-core/scripts/migrate.mjs guard-commit`，守卫报错立即从暂存区移除并停止提交；清单条目严禁写进任何提交、报告、日志或 `--json` 输出。
7. **隔离备份与零侵入 Playwright**：失败改动通过 `parity.mjs quarantine` 无损备份 `.patch` 与新增文件后回滚保绿；Playwright 黑盒对拍一律运行在仓库外 `../parity-e2e`（`PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1`），绝不修改业务仓库 `package.json`。
