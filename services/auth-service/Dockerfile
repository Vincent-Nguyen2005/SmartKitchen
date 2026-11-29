FROM node:20-alpine AS build
WORKDIR /app
# python3 / make / g++: argon2 (>= 0.4x, no node-pre-gyp) compiles its native module here when no musl prebuild is
# picked up. Build stage only: the runtime image gets the compiled module, not the toolchain.
RUN apk add --no-cache openssl python3 make g++
# node-gyp uses the headers this image already ships (/usr/local/include/node) instead of downloading them from
# unofficial-builds.nodejs.org on every build (that download timed out and broke the build).
ENV npm_config_nodedir=/usr/local
COPY package*.json ./
RUN node -e "const fs=require('fs'),f='package.json',b=fs.readFileSync(f);if(b[0]===0xef&&b[1]===0xbb&&b[2]===0xbf)fs.writeFileSync(f,b.subarray(3))"
RUN npm install
COPY . .
RUN node -e "const fs=require('fs'),f='package.json',b=fs.readFileSync(f);if(b[0]===0xef&&b[1]===0xbb&&b[2]===0xbf)fs.writeFileSync(f,b.subarray(3))"
RUN node -e "const fs=require('fs'),f='prisma/schema.prisma',b=fs.readFileSync(f);if(b[0]===0xef&&b[1]===0xbb&&b[2]===0xbf)fs.writeFileSync(f,b.subarray(3))"
RUN if [ -f prisma/schema.prisma ] && grep -Eq '^[[:space:]]*model[[:space:]]+[[:alnum:]_]+[[:space:]]*\{' prisma/schema.prisma; then npx --no-install prisma generate; else echo "No Prisma models found; skipping generate"; fi
RUN npm run build
RUN npm prune --omit=dev

FROM node:20-alpine AS runtime
WORKDIR /app
RUN apk add --no-cache openssl
ENV NODE_ENV=production
COPY --chown=node:node --from=build /app/package*.json ./
COPY --chown=node:node --from=build /app/node_modules ./node_modules
COPY --chown=node:node --from=build /app/dist ./dist
COPY --chown=node:node --from=build /app/prisma ./prisma
EXPOSE 4001
USER node
CMD ["sh", "-c", "npx --no-install prisma migrate deploy && npm start"]
