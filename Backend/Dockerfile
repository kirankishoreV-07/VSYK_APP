# Runs the VSYK backend on any container host (Railway, Northflank, Render, Fly).
# All settings come from the host's environment variables; see .env.example.
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --include=dev
COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY report-assets ./report-assets
USER node
EXPOSE 5000
CMD ["node", "dist/server.js"]
