# 吴昊个人博客

一个无需构建即可部署的响应式产品实践型个人网站，聚焦 B 端产品、AI、IoT 软硬件协同和端到端交付。包含精选案例、全部作品、实践文章、深色主题、文章目录与 RSS。

## 本地预览

直接打开 `index.html`，或在目录中启动任意静态文件服务。

## 部署

将本目录内容发布到 `ruanyi.top` 和 `www.ruanyi.top` 对应站点根目录即可。建议将两个域名都指向同一份文件，并选择其中一个作为规范域名做 301 跳转。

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
