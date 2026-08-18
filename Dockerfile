# 多阶段构建：第一阶段出 dist，第二阶段只留静态文件与 nginx。
# 最终镜像里没有 node、没有 node_modules，只有几十 KB 的静态资源。

# ── 构建 ──────────────────────────────────────────────
FROM node:22-alpine AS build

WORKDIR /app

# 先只拷依赖清单：源码改动不会让 npm ci 这一层缓存失效
COPY package.json package-lock.json ./
RUN npm ci

COPY . .
RUN npm run build

# ── 运行 ──────────────────────────────────────────────
FROM nginx:alpine

COPY --from=build /app/dist /usr/share/nginx/html
COPY docker/nginx.conf /etc/nginx/conf.d/default.conf

EXPOSE 80

# nginx 官方镜像自带 entrypoint，这里显式写出前台运行
CMD ["nginx", "-g", "daemon off;"]
