# 菌藏 · 菌株保种盒

本地离线的实验室菌株保藏记录工具：把 -80℃ 冰箱里的 9×9 菌株保种盒搬进浏览器，清楚记录每一株菌放在哪个盒子、哪一格，并支持全库清单检索、整理位置、连续登记与本地备份。

- **单机离线**：只在本机运行，数据保存在本地 SQLite 文件，不需要账号、联网或云服务
- **零第三方依赖**：Python 标准库（`http.server` + `sqlite3`）与原生 HTML / CSS / JS，无需 `pip install` 或 `npm install`
- **一个进程搞定**：`app.py` 同时托管前端页面与 JSON API

![菌株总清单](docs/screenshots/inventory.png)

## 功能

- **保种盒管理**：无限新建 / 重命名 / 删除保种盒（9×9 = 81 格），环形进度显示已用与空置格数
- **菌株登记**：点击任意格子打开抽屉，登记菌株名称/编号、物种、保藏日期、备注；新登记时可用「保存并下一格」连续录入，保存后自动跳到本盒下一个空位
- **物种下拉**：内置 17 种常见微生物（中文名 + 拉丁学名），可输入中文名、拉丁名或缩写筛选，也可自由输入其他物种；选中后自动填入规范拉丁学名并显示中文名标签
- **整理位置**：已登记的菌株可在抽屉里「移动到… / 复制到…」到任意保种盒与格子；目标格被占用时会先提示，需再次确认才会覆盖
- **菌株总清单**：汇总全部保种盒的菌株记录，支持关键词、保种盒筛选与 5 种排序；点击任意一行直接跳转到对应保种盒并打开该格抽屉；可按当前筛选结果导出 CSV（UTF-8 BOM，Excel / WPS 直接打开）
- **全局搜索**：顶部搜索框（`Ctrl / ⌘ + K`），支持「全部保种盒 / 当前盒」范围，可按菌株名称、物种、备注、保藏日期、格号（1–81）或保种盒名检索
- **备份与恢复**：一键导出 / 导入 JSON 备份，导入失败自动回滚，不会破坏现有数据
- **响应式界面**：桌面、平板、手机浏览器均可使用

| 编辑菌株（整理位置 · 保藏天数） | 移动 / 复制（占用二次确认） |
| --- | --- |
| ![编辑菌株记录](docs/screenshots/drawer.png) | ![移动菌株](docs/screenshots/transfer.png) |

![物种下拉](docs/screenshots/species.png)

<img src="docs/screenshots/mobile-drawer.png" alt="手机端登记抽屉" width="300">

## 快速开始

环境要求：**Python 3**（只用标准库，无需安装任何依赖；已在 Python 3.13 + Chrome 上测试）。

### Windows：双击启动

双击目录里的 `启动菌藏.bat`，它会启动本地服务并自动打开浏览器页面 <http://127.0.0.1:8000/>。

> 使用期间请保持弹出的命令行窗口开启；关闭该窗口（或按 `Ctrl + C`）即停止服务。

### 命令行（Windows / macOS / Linux）

```bash
# Windows
python app.py

# macOS / Linux
python3 app.py
```

然后浏览器访问 <http://127.0.0.1:8000/>。

### 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `8000` | 监听端口；端口被占用时换一个即可，例如 `PORT=8010 python app.py` |
| `HOST` | `0.0.0.0` | 监听地址；只允许本机访问可设为 `127.0.0.1` |
| `STRAINBOX_DATA_DIR` | `./data` | 数据目录，首次运行会自动创建并生成 `strainbox.db` |

### 局域网访问（手机 / 平板）

默认监听 `0.0.0.0`，同一 Wi-Fi 下的手机、平板可以访问 `http://<电脑的局域网 IP>:8000`（首次访问时 Windows 防火墙弹窗请选择允许「专用网络」）。工具没有登录鉴权，同一网络内知道地址的人都能访问，请只在可信网络中使用；不需要时可设置 `HOST=127.0.0.1` 只允许本机访问。

## 数据与备份

- 所有数据保存在 `data/strainbox.db`（SQLite），已在 `.gitignore` 中排除，不会进入 Git 仓库
- 页面左下角 **导出备份** 会下载全部数据的 JSON 文件；**导入备份** 可从 JSON 还原
- 换电脑或多人共用：复制 `data/strainbox.db` 文件，或使用 JSON 备份导出 / 导入
- 备份文件名：`菌藏备份-YYYYMMDD-HHmm.json`；清单 CSV：`菌藏菌株清单-YYYYMMDD-HHmm.csv`

## 项目结构

```
.
├── app.py               # 零依赖 HTTP 服务 + SQLite + JSON API
├── public/              # 前端单页应用（原生 HTML / CSS / JS）
│   ├── index.html
│   ├── app.js
│   ├── styles.css
│   └── favicon.svg
├── 启动菌藏.bat          # Windows 一键启动器
├── docs/screenshots/    # README 截图
└── data/                # 运行时自动生成 strainbox.db（不纳入版本控制）
```

想增删物种下拉列表里的选项，编辑 `public/app.js` 中的 `SPECIES_OPTIONS` 数组即可（每项含中文名 `cn`、拉丁学名 `latin` 与检索别名 `aliases`）。

## 接口一览

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/api/health` | 健康检查 |
| `GET` | `/api/boxes` | 全部保种盒概览与统计 |
| `POST` | `/api/boxes` | 新建保种盒 |
| `GET` | `/api/boxes/<id>` | 保种盒详情（含 81 格记录） |
| `PATCH` | `/api/boxes/<id>` | 重命名 / 修改备注 |
| `DELETE` | `/api/boxes/<id>` | 删除保种盒（级联删除格子记录） |
| `PUT` | `/api/boxes/<id>/slots/<n>` | 登记或更新第 `n` 格（1–81） |
| `DELETE` | `/api/boxes/<id>/slots/<n>` | 清除第 `n` 格 |
| `POST` | `/api/boxes/<id>/slots/<n>/transfer` | 移动或复制到目标格（`mode: move \| copy`，占用未确认时返回 `409 target_occupied`） |
| `GET` | `/api/strains` | 全库菌株总清单 |
| `GET` | `/api/search?q=&boxId=` | 搜索（`q` 为空返回最近更新记录；带 `boxId` 限定单个保种盒） |
| `GET` | `/api/export` | 导出全部数据（JSON 备份） |
| `POST` | `/api/import` | 导入 JSON 备份 |