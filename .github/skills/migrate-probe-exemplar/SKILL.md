---
name: migrate-probe-exemplar
description: 只读探测已知标杆新项目（支持主标杆 + 补充范本），学习其技术栈、团队定制 Open-WC 基类/标签前缀、单测框架、现有 AI Skills 与 Golden 写法样板。当用户调用 /migrate-probe-exemplar 或指定标杆参考项目时触发。
---

# 标杆新项目探测器（migrate-probe-exemplar）

本 Skill **严格只读**标杆项目目录，绝不修改标杆项目文件，绝不读取任何 `.env*` 明文密钥。

## 执行步骤
1. 若用户未给出标杆新项目路径，向用户简短询问 1 行路径（如 `../my-exemplar-app`）及是否有补充参考项目路径。
2. 运行确定性探测脚本：
   ```bash
   node .github/skills/migrate-core/scripts/migrate.mjs probe-exemplar --dir <主标杆路径> [--extra <补充范本路径1,路径2>]
   ```
3. 派发只读子代理（如 VS Code Copilot 的 `runSubagent`，或其他客户端的只读独立会话）精读 `.migrate/exemplar-profile.json` 中列出的 **`goldenSnippets`**、**`extraSnippets`**（补充范本样板）与 **`stack.existingAiAssets`**（如标杆自己的 `.github/skills/`、`copilot-instructions.md`），向 `.migrate/exemplar-playbook.md` 补充关键工程约定（最多 1 页）：
   - 定制基类的特有生命周期/上下文/注入方式；
   - HTTP 封装调用格式与全局错误拦截约定；
   - 认证/SSO/Token 的读取位置与 header 名称（不记录值）；
   - 表单/弹窗/表格等高频组件的标准用法与 `@web/test-runner` / `Vitest` / `Jest` 单测写法模板。
4. 探测会顺带在**仓库之外**的本机目录生成/更新「内部名称清单」（默认 `<homedir>/.frontend-migration-kit/neutrality-terms.json`，可用 `FMK_NEUTRALITY_HOME` 覆盖）。清单条目只会打印到本机终端，**严禁**复制进任何提交、报告或日志；可随时手动增删该文件，再次探测只做并集。
5. 向用户汇报 4 行摘要：探测到的技术栈、自定义基类与标签前缀、可继承的 AI Skills 数量（`stack.existingAiAssets`）、Golden 样板数（`goldenSnippets` + `extraSnippets`），并提示下一步可发 `/migrate-probe-legacy`。
