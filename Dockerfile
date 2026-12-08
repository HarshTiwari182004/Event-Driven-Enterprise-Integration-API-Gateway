FROM node:22-alpine AS ui-builder
WORKDIR /app
COPY package*.json ./
COPY web/package*.json ./web/
RUN npm --prefix web ci
COPY web ./web
RUN node ./web/node_modules/vite/bin/vite.js build web

FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=4000
COPY package*.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY --from=ui-builder /app/web/dist ./web/dist
EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=3s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:4000/api/v1/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "src/server.js"]
