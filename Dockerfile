# Root Dockerfile so Render (and Docker Compose) can build from the repo
# root without configuring a Root Directory. The backend in backend/ is
# used as-is.
FROM node:22-alpine
WORKDIR /app/backend
COPY backend/package*.json ./
RUN npm ci --omit=dev
COPY backend/src ./src
ENV NODE_ENV=production
EXPOSE 3000
CMD ["node", "src/index.js"]
