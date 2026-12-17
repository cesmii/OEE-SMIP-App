FROM oven/bun:1.4.4-alpine AS build
WORKDIR /build
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY . .
RUN bun run build

FROM oven/bun:1.4.4-alpine AS production
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /build/.output /app
EXPOSE 3000
CMD ["bun", "server/index.mjs"]
