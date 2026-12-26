FROM node:22-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --from=build --chown=node:node /app/db ./db
COPY --from=build --chown=node:node /app/seed ./seed
COPY --from=build --chown=node:node /app/web ./web
COPY --from=build --chown=node:node /app/scripts/geo-import.mjs ./geo-import.mjs
COPY --from=build --chown=node:node /app/scripts/trip-check.mjs ./trip-check.mjs
COPY --from=build --chown=node:node /app/scripts/route-sample.mjs ./route-sample.mjs
COPY --from=build --chown=node:node /app/scripts/crews-check.mjs ./crews-check.mjs
COPY --from=build --chown=node:node /app/package.json ./
USER node
EXPOSE 3100
CMD ["node", "dist/src/main.js"]
