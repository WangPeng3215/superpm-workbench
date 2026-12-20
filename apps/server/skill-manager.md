# Skill Manager

在“能力中心”选择“发现本机 Skill”可搜索和批量登记，也可手动预览绝对路径。内置 Skill 只读。默认扫描用户目录下的 .agents/skills、.codex/skills、.qoder/skills、.claude/skills、.dsh/skills、.workbuddy/skills 和项目的 .agents/skills。附加扫描根只检查含 SKILL.md 的直接子目录。

登记前请移除密钥等敏感内容。完整快照包含正文、脚本和二进制资源，跳过 .git 和 node_modules，拒绝链接和特殊文件。入口最多 512 KiB，整个包最多 16 MiB、1000 个文件。预览后内容改变需重新预览。工作区的 skill-versions 目录按账号、能力和摘要保存版本。发布 SOP 时锁定引用的资源及摘要。旧版仅正文 API 和历史快照仍可用，重新预览并保存即可登记完整版本。

在“历史版本与部署”中选择版本和目标，核对预览后确认。Codex 使用用户的 .agents/skills，其他工具可能也读取此共享位置。其余四种工具写入各自的用户 Skill 根。部署只创建 superpm- 前缀目录或更新本人管理且未经修改的副本。部署成功只表示复制完成，仍需在 Harness 中检查加载情况、依赖和可用性。不会自动执行脚本。

本功能依据仓库《Skill 完整版本与多 Harness 部署》设计独立实现，未引入第三方 Skill Manager 源码。导入第三方 Skill 时请保留原许可文件和版权声明，包括 MIT 许可要求保留的声明。
