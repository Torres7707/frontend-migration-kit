---
name: migrate-probe-legacy
description: 只读探测待升级重构的老项目（React / Vue / Open-WC），生成全库静态 import 依赖图（DAG）、Wave 0→4 拓扑波次、循环依赖预警、公共组件复用候选与鉴权画像，可选动刀前录制老分支 P0 E2E 金标准。当用户调用 /migrate-probe-legacy 时触发。
---

# 老项目业务与依赖探测器（migrate-probe-legacy）

本 Skill **严格只读** `../legacy-ref` 老项目目录，绝不修改老项目源码，绝不读取 `.env*` 明文密钥。

## 执行步骤
1. 检查 `../legacy-ref` 是否存在（若用户提供了其他老项目路径则传 `--dir <路径>`）。
2. 运行老项目探测与 DAG 拓扑构建：
   ```bash
   node .github/skills/migrate-core/scripts/migrate.mjs probe-legacy --dir ../legacy-ref
   ```
3. 审阅生成的 `.migrate/legacy-summary.md`（技术栈、文件/模块规模、Wave 0→4 分布、循环依赖、高频复用组件与鉴权信号）。
4. **强烈推荐安全网（动刀前冻结老分支基准）**：若当前老项目本地可启动且用户同意，提醒可提前执行一次老分支 P0 黑盒金标准录制（`node .github/skills/migrate-core/scripts/parity.mjs e2e-run --mode record`），让后续迁完的页面当场就能对拍验证。
5. 探测会顺带在**仓库之外**的本机目录生成/更新「内部名称清单」（默认 `<homedir>/.frontend-migration-kit/neutrality-terms.json`，可用 `FMK_NEUTRALITY_HOME` 覆盖）。清单条目只会打印到本机终端，**严禁**复制进任何提交、报告或日志；可随时手动增删该文件，再次探测只做并集。
6. 向用户输出精简摘要（规模、波次、循环依赖数、鉴权方式），并提示下一步发 `/migrate-plan`。
