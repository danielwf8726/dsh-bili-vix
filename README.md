# dsh-bili-vix

![dsh-bili-vix](https://cdn.jsdelivr.net/gh/danielwf8726/dsh-bili-vix@main/banner.jpg)

**把 B 站财经 UP 的每日视频，合成一条属于你自己的「情绪恐贪指数」。**

装进 DSH，左下角出现一个（可拖动、可折叠）小窗，实时看曲线；监听哪些 UP、用哪个模型、
恐贪区间、刷新时间，全部在面板里配。数据只存本地 SQLite，不上传任何东西。

> 与 CBOE VIX 无关，是「散户情绪统计」；与哔哩哔哩官方无关。
> 不构成投资建议。

![曲线](https://cdn.jsdelivr.net/gh/danielwf8726/dsh-bili-vix@main/curve.png)

![设置页](https://cdn.jsdelivr.net/gh/danielwf8726/dsh-bili-vix@main/data-panel.png)

<sub>上图：曲线视图（四档虚线 20/40/60/80，悬停看当天数值与样本量）；下图：同一面板的设置页。</sub>

---

## 目录

- [一、它到底在算什么](#一它到底在算什么)
- [二、安装](#二安装)
- [三、首次使用（5 步）](#三首次使用5-步)
- [四、日常怎么用](#四日常怎么用)
- [五、交易日历说明](#五交易日历说明)
- [六、参数速查](#六参数速查)
- [七、数据与隐私](#七数据与隐私)
- [八、常见问题](#八常见问题)
- [九、开发与测试](#九开发与测试)
- [十、目录结构](#十目录结构)
- [十一、已知限制](#十一已知限制)
- [十二、实现札记（开发者向）](docs/implementation-notes.md)
- [License](#license)

---

## 一、它到底在算什么

```
四路信号（方向）          互动（强度）
  字幕 0.40                赞/币/藏/评/弹
  评论 0.25                → 当天分位 0–100
  弹幕 0.20
  标题 0.10

每条视频   s = [Σ(权重 × 极性) / Σ权重] × 强度/100   // 四路权重和为 0.95，除掉才严格落在 ±100
每个交易日 D = Σ(观看^α × 时间衰减 × UP权重 × s) / Σ(同样权重)
指数       V = 50 + 50 × tanh(D × gain / 50)        （落在 0.01–99.99，不会硬撞两头）
```

**为什么强度和方向要分开**：涨会嗨、跌也会嗨，互动比只能说明「有多激动」，
方向必须从文本里读。否则大涨大跌会被算成同一种情绪。

**每条视频最多算多少**：每个 UP 每个交易日最多 `maxPerDay` 条（默认 2），取最新的；
周末/假期的视频自动归到下一个交易日；不足上限也照算，绝不沿用旧值。

---

## 二、安装

```bash
dsh plugin --profile web add github:danielwf8726/dsh-bili-vix

# 本地开发：改成自己 clone 的目录，改完热重载即可
dsh plugin --profile web add link:/绝对路径/dsh-bili-vix
```

装完**完全退出 DSH 再打开**（⌘Q，不是只关窗口），刷新页面，
左下角出现「恐贪」小窗。

- **热更新**：面板文件每次请求都从磁盘读，改前端刷新浏览器即可；服务端更新后完全退出 DSH 重开一次。
- 卸载：`dsh plugin --profile web remove dsh-bili-vix`。

---

## 三、首次使用（5 步）

| # | 做什么 | 说明 |
|---|---|---|
| 1 | 点「装 CLI」 | 已装会直接提示，不会动你的工具链；没装则依次试 `uv tool install bili-agent` → `pipx install bili-agent` → `pip install --user bili-agent` |
| 2 | 点「扫码登录」 | 调 `bili auth login` 出二维码，显示在面板里；后台每 6 秒查一次状态 |
| 3 | 加 UP | 搜索框输入昵称（走 `bili search user`，**不走模型**），点「加入」；也可直接填 UID 用 `＋`。加完点这个 UP 行里的**补**按钮，只抓它最近 N 天，老 UP 不重打 |
| 4 | 保存 | 图标 ⚙ → 设置 → 底部「保存」 |
| 5 | 点「重新采集」 | 填最近 N 天（默认 90），翻页抓历史投稿 → 打分 → 合成，曲线立刻有数据 |

> 面板上如果显示「待重启」，说明插件刚更新过、服务端还是旧版本：
> 完全退出 DSH 重开一次即可。

> 凭证只有一份：插件所有调用都走 `bili` CLI，用的是 `~/.config/bili-cli/` 那份，
> 和别的 B 站插件共用同一个登录态，不会互相顶掉。

---

## 四、日常怎么用

### 看盘
- 改设置改到一半也不会被冲掉：没保存的改动会留在面板里（页面刷新也在），点「保存」才生效
- 小窗显示：当前指数、档位、最近 N 天曲线、每天小圆点、档位虚线、首/中/末日期刻度
- **鼠标悬停**：显示该日 日期 / 指数 / 档位 / 条数 / UP 数 / 覆盖率
- **拖标题栏**可以移动小窗，位置会记住；`−` 折叠，`⌘` 打开日志窗

### 改参数后该点哪个

底部按钮一行：**保存 · 重打分 · 重绘 · 重新采集 · 重载插件 · 返回**；
「清理」在数据区（原文保留那行），「清旧数据」在「重新采集最近 N 天」的下一行。

| 你改了什么 | 点哪个 | 会做什么 |
|---|---|---|
| 权重、区间、灵敏度、平滑 | **重绘** | 只重算指数，不联网（会先自动保存表单） |
| 打分策略（模型/转写/口径） | **重新采集** | 重抓最近 N 天文本 + 全量重打分 + 重绘（会先自动保存） |
| 只换了打分模型/改了口径 | **重打分** | 不联网，按库里现有文本重算；原文已被清理的保留旧分 |
| 想让库瘦一点 | **清理** | 删已打分的字幕/评论原文（保留 N 天），分数与指数保留 |
| 想把更早的数据删掉 / 上限调小了 | **清旧数据** | 删掉早于「最近 N 天」的视频，并把每 UP 每天收缩到最新 X 条 |

### 定时刷新
- 面板「启用定时」+ 多个时间点（`09:30`、`21:30`）；
- 每 30 秒检查一次，按「最近一个已到点的时间」判断：**过了点没跑就补跑**，
  同一档每天只跑一次，跨天自动重置；
- DSH 必须开着；关机期间错过的档位，重开后会补最近一档。

### 自动标定区间
「自动调区间」会拉沪深300 日线，网格搜索让「极度恐慌之后 5 日收益 − 极度贪婪之后 5 日收益」
最大的四档阈值；样本太稀时退化为按自身分位切档（20/40/60/80）。
调完只填表单，点「保存」才生效。

---

## 五、交易日历说明

指数是「按交易日」聚合的：周六周日的视频会并到下一个交易日。

- 日历来源：点「自动调区间」时会顺带拉沪深300日线，写进 `calendar` 表；新版**重绘也会先自动补一次**。
- 补不到时（没网/接口挂了）退化为「周末顺延到周一」，节假日仍可能多出一个点。
- 重绘会清掉不再是交易日的残留点，不会留下孤零零的周六周日。

## 六、参数速查

| 参数 | 默认 | 作用 |
|---|---|---|
| `ups` | `[]` | `[{uid,name,weight}]`；权重在合成时生效，改完点「重绘」 |
| `maxPerDay` | 2 | 每个 UP 每个交易日**只留最新 X 条**，其余不落库 |
| `bands` | 20/40/60/80 | 四档阈值（极度恐慌/恐慌/贪婪/极度贪婪） |
| `gain` | 1.5 | 灵敏度：指数 = 50 + 50 × tanh(D × gain / 50)，越大波动越明显，但不会硬撞 0/100 |
| `smoothDays` | 1 | 显示层平滑（EMA），只影响画图；库里存原始值 |
| `chartDays` | 60 | 曲线展示天数 |
| `refreshEnabled` / `refreshTimes` | true / `["09:30","21:30"]` | 定时开关与时间点 |
| `useModel` / `modelProvider` / `modelId` | false / '' / '' | 勾上就用该模型打**全部**（失败才回退词典法），没有条数预算 |
| `marketContext` | true | 用沪深300当日涨跌幅+收盘位置校准情绪方向：方向含糊但热度高时，涨日算偏贪婪、跌日算偏恐慌；已明确（±25）的不动 |
| `transcribeEnabled` | true | 没字幕时用 `bili video transcribe` 转写（不烧模型） |
| `keepRawDays` / `autoCleanup` | 7 / true | 原文保留天数 / 每次跑完自动清理 |
| `autoPurgeDemo` | true | 有真实数据后自动清掉演示数据 |
| `backfillDays` | 90 | 采集窗口：只关注过去 N 个**交易日**（往回抓这些交易日，更早的整条记录跑完后自动删） |
| `alpha` / `decay` | 0.5 / 1.2 | 播放量权重指数 / 晚发视频加权 |

---

## 七、数据与隐私

**插件本身不收集、不上传任何数据。** 所有东西都在你机器上：

```
$DSH_HOME/bili-vix/
├─ vix.db      # SQLite(WAL)：videos/texts/scores/daily_index/prices/calendar/config
└─ store.json  # 仅在 node:sqlite 不可用时出现（自动降级）
```

- **凭证**：插件不读也不存 Cookie/密码，全部交给 `bili` CLI（`~/.config/bili-cli/`）；
- **模型 Key**：插件不存 key，用 DSH 已配置的 provider，调用走宿主；
- **数据**：只取公开视频的标题/字幕/评论与互动数，抓取频率保守。

---

## 八、常见问题

**Q：曲线太平 / 太跳？**
调 `gain`（0.8 收敛、2 以上更敏感），或把 `smoothDays` 设 3 平滑显示。
样本太少（一天只有几条）时天然会跳。

**Q：指数和沪深300 对不上？**
它是情绪指标不是价格指标，只做相关性校验；想看关系先把行情跑一次（自动调区间会拉）。

**Q：为什么有的天没有点？**
那天没有任何视频 → 不生成记录，曲线直接跳过。

**Q：某 UP 当天没发视频怎么办？**
按实际样本算，不沿用旧值；覆盖率只写进库并在悬停提示里显示。

**Q：按钮点了没反应 / 报 404？**
插件更新后，服务端要完全退出 DSH 重开才会换上。面板显示「待重启」就按这个做；
`⌘` 日志窗能看到服务端记的错误。

**Q：换电脑怎么迁移？**
拷 `$DSH_HOME/bili-vix/vix.db` 过去即可（配置、视频、分数、指数都在里面）。

**Q：库里数据是不是只留最近 N 天 / 每 UP 每天 X 条？**
新采集严格按这个规则落库；历史遗留的用「清旧数据」一次收缩（会同时删旧日期、超量视频、旧指数行）。

---

## 九、开发与测试

```bash
# 端到端自测（全部用临时 DSH_HOME + 假 CLI，不碰真账号）
node tests/smoke.mjs          # 注入/路由/落库/刷新/热重载
node tests/features.mjs       # 环境/搜索/登录/配置/重绘/标定
node tests/collect_dedupe.mjs # 每 UP 每天上限 + 当天不重复分析
node tests/model_score.mjs    # 模型可配置 + 全量走模型
node tests/trading_days.mjs   # 交易日隔离 / 有多少算多少
node tests/backfill.mjs       # 翻页抓历史
node tests/refetch.mjs        # 重新采集（老视频重抓）
node tests/transcribe.mjs     # 无字幕自动转写
node tests/cleanup.mjs        # 过程数据清理
node tests/panel_load.mjs     # 面板脚本加载自检
node tests/panel_actions.mjs  # 按钮点击是否真的发请求
node tests/migration.mjs      # 老库升级 / JSON 备份导回
node tests/schedule.mjs       # 定时补跑语义
node tests/schedule_slot.mjs  # 档位记账：跑完记账、失败不记账、忙时静默跳过
node tests/purge_demo.mjs     # 演示数据清理
node tests/up_weight.mjs      # UP 权重只影响重绘
node tests/consistency.mjs    # 时区归属日 / 重打分留旧分 / 抓取失败不覆盖 / 任务锁 / 固定强度标尺 / 输入指纹
node tests/reload_twice.mjs   # 连续三次热重载：每次先注销再注册，不撞重复路由
node tests/json_mode.mjs      # 强制 JSON 降级：评论解析 + 按日裁剪 + 真实落盘

# 本地预览 UI（不启动 DSH）
node tests/preview.mjs 8799
# 打开 http://127.0.0.1:8799/ ，加 ?settings=1 自动展开设置
```

写测试时注意：`apply()` 在空库上会灌演示数据，断言前先清表；所有路径用临时目录。

---

## 十、目录结构

```
dsh-bili-vix/
├─ package.json        # name=dsh-bili-vix，dsh.bundle 指向 patch
├─ cordis.patch.yml    # 往 profile 插一行挂载声明
├─ index.js            # 宿主：SQLite / 采集 / 打分 / 合成 / 标定 / HTTP / 定时 / 日志
├─ panel.js            # 浏览器：小窗 + 设置 + 日志窗（每次请求从磁盘读，可热更新）
├─ README.md
├─ LICENSE
├─ banner.jpg · curve.png · data-panel.png · screenshots.json
├─ docs/               # 实现札记
└─ tests/              # 22 个自测 + mock-bili.mjs / _dates.mjs / preview.mjs
```

### HTTP 接口

| 方法 | 路径 | 作用 |
|---|---|---|
| GET | `/api/bili-vix/state` | 配置 + 曲线 + 计数 + 上次刷新 |
| GET | `/api/bili-vix/env` | CLI 是否可用、版本、登录态 |
| GET | `/api/bili-vix/models` | 本机 DSH 的 provider / 模型清单 |
| GET | `/api/bili-vix/search?q=` | UP 模糊搜索（走 CLI，不走模型） |
| POST | `/api/bili-vix/login/start` · GET `/qr` · GET `/login/status` | 扫码登录 |
| POST | `/api/bili-vix/install-cli` | 装 `bili` CLI（已装则跳过） |
| POST | `/api/bili-vix/config` | 局部更新配置 |
| POST | `/api/bili-vix/refresh` | 增量采集 → 打分 → 合成 |
| POST | `/api/bili-vix/backfill` · `/backfill-new` · `/backfill/status` | 回溯历史 / 补新 UP / 进度 |
| POST | `/api/bili-vix/refill-text` | 补字幕（只重算补到的那几条） |
| POST | `/api/bili-vix/purge-demo` | 清演示数据（没有 UP 时可自动灌） |
| POST | `/api/bili-vix/refetch` | 重新采集（老视频重抓）+ 全量重打分 |
| POST | `/api/bili-vix/redraw` | 只按库里数据重算 |
| POST | `/api/bili-vix/rescore` | 只重打分，不重抓 |
| POST | `/api/bili-vix/calibrate` | 回溯 N 天标定区间 |
| POST | `/api/bili-vix/cleanup` | 清理过程数据 |
| POST | `/api/bili-vix/prune-old` | 删除早于「最近 N 天」的视频/原文/分数与旧指数 |
| POST | `/api/bili-vix/reload` | 热重载插件 |
| GET | `/api/bili-vix/logs?since=` | 运行日志 |
| GET | `/api/bili-vix/backfill/status` | 长任务进度 |

---

## 十一、已知限制

- 依赖 `bili` CLI 与登录态；未登录时 AI 字幕常拿不到（会退化为转写/标题+评论）
- 词典法只看字面，反讽、缩写、方言会误判；换模型前建议先用历史数据回测
- 弹幕极性通道已留字段，采集端暂未开
- 自动标定用沪深300，标的是别的指数时只能参考
- 冷启动需要 20 天以上数据，早期分档波动大
- 只保留最近 `backfillDays` 个交易日、每 UP 每天最多 `maxPerDay` 条；更早的会在采集后自动清掉
- 同一时刻只跑一个写任务（采集/打分/合成/清理），撞上会提示「XX 正在跑」
- 升级到当前版本后，建议点一次「重打分」把历史记录统一到新的强度标尺
- 升级前的老记录没有输入指纹，评论确认空不会自动归零，需点一次「重打分」或「重新采集」

---

## License

MIT，见 [LICENSE](LICENSE)。
