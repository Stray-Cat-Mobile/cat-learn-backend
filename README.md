# Cat-learn Backend API

Backend độc lập (Node.js + Express + TypeScript) phục vụ ứng dụng **Cat-learn** (Web PWA & iOS Native):

- **Gemini AI Proxy** (`/api/ai/chat`, `/api/ai/generate`): giữ `GEMINI_API_KEY` an toàn trên server, app Web/iOS gọi thẳng không cần nhập key ở máy khách.
- **MongoDB Sync** (`/api/bootstrap`, `/api/import`, `/api/curriculum`): đồng bộ tiến độ học tập (SRS, flashcard, lịch sử, streak, lộ trình level `currentLevelByTrack`) và kho bài học đa cấp độ giữa Web và iOS cho 1 người dùng mặc định (`default`).
- **ElevenLabs TTS Proxy** (`/api/tts/elevenlabs`): hỗ trợ giọng đọc neural (nhận key từ client hoặc fallback `ELEVENLABS_API_KEY` trên server).

---

## 1. Biến môi trường (`.env`)

Tạo file `.env` từ mẫu `.env.example` (không commit `.env` lên git):

```env
PORT=3000
GEMINI_API_KEY=AIza...
GEMINI_MODEL=gemini-2.5-flash
MONGODB_URI=mongodb+srv://<username>:<password>@<cluster>.mongodb.net/?retryWrites=true&w=majority&appName=CatLearn
MONGODB_DB=cat_learn
ELEVENLABS_API_KEY=
CORS_ORIGIN=*
API_AUTH_TOKEN=your_strong_random_token
AI_RATE_LIMIT_PER_MIN=30
TRUST_PROXY=false
```

> **Bảo mật & Rate Limit:**
> - `API_AUTH_TOKEN`: bảo vệ toàn bộ endpoint `/api/*` bằng header `Authorization: Bearer <token>` (trừ `OPTIONS` và `GET /api/health`). Ở môi trường production (`NODE_ENV=production`), server sẽ trả `503` nếu chưa cấu hình `API_AUTH_TOKEN` (trừ khi đặt rõ `ALLOW_UNAUTHENTICATED_API=true`).
> - `AI_RATE_LIMIT_PER_MIN`: giới hạn số request `/api/ai/*` mỗi IP trong cửa sổ cố định 60 giây (mặc định `30`).
> - `TRUST_PROXY`: mặc định `false` (dùng IP socket trực tiếp). Đặt `true` (hoặc số hop nguyên dương, ví dụ `2`) khi chạy sau Nginx/Caddy/Render để Express đọc IP từ phần tử bên phải `X-Forwarded-For` và bỏ qua `CF-Connecting-IP` giả mạo. Chỉ đặt `cloudflare` khi đứng sau Cloudflare Tunnel/Proxy để đọc `CF-Connecting-IP`.
> - **MongoDB Atlas:** Vào **MongoDB Atlas → Network Access → Add IP Address** và thêm IP của server deploy (hoặc `0.0.0.0/0` nếu deploy trên nền tảng dùng IP động như Render/Railway).

---

## 2. Cách Deploy lên Server của bạn

### Cách A: Deploy bằng Docker Compose (Khuyên dùng cho VPS / Ubuntu)

```bash
git clone https://github.com/Stray-Cat-Mobile/cat-learn-backend.git
cd cat-learn-backend
cp .env.example .env
nano .env   # điền GEMINI_API_KEY và MONGODB_URI

docker compose up -d --build
```

Xem log:
```bash
docker compose logs -f
```

### Cách B: Deploy trực tiếp bằng Node.js + PM2 trên VPS

Yêu cầu **Node.js >= 20**:

```bash
git clone https://github.com/Stray-Cat-Mobile/cat-learn-backend.git
cd cat-learn-backend
cp .env.example .env
nano .env   # điền GEMINI_API_KEY và MONGODB_URI

npm install
npm run build

# Chạy bằng PM2 để tự restart khi khởi động lại server
npm install -g pm2
pm2 start dist/index.js --name cat-learn-backend
pm2 save
pm2 startup
```

### Cách C: Deploy lên Render / Railway / Coolify / Dokploy

1. Kết nối trực tiếp repo `https://github.com/Stray-Cat-Mobile/cat-learn-backend`.
2. Nếu dùng **Render**, repo có sẵn `render.yaml` (Blueprint) hoặc cấu hình thủ công:
   - **Build Command**: `npm install && npm run build`
   - **Start Command**: `npm start`
   - **Health Check Path**: `/api/health`
3. Thêm các Environment Variables:
   - `GEMINI_API_KEY`
   - `GEMINI_MODEL=gemini-2.5-flash`
   - `MONGODB_URI`
   - `MONGODB_DB=cat_learn`
   - `CORS_ORIGIN=*`
   - `API_AUTH_TOKEN` (khuyến nghị đặt chuỗi ngẫu nhiên mạnh — `render.yaml` đã khai báo sẵn với `sync: false`)
   - `AI_RATE_LIMIT_PER_MIN=30`
   - `TRUST_PROXY=true` (Render chạy sau reverse proxy)

### Cấu hình HTTPS (bắt buộc cho app iOS & Web PWA)

Trên VPS, trỏ domain (ví dụ `api.yourdomain.com`) về IP server và dùng **Caddy** hoặc **Nginx + Certbot** để reverse proxy về `http://127.0.0.1:3000`:

Ví dụ **Caddy** (`/etc/caddy/Caddyfile` — tự cấp SSL Let's Encrypt):
```caddy
api.yourdomain.com {
    reverse_proxy 127.0.0.1:3000
}
```

Ví dụ **Nginx**:
```nginx
server {
    server_name api.yourdomain.com;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```
Sau đó chạy `sudo certbot --nginx -d api.yourdomain.com`.

---

## 3. Kiểm tra sau khi Deploy

Giả sử Backend URL của bạn là `https://api.yourdomain.com`:

### Kiểm tra sức khỏe server, MongoDB và Gemini:
```bash
curl https://api.yourdomain.com/api/health
```
Kết quả chuẩn khi mọi thứ sẵn sàng:
```json
{
  "ok": true,
  "status": "ok",
  "db": "mongodb",
  "profileCount": 1,
  "curriculumCount": 1,
  "geminiConfigured": true,
  "elevenLabsConfigured": false,
  "authRequired": true
}
```

### Test gọi Gemini AI Tutor qua server:
```bash
curl -X POST https://api.yourdomain.com/api/ai/chat \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <API_AUTH_TOKEN>" \
  -d '{"track":"jlpt","message":"Giải thích ngắn gọn mẫu câu ～わけにはいかない","translationLang":"Vietnamese"}'
```

---

## 4. Gắn Backend URL vào App Cat-learn

Sau khi có URL (ví dụ `https://api.yourdomain.com` — **không** có dấu `/` ở cuối):

### Trên App iOS (Cat-learn)
1. Mở app → tab **Settings**.
2. Ở mục **Cloud Sync (MongoDB)** (hoặc **AI Tutor → Settings**), nhập **Server URL**:
   `https://api.yourdomain.com`
3. Nếu server có bật `API_AUTH_TOKEN`, nhập cùng token đó vào ô **API Auth Token** (app sẽ tự gửi header `Authorization: Bearer <token>`).
4. Bấm **Check Health** / **Sync Now** → thấy trạng thái `MongoDB` và `Server Gemini Ready` là xong (không cần nhập `GEMINI_API_KEY` trên điện thoại nữa).

### Trên App Web / PWA (Cat-learn)
- **Cách 1 (Trong giao diện app):** Mở tab **Settings → Cloud Sync (MongoDB)** → nhập **Backend Server URL** là `https://api.yourdomain.com` và (nếu có bật xác thực) nhập **API Auth Token** trùng với `API_AUTH_TOKEN` trên server → bấm **Save URL & Sync**.
- **Cách 2 (Cố định sẵn lúc build Web):** Đặt biến môi trường `VITE_API_BASE_URL=https://api.yourdomain.com` khi build `Cat-learn` (Vercel / Netlify / Cloudflare Pages).

---

## 5. Danh sách API Endpoints

| Method | Endpoint | Mô tả |
|---|---|---|
| `GET` | `/` | Thông tin service & danh sách endpoints |
| `GET` | `/api/health` | Kiểm tra kết nối MongoDB & trạng thái `geminiConfigured` |
| `GET` | `/api/curriculum` | Lấy kho bài học đa cấp độ (JLPT N5–N1, TOEIC 450–900, HSK 1–6, TOPIK I–II) |
| `PUT` | `/api/curriculum/grammar/:id` | Cập nhật/thêm 1 mục ngữ pháp vào MongoDB |
| `POST` | `/api/curriculum/sync` | Ghi đè/đồng bộ cả bộ giáo trình lên MongoDB |
| `GET` | `/api/bootstrap` | Lấy toàn bộ tiến độ học tập (header tùy chọn `X-Profile-Id`, mặc định `default`) |
| `POST` | `/api/import` | Lưu toàn bộ tiến độ học tập (`ProgressBackupPayload` v2) lên MongoDB |
| `POST` | `/api/ai/chat` | Chat với AI Tutor (Gemini) |
| `POST` | `/api/ai/generate` | Tạo Flashcards / Quiz / Daily News theo cấp độ bằng Gemini |
| `POST` | `/api/tts/elevenlabs` | Proxy tạo audio MP3 qua ElevenLabs |
