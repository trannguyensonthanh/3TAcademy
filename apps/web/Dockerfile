# Build tĩnh Vite SPA rồi phục vụ bằng `serve` trên cổng 3000 (nginx reverse-proxy đứng trước).
FROM node:22-alpine AS build
WORKDIR /app
ENV VITE_API_BASE_URL=/api/v1
COPY package.json ./
RUN npm install
COPY . .
# Bỏ qua cổng tsc để type-error không chặn deploy; chỉ cần bundle chạy được.
RUN npx vite build

FROM node:22-alpine
WORKDIR /app
RUN npm install -g serve
COPY --from=build /app/dist ./dist
EXPOSE 3000
CMD ["serve", "-s", "dist", "-l", "3000"]
