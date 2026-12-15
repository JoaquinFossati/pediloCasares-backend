# Backend (Express + Sequelize) - listo para Render/Fly/Railway/Docker
FROM node:20-alpine

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

COPY . .

ENV NODE_ENV=production
EXPOSE 3000

# Aplica migraciones y arranca
CMD ["npm", "run", "start:migrate"]
