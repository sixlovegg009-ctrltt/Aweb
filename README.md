# Aweb 考研学习台

Aweb 使用独立账号。知识状态、日期任务、训练结果、笔记和附件均存入 MySQL，登录同一账号可以同步数据。新账号会载入相同的初始学习清单。单个账号的存档请求上限为 4 MB（含编码后的附件）。

## 本地启动

1. 安装 Node.js 24 和 MySQL，创建 `aweb` 数据库和专用数据库账号。首次启动需要该账号具备建表权限。
2. 将 `.env.example` 复制为 `.env`，按实际环境填写 `DATABASE_URL`。
3. 执行 `npm install` 和 `npm start`，打开 http://127.0.0.1:3000。

线上可从 GitHub 仓库部署到支持 Node.js 的主机，连接持久化 MySQL。同一 HTTPS 域名提供页面和 API，设置 `NODE_ENV=production`，按主机要求设置 `HOST` 与 `PORT`。生产入口应配置认证请求限速，并开启 MySQL 备份。GitHub Pages 只提供静态托管，服务端需要可运行 Node.js 的环境。
