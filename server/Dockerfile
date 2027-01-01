FROM node:24-alpine

WORKDIR /app

# Create data directory for database
RUN mkdir -p /app/data

COPY package*.json ./

RUN npm ci --omit=dev

COPY . .

EXPOSE 3001 1234

CMD ["npm", "start"]
