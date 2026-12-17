# 吴昊个人博客

一个无需构建即可部署的响应式产品实践型个人网站，聚焦 B 端产品、AI、IoT 软硬件协同和端到端交付。包含精选案例、全部作品、实践文章、深色主题、文章目录与 RSS。

## 本地预览

直接打开 `index.html`，或在目录中启动任意静态文件服务。

## 部署

GitHub Pages 从 `1134despair-art.github.io` 仓库的 `main` 根目录发布。`CNAME` 绑定 `ruanyi.top`，`www.ruanyi.top` 统一跳转到此域名。根目录 `index.html` 是个人作品集首页。

作品集使用 `/projects/项目名称/` 作为分享入口。入口可以是静态 Demo，也可以跳转到各项目的实际部署地址。鲨鱼妹妹 App、鲨鱼妹妹运营后台和 BINSEN RAVEN 的静态产物分别位于 `projects/shark-app/`、`projects/shark-operations/` 和 `projects/raven-vehicle-control/`。更新这三项时需同步更新对应目录。原 `/codex/` 与 `/rj202607171700-yueye-demo8/` 保留兼容入口。

## 内容维护

- 首页精选案例：编辑 `index.html` 中的 `.selected-case`
- 全部作品：编辑 `works.html` 中的 `.project-card`
- 案例详情：编辑 `cases/` 目录下对应的 HTML 文件
- 问题类型与工作方式：编辑 `index.html` 中的 `.problem-grid` 和 `.workflow-list`
- 文章内容：编辑 `script.js` 中的 `articleContent`
- 样式与主题：编辑 `styles-v2.css` 顶部的颜色变量
- SEO：新增页面时同步维护页面元数据和 `sitemap.xml`
- RSS：新增文章时同步维护 `rss.xml`

## 兼职后台静态 Demo（2026-11-04）

入口：https://ruanyi.top/demos/jianzhi-admin/#/login

账号 admin，密码 123456。登录页支持填入演示账号，右上角支持恢复初始数据。所有数据和渠道结果为演示，独立于正式后端与小程序。

目录 `demos/jianzhi-admin/` 是已构建静态包，无需 GitHub Actions 或 Node 构建。更新时只替换此目录的构建文件，保留根目录博客、CNAME 和其他项目。使用相对资源路径和 Hash 路由。

## 兼职小程序静态 Demo（2026-11-04）

入口：https://ruanyi.top/demos/jianzhi-app/#/pages/login/login

点击“进入项目演示”，首次生成 34 条关联任务，随后保留当前浏览器中的进度。支持任务发布、报名、交付、协商取消、钱包结算与提现确认，所有资金与外部服务均为本地模拟。小程序与后台演示数据互相独立。

`demos/jianzhi-app/` 为完整 H5 构建产物，包含 112 个文件，使用相对资源路径与 Hash 路由。更新时整体替换此目录，保留博客与其他项目。
