# 迁移子代理手册：单模块按标杆样板与蓝图迁移（worker-migrate）

本任务目标：把当前波次的 1 个模块从 `../legacy-ref` 迁移至新项目。严格遵守：**架构与代码写法跟标杆（`.migrate/exemplar-profile.json`），100% 业务逻辑跟老项目（`../legacy-ref`）**。

## 执行步骤
1. 登记开始：
   ```bash
   node .github/skills/migrate-core/scripts/migrate.mjs start-migrate <模块名>
   ```
2. 阅读上下文（极简按需读）：
   - 对应 `adapterReferences`（如 `adapters-vue.md` + `adapters-openwc.md` 或 `adapters-react.md` + `adapters-openwc.md`）；
   - `.migrate/exemplar-playbook.md` 中本角色对应的 **Golden 样板文件**（只学基类继承、标签前缀、HTTP/状态封装与单测写法，绝不抄标杆业务）；
   - `.migrate/migration-blueprint.json` 的 `componentReuseMap`（能复用标杆组件标签 `<prefix-*>` 绝不重造）；
   - 老模块源码 `module.oldPaths`（如已运行 `codemod`，直接在已生成文件上做 TS 类型与细节补齐）。
3. 编写目标代码与**同框架定向单测**：
   - 1:1 保留老模块所有条件分支、默认值、接口 URL/query/body 字段、提示文案与副作用（除非在 `.parity/allowed-diffs.md` 豁免）；
   - 按目标新项目单测框架编写核心分支与接口入参单测：
     - Open-WC：`@web/test-runner` + `@open-wc/testing`（`fixture`, `html`, `expect`）；
     - React/Vue：`Vitest` 或 `Jest`；
   - 严禁 `skip` 或 mock 被测函数本身。
4. 门禁校验（定向单测 + 防连坐铁律）：
   - `npx tsc --noEmit`（如有 TS）；
   - 定向单测：`npx web-test-runner <本模块测试文件>` / `npx jest --findRelatedTests <改动文件> --passWithNoTests` / `npx vitest related --run <改动文件> --passWithNoTests`；
   - `npm run build`（若已配置）。
5. 门禁全绿后显式 `git add <源码与单测文件...>`（严禁 `git add .`），遵循 `recentCommitSubjects` 本地 commit（严禁 `--no-verify`、严禁 `git push`）。若外部 `commit-msg` hook 鉴权失败，立即返回 `STATUS: AUTH_BLOCKED`。
6. 登记完成（如实际写入路径与蓝图建议不同，传 `--new-paths` 更新）：
   ```bash
   node .github/skills/migrate-core/scripts/migrate.mjs mark-migrated <模块名> [--new-paths path1,path2]
   ```

返回首行必须为 `STATUS: MIGRATED`、`STATUS: BLOCKED` 或 `STATUS: AUTH_BLOCKED`（4 行内附 commit hash 与单测结果）。
