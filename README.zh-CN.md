# pi-switch

为 [pi 编码助手](https://github.com/earendil-works/pi-mono) 提供的一键切换：在你的**默认包配置**与**全部扩展开启**之间一个命令来回切换。

```
/sw        切换：默认配置 ⇄ 全部开启（自动 /reload，无需重启）
/sw save   把当前配置保存为默认
```

[English README](README.md)

## 为什么需要

pi 的每个已安装包都会把它的工具定义、技能、提示词指南加进**每一个新对话**的上下文。以我的机器为例，固定开销如下：

| 状态 | 每个新对话的上下文基线 |
| --- | --- |
| 全部包开启（含 `pi-subagents`） | ~13.6K tokens |
| 关闭 `pi-subagents`（默认配置） | ~6.9K tokens |

像 `pi-subagents` 这类重型包，偶尔用是利器，平时是纯开销。`pi config` 要一个复选框一个复选框地切换；`pi-switch` 把它变成一次按键。

## 安装

从 GitHub 安装：

```bash
pi install git:github.com/new595/pi-switch
```

或从本地克隆安装：

```bash
pi install /path/to/pi-switch
```

安装后，先设置一次你的默认配置：

1. 把包配置调成你喜欢的精简形态（比如在 `pi config` 里关掉 `pi-subagents`，或保持现状）。
2. 运行 `/sw save` —— 它会写入快照 `~/.pi/agent/sw-default.json`。

之后 `/sw` 就在这份快照与"全部开启"之间来回切换。切换是持久的：你停在哪个状态，之后每个新会话就以哪个状态启动。

## 工作原理

- 快照就是 `~/.pi/agent/settings.json` 的 `packages` 数组，原样保存。
- `/sw` 按“状态”比较当前 `packages` 与快照：纯字符串或缺省过滤 key 的包算“开”；只有某类资源写成空过滤 `[]` 才算“关”。其余任何过滤列表（包括 pi 展开的逐文件排除）都视为独立状态，因此切换方向永远正确。若 pi 改写过你的配置或你手动调过过滤，第一次 `/sw` 会先落回保存的默认，再按一次才切到全开。
- 方向规则：当前配置 == 快照 → 切到全部开启；其他任何状态 → 切回默认（一键回家）。
- 快照里没有的新装包会被原样保留，不会被丢弃。

## 注意事项

- 只管理全局配置（`~/.pi/agent/settings.json`）；项目级 `.pi/settings.json` 不受影响。
- 新装/删除包之后，请再运行一次 `/sw save`，让快照保持完整。
- 零依赖；除快照文件外没有任何其他配置。

## 测试

```bash
node scripts/test-sw.mjs
```

在沙箱临时目录中用合成配置运行扩展，覆盖：快照缺失、保存、双向切换、pi 规范化（反斜杠展开）形态、未知参数、新装包保留。

## 许可证

[MIT](LICENSE)
