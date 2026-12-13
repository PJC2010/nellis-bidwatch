FROM node:24-bookworm-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build
# Optional but recommended for live mode: headless Chromium generates the
# reCAPTCHA Enterprise tokens the site expects on authenticated writes.
RUN npx playwright install chromium --with-deps || true
ENV NODE_ENV=production
ENV PORT=3000
EXPOSE 3000
CMD ["npm", "start"]
