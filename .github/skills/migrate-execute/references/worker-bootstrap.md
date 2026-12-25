# 迁移子代理手册：搭建标杆最小可编译新底座（worker-bootstrap）

本任务目标：严格参照 `.migrate/exemplar-profile.json`、`.migrate/exemplar-playbook.md` 与 `.migrate/migration-blueprint.json`，在当前新项目工作区搭好**最小可运行、全绿可编译的新底座**。严禁修改 `../legacy-ref/**` 与标杆目录。

## 执行步骤
1. 读取 `.migrate/exemplar-profile.json` 与 `.migrate/migration-blueprint.json`：
   - 对齐目标 `package.json`（构建工具、框架、TS、状态库、路由、单测框架 `@web/test-runner` / `Vitest` / `Jest`，不引入标杆没有的多余包，且不安装 Playwright 到业务仓库）；
   - 复制/适配标杆的基础配置文件（`tsconfig.json`、`vite.config.*` / 构建配置、`web-test-runner.config.*` / 测试配置、Lint/样式入口与主题 token）；
   - **自动继承标杆 AI 资产**：若 `inheritedAiAssets` 非空（如标杆自己的 `.github/skills/*`、`copilot-instructions.md`），在不覆盖 `frontend-migration-kit` 核心技能的前提下同步引入并供后续迁移子代理复用。
2. 创建最小占位壳（入口 `index.html`/`src/main.*`、基础路由壳、鉴权/HTTP 初始化占位、1 个最小冒烟单测）。
3. 门禁验证（必须全部通过）：
   - 类型检查：`npx tsc --noEmit`（如有 TS）；
   - 测试：`npx web-test-runner` / `npx vitest run` / `npx jest` 冒烟通过；
   - 构建：`npm run build` 通过。
4. 显式 `git add` 底座文件（严禁 `git add .`），按仓库规范本地 commit（严禁 `--no-verify`、严禁 `git push`），若 `commit-msg` hook 鉴权失败立即返回 `STATUS: AUTH_BLOCKED`。
5. 执行登记：
   ```bash
   node .github/skills/migrate-core/scripts/migrate.mjs bootstrap-done
   ```

返回首行必须为 `STATUS: DONE`、`STATUS: BLOCKED` 或 `STATUS: AUTH_BLOCKED`。
