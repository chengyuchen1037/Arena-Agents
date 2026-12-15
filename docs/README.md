<p align="center">
  <img src="images/logo.svg" width="72" height="72" alt="Arena-Agents">
</p>

<h1 align="center">Arena-Agents 文档 · Documentation</h1>

<p align="center">
  <a href="../README.md">项目主页</a> · <a href="../README.en.md">Project home (English)</a> · <a href="../CHANGELOG.md">发布说明 / Release notes</a>
</p>

## 从哪里开始 · Where to start

| 我想… · I want to… | 看这里 · Read |
|---|---|
| 把项目跑起来 · run it | [README：快速开始](../README.md#快速开始) · [Quick start](../README.en.md#quick-start) |
| 接入模型、看懂价格 · connect a model | [Provider 与模型](providers.md) (English) |
| 认识界面上的每个控件 · learn the interface | [界面操作指南](ui-guide.md) (English) |
| 写一个自己的玩家 · write my own player | [Bot：底层设定、四层记忆、初始化与复盘](bots.md) · [默认 bot 库](../bots/README.md) |
| 备份、迁移数据 · back up or move my data | [数据、存储与加密](storage.md) (English) · [存档：导出、导入与转换](archive.md) |
| 了解引擎怎么工作 · understand the engine | [架构](architecture.md) · [Architecture](architecture.en.md) |

## 使用 · Using it

| 文档 · Document | 内容 · What is in it | 语言 |
|---|---|---|
| [ui-guide.md](ui-guide.md) | 界面的每个区域和控件：顶栏、参与者栏、频道、信息流、接管、设置、重放 | English |
| [providers.md](providers.md) | Provider、三种协议、端点拼接、四个价格与价格源、思考深度 | English |
| [bots.md](bots.md) | bot 的文件、四层记忆、初始化与复盘、开局检查、`.arenabot` | 中文 |
| [storage.md](storage.md) | 数据目录、加密范围、进程锁、Docker、从旧版本升级 | English |
| [archive.md](archive.md) | `.arenaagents` / `.arenabot` / `.arenagame` 的格式、校验、密码、转换脚本 | 中文 |
| [real-model-runs.md](real-model-runs.md) | 用真实模型跑：冒烟脚本、默认 bot 库的初始化、花费的量级 | 中文 |
| [../bench/README.md](../bench/README.md) | 基准：度量、局面脚本、裁判与校准、验收门槛 | 中文 |

## 设计 · Design

| 文档 · Document | 内容 · What is in it |
|---|---|
| [architecture.md](architecture.md) · [architecture.en.md](architecture.en.md) | 总览：World / Runtime（Actor + Worker）/ Brain，Bot = Brain + 记忆，四张架构图 |
| [v0.12-contracts.md](v0.12-contracts.md) | 现行实现契约：字段、拒绝码、事件目录、默认值（v0.13 在 §11，v0.13.1 在 §12，v0.14 在 §13） |

## 各版本的方案与验收 · Plans and acceptance records

| 版本 | 主题 | 方案 | 验收 |
|---|---|---|---|
| 0.15 | 界面编排与新手指引、Anthropic 适配 | [v0.15-plan.md](v0.15-plan.md)（J1–J13） | — |
| 0.14 | bot 与四层记忆、初始化与复盘、基准 | [v0.14-plan.md](v0.14-plan.md)（H1–H59） | [v0.14-acceptance.md](v0.14-acceptance.md) |
| 0.13.1 | 接管不停手、软暂停、思考记录 | [v0.13.1-plan.md](v0.13.1-plan.md)（G1–G45） | [v0.13.1-acceptance.md](v0.13.1-acceptance.md) |
| 0.13 | 座位接管、数据目录、存档、重放 | [v0.13-plan.md](v0.13-plan.md)（F1–F38） | — |
| 0.12.1 | 引擎不替你省钱、按局预算 | [v0.12.1-plan.md](v0.12.1-plan.md)（E1–E26） | — |
| 0.12 | 异步 Actor + Worker（历史） | [v0.12-async-agents-plan.md](v0.12-async-agents-plan.md) | — |

> 方案文档记录的是当时的决策，以后的版本可能已经替换了其中的条目；**现行行为以实现契约和代码为准**。
