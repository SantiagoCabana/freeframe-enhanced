# Sidecar de ingesta de HLS para FreeFrame.
#
# Imagen chica a proposito: este servicio escribe en la base de produccion,
# asi que cuanta menos superficie tenga, mejor.

FROM node:20-alpine

WORKDIR /app

# Se copian primero los manifiestos para aprovechar la cache de capas: si el
# codigo cambia pero las dependencias no, no se reinstala nada.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY src ./src

# El usuario 'node' ya viene en la imagen oficial. Correr como root un servicio
# expuesto a internet no tiene ninguna justificacion.
USER node

ENV NODE_ENV=production
ENV PORT=8100

EXPOSE 8100

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 8100) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "src/server.js"]
