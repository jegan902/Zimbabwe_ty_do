# Hướng dẫn triển khai production — Zimbabwe_ty_do (Digishop)

Tài liệu này liệt kê **mọi thứ cần có** để đưa ứng dụng lên production: hạ tầng, biến môi trường,
database, Redis, reverse proxy, quy trình deploy, kiểm tra sau deploy và việc vận hành định kỳ.

> Đọc kèm: [.env.example](.env.example) (mẫu biến môi trường), [BAO_CAO_DANH_GIA.md](BAO_CAO_DANH_GIA.md)
> (đánh giá kỹ thuật + nợ kỹ thuật), [LUONG_MUA_HANG.md](LUONG_MUA_HANG.md) (luồng nghiệp vụ).

---

## 0. Tóm tắt: production cần đúng 5 thành phần

| #   | Thành phần                                     | Bắt buộc | Ghi chú                                                                                 |
| --- | ---------------------------------------------- | -------- | --------------------------------------------------------------------------------------- |
| 1   | **Node.js 24** + app Next.js 16 (`next start`) | Có       | CI dùng Node 24; không chạy `next dev` trên production                                  |
| 2   | **PostgreSQL 16**                              | Có       | Nơi giữ tiền, đơn, tồn kho — phải backup                                                |
| 3   | **Redis 7**                                    | Có       | Rate limit **fail-closed** + lock worker + cache; Redis chết là chặn đăng nhập/nạp tiền |
| 4   | **Reverse proxy HTTPS** (nginx/Caddy + TLS)    | Có       | Cookie phiên đặt `secure` ở production → chạy HTTP thuần sẽ **không đăng nhập được**    |
| 5   | **Uptime monitor** gọi `GET /api/health`       | Nên có   | 200 = ok, 503 = degraded/error                                                          |

### Mô hình chạy được / không chạy được

| Mô hình                                    | Hỗ trợ          | Lý do                                                                                                                        |
| ------------------------------------------ | --------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| 1 VPS/container chạy lâu dài (khuyến nghị) | ✅              | Worker đồng bộ chạy trong process, SSE bus trong RAM                                                                         |
| Nhiều container sau load balancer          | ⚠️ Một phần     | Được, nhưng **chỉ 1 instance** được bật `SYNC_WORKER_ENABLED`; realtime chỉ tới client cùng instance (chưa có Redis pub/sub) |
| Serverless (Vercel/Lambda)                 | ❌ Chưa phù hợp | Không giữ được timer worker, SSE trong RAM, kết nối DB pool bị đóng liên tục                                                 |

> `next.config.ts` đặt `experimental.cpus: 1`: phần render của Next chạy đơn luồng. Năng lực phục vụ
> catalog chủ yếu nằm ở **pool Postgres** và **số lõi của Postgres**, không phải số lõi của Node.

---

## 1. Checklist trước khi deploy

```bash
npm ci                 # postinstall tự chạy `prisma generate`
npm run typecheck      # tsc --noEmit
npm test               # 124 unit test
npm run lint           # eslint
npm run build          # BẮT BUỘC build lại trên máy/CI, không copy .next từ máy dev
```

- [ ] `.env` production đã điền đủ mục **Bắt buộc** ở bên dưới, file quyền `600`, **không commit**.
- [ ] `NODE_ENV=production` (đặt trong `.env` hoặc service manager).
- [ ] `DATABASE_URL` trỏ DB production, user **không phải** superuser.
- [ ] `REDIS_URL` trỏ Redis production, đã đặt `requirepass` và bind loopback.
- [ ] Đã chạy `npm run db:migrate` (áp migration) **trước** khi `npm run start`.
- [ ] Lần cài đầu tiên: đã chạy `npm run db:seed` để tạo admin + settings.
- [ ] Domain đã trỏ về server, TLS hợp lệ (Let's Encrypt/Caddy tự động).
- [ ] `NEXT_PUBLIC_APP_URL` là URL **https** thật (dùng cho link trong email và QR thanh toán).
- [ ] Webhook SePay đã đăng ký `https://<domain>/api/webhooks/payment`.
- [ ] Firewall: chỉ mở 80/443; 3000/5432/6379 chỉ loopback.

---

## 2. Biến môi trường

### 2.1 Bắt buộc — thiếu là hỏng hoặc fail-closed

| Biến                  | Giá trị production                                                | Cách sinh / ghi chú                                                                                                                                                                                                                                |
| --------------------- | ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`            | `production`                                                      | Bật cookie `secure`, HSTS, ẩn log debug                                                                                                                                                                                                            |
| `DATABASE_URL`        | `postgresql://user:pass@127.0.0.1:5432/marketplace?schema=public` | `postgresql://` (không `sslmode=disable` khi DB ở máy khác)                                                                                                                                                                                        |
| `REDIS_URL`           | `redis://:MAT_KHAU@127.0.0.1:6379/0`                              | Có mật khẩu; app **không** lưu secret trong code                                                                                                                                                                                                   |
| `SESSION_SECRET`      | chuỗi ≥ 32 ký tự                                                  | `openssl rand -base64 48`. Thiếu → chặn đăng nhập. Đổi → toàn bộ phiên cũ bị huỷ                                                                                                                                                                   |
| `ENCRYPTION_KEY`      | đúng **64 ký tự hex**                                             | `openssl rand -hex 32`. Dùng mã hoá credential NCC + bản sao API key. Thiếu → app vẫn chạy nhưng **suy khoá từ `SESSION_SECRET`** và ghi log lỗi mỗi lần boot; khi đó đổi `SESSION_SECRET` sẽ làm mất dữ liệu đã mã hoá. **Đặt ngay từ ngày đầu.** |
| `NEXT_PUBLIC_APP_URL` | `https://shop.example.com`                                        | Không có dấu `/` cuối. Sai → link email/QR trỏ sai                                                                                                                                                                                                 |

### 2.2 Thanh toán (nếu bán hàng thật)

| Biến                         | Ghi chú                                                                                                                       |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `SEPAY_WEBHOOK_SECRET`       | **Bắt buộc** để verify HMAC-SHA256. Thiếu **cả** secret và API key → webhook trả **503** và **không cộng tiền** (fail-closed) |
| `SEPAY_API_KEY`              | Dùng khi SePay xác thực bằng API key thay vì chữ ký                                                                           |
| `VIETQR_BANK_BIN`            | Mặc định `970422` (MBBank). Sai BIN → khách quét ra sai ngân hàng                                                             |
| `VIETQR_BANK_ACCOUNT_NUMBER` | Số tài khoản nhận tiền. Mặc định `0000000000` — **phải đổi**                                                                  |
| `VIETQR_BANK_ACCOUNT_NAME`   | Tên chủ tài khoản hiển thị trên QR                                                                                            |

Đăng ký webhook trên dashboard SePay: `https://<domain>/api/webhooks/payment` (phải là HTTPS công khai).

### 2.3 Connection pool Postgres (rất quan trọng khi đông người)

| Biến                               | Mặc định | Production gợi ý                             |
| ---------------------------------- | -------- | -------------------------------------------- |
| `DATABASE_POOL_MAX`                | `10`     | 1 instance: 10–20. 4 instance: 8–10/instance |
| `DATABASE_POOL_CONNECT_TIMEOUT_MS` | `10000`  | Giữ 10s. `0` = chờ vô hạn = request treo     |
| `DATABASE_POOL_IDLE_TIMEOUT_MS`    | `30000`  | 30–60s                                       |

**Công thức bắt buộc:**

```
(số instance app) × DATABASE_POOL_MAX + (worker:sync nếu chạy riêng) × pool + ~10 dự phòng
    <  max_connections của Postgres
```

Vượt ngưỡng → request nhận `503 DATABASE_BUSY` (không treo), nhưng khách vẫn thấy lỗi. Thiếu connection
cũng làm health check fail.

### 2.4 Bảo mật

| Biến                       | Ghi chú                                                                                                                 |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `TRUST_PROXY`              | `true` **chỉ khi** chạy sau nginx/Cloudflare có ghi đè `X-Forwarded-For`. Đặt sai → kẻ tấn công giả IP để né rate limit |
| `ADMIN_2FA_REQUIRED`       | Production **mặc định bật**. Admin chưa enroll vẫn đăng nhập được nhưng mọi API quản trị trả 403                        |
| `TWO_FACTOR_ISSUER`        | Tên hiện trong app Authenticator, vd `Digishop`                                                                         |
| `ARGON2_SECRET`            | Pepper cho mật khẩu. **Đặt ngay từ đầu** — đổi sau đó sẽ làm mọi mật khẩu cũ không verify được                          |
| `SSE_MAX_STREAMS_PER_USER` | Mặc định `3`                                                                                                            |
| `SSE_MAX_STREAMS_PER_IP`   | Mặc định `25`. Tăng nếu nhiều khách chung IP NAT (quán net, văn phòng)                                                  |

### 2.5 Worker & đối soát

| Biến                                 | Mặc định | Ghi chú                                                                                |
| ------------------------------------ | -------- | -------------------------------------------------------------------------------------- |
| `SYNC_WORKER_ENABLED`                | `true`   | **Chỉ một** process được `true`. Scale nhiều instance → `false` ở các instance còn lại |
| `SYNC_WORKER_TICK_MS`                | `30000`  | Nhịp quét                                                                              |
| `HEALTH_EXPECT_SYNC_WORKER`          | `true`   | Đặt `false` nếu không chạy worker (health sẽ không báo lỗi thiếu heartbeat)            |
| `ORDER_STUCK_MINUTES`                | `10`     | Ngưỡng đơn bị coi là kẹt → cảnh báo admin                                              |
| `SYNC_MAX_DEACTIVATION_RATIO`        | `0.3`    | Chống "sync làm trống gian hàng"                                                       |
| `SYNC_MIN_CATALOG_SIZE`              | `10`     | Catalog nhỏ hơn ngưỡng này bỏ qua kiểm tra tỉ lệ                                       |
| `BALANCE_REFRESH_CONCURRENCY`        | `4`      | Số NCC gọi song song khi "Kiểm tra số dư" (tối đa 10)                                  |
| `BALANCE_REFRESH_TIMEOUT_MS`         | `8000`   | Timeout mỗi lời gọi profile NCC                                                        |
| `BALANCE_REFRESH_FRESHNESS_MINUTES`  | `5`      | Bỏ qua NCC vừa kiểm tra trong X phút                                                   |
| `BALANCE_REFRESH_BREAKER_MINUTES`    | `15`     | Bỏ qua NCC đang ERROR trong X phút                                                     |
| `BALANCE_REFRESH_WORKER_CONCURRENCY` | `1`      | Số job song song trong worker BullMQ                                                   |
| `LOG_RETENTION_DAYS`                 | `30`     | `SupplierApiLog`                                                                       |
| `SYNC_LOG_RETENTION_DAYS`            | `90`     | `SupplierSyncLog` đã kết thúc                                                          |
| `PAYMENT_WEBHOOK_RETENTION_DAYS`     | `180`    | `PaymentWebhook` đã xử lý                                                              |

### 2.6 Email / cảnh báo

| Biến                                                            | Ghi chú                                                                                                                                    |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | Thiếu cấu hình: dev in OTP ra console, production **chỉ ghi log lỗi** → khách không đặt lại được mật khẩu. Bắt buộc nếu mở "Quên mật khẩu" |
| `ADMIN_ALERT_EMAIL`                                             | Email nhận cảnh báo vận hành, nhiều địa chỉ cách nhau dấu phẩy                                                                             |
| `BALANCE_ALERT_REPEAT_MINUTES`                                  | Mặc định `1440` (1 ngày)                                                                                                                   |

> Danh sách email cảnh báo và chu kỳ nhắc còn chỉnh được trong `/admin/suppliers → Cài đặt cảnh báo`
> (giá trị DB ưu tiên hơn env).

### 2.7 Chỉ dùng lần đầu (seed)

| Biến                                        | Ghi chú                                               |
| ------------------------------------------- | ----------------------------------------------------- |
| `ADMIN_EMAIL`                               | Tài khoản admin do seed tạo, **chỉ khi chưa tồn tại** |
| `ADMIN_PASSWORD`                            | Thiếu ở production → seed **bỏ qua** bước tạo admin   |
| `SUPPLIER_QUANGVINH_BASE_URL` / `_API_KEY`  | Seed NCC; sau đó sửa được trong `/admin/suppliers`    |
| `SUPPLIER_SHOPFB2027_BASE_URL` / `_API_KEY` | Như trên                                              |

### 2.8 Tuỳ chọn

| Biến                   | Ghi chú                                   |
| ---------------------- | ----------------------------------------- |
| `CHECKPOINT_DISABLE=1` | Tắt telemetry của Next CLI (CI đang dùng) |

---

## 3. PostgreSQL

1. **Phiên bản 16** (khớp `docker-compose.yml` và CI).
2. Tạo **user riêng** cho app, không dùng `postgres`:

   ```sql
   CREATE ROLE shop_app LOGIN PASSWORD '<mật khẩu mạnh>';
   CREATE DATABASE marketplace OWNER shop_app;
   ```

3. Cấu hình gợi ý cho VPS 4 GB RAM / 2 vCPU:

   ```
   max_connections = 100          # phải > tổng pool + 10
   shared_buffers = 1GB
   effective_cache_size = 3GB
   work_mem = 16MB
   maintenance_work_mem = 256MB
   timezone = 'Asia/Ho_Chi_Minh'
   log_min_duration_statement = 500ms
   ```

4. **Áp migration** mỗi lần deploy: `npm run db:migrate` (= `prisma migrate deploy` + `db:check`).
   - Bước `db:check` (`prisma migrate diff --exit-code`) **fail deploy** nếu `schema.prisma` có field/index
     chưa được migrate — nhờ vậy không bao giờ lọt lỗi `P2022: column does not exist` ra production.
   - **Không** dùng `prisma migrate dev` trên production.
   - Migration tạo index trên bảng lớn nên chạy `CREATE INDEX CONCURRENTLY` bằng tay, sau đó
     `prisma migrate resolve --applied <tên_migration>`.
5. **Backup**: `pg_dump -Fc` hằng ngày + giữ 14–30 bản; nếu được thì bật WAL archiving (PITR).
   **Phải thử restore** ít nhất một lần — backup chưa restore thử thì chưa tính là có backup.
6. **Tìm kiếm**: truy vấn tìm kiếm dùng `ILIKE`. Khi catalog > vài nghìn SKU nên bật:

   ```sql
   CREATE EXTENSION IF NOT EXISTS pg_trgm;
   CREATE INDEX CONCURRENTLY product_name_trgm_idx
     ON "Product" USING gin (name gin_trgm_ops);
   ```

7. Nếu đặt PgBouncer trước Postgres: dùng **transaction pooling** và kiểm tra kỹ chế độ
   prepared statement với `pg` (test lại toàn bộ luồng tiền trên staging trước khi lên thật).

---

## 4. Redis

Ứng dụng dùng Redis cho: rate limit (**fail-closed**), lock phân tán (`withLock`), cache catalog 60s,
heartbeat worker, và queue BullMQ.

```
requirepass <mật khẩu mạnh>
bind 127.0.0.1 -::1
maxmemory 512mb
maxmemory-policy noeviction     # KHÔNG dùng allkeys-lru: mất key rate limit/lock là mất an toàn
appendonly yes
appendfsync everysec
```

- [ ] `maxmemory-policy noeviction` — quan trọng nhất. Bị evict key rate limit = vô hiệu hoá giới hạn truy cập.
- [ ] `appendonly yes` để lock/heartbeat không mất khi restart.
- [ ] Không publish 6379 ra ngoài loopback.
- [ ] Nếu Redis chết: đăng nhập, nạp tiền, đặt hàng đều trả `503 RATE_LIMIT_UNAVAILABLE` (cố ý fail-closed).
      Vì vậy phải giám sát Redis như giám sát DB.
- [ ] Không dùng chung Redis với ứng dụng khác (BullMQ và app dùng chung `REDIS_URL`).

---

## 5. Reverse proxy + TLS (nginx mẫu)

```nginx
server {
    listen 80;
    server_name shop.example.com;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl http2;
    server_name shop.example.com;

    ssl_certificate     /etc/letsencrypt/live/shop.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/shop.example.com/privkey.pem;

    # App tự giới hạn body: JSON 256KB, webhook 512KB, upload kho tài khoản 5MB.
    # Proxy phải mở lớn hơn mức 5MB, nếu không upload kho sẽ bị chặn ở 413.
    client_max_body_size 6m;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host              $host;
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;

        # SSE (/api/realtime) cần tắt buffer và timeout dài, nếu không stream bị cắt
        proxy_buffering off;
        proxy_cache off;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
    }
}
```

- Với cấu hình trên, đặt `TRUST_PROXY=true` để app lấy IP thật từ `X-Forwarded-For`.
- Ứng dụng đã tự gắn CSP, HSTS (`max-age=2 năm; includeSubDomains; preload`), `X-Frame-Options: DENY`,
  `nosniff`, `Referrer-Policy`. **Không** gắn trùng ở proxy.
- Cảnh báo HSTS `preload`: chỉ giữ khi **mọi** subdomain đều chạy HTTPS. Nếu còn subdomain HTTP nội bộ,
  giảm xuống `max-age=31536000` không `includeSubDomains`.

---

## 6. Quy trình deploy

```bash
# 1) Cập nhật mã nguồn
git pull

# 2) Cài dependency (postinstall chạy prisma generate)
npm ci

# 3) Build — KHÔNG chạy khi `next dev` đang chạy (làm hỏng .next/dev)
npm run build

# 4) Áp migration TRƯỚC khi khởi động bản mới
npm run db:migrate

# 5) Khởi động
npm run start          # hoặc: pm2 start npm --name shop -- run start
```

Lần cài **đầu tiên** trên DB rỗng: thêm `npm run db:seed` (hoặc `npm run db:setup` = migrate + seed).

### Chạy bằng systemd (ví dụ)

```ini
[Unit]
Description=Digishop Next.js
After=network.target postgresql.service redis-server.service

[Service]
WorkingDirectory=/srv/digishop
EnvironmentFile=/srv/digishop/.env
ExecStart=/usr/bin/npm run start
Restart=always
RestartSec=5
User=shop
Group=shop

[Install]
WantedBy=multi-user.target
```

### Khi scale nhiều instance

| Việc                | Cách làm                                                                                             |
| ------------------- | ---------------------------------------------------------------------------------------------------- |
| Worker đồng bộ      | Chỉ **1** instance `SYNC_WORKER_ENABLED=true`; hoặc tắt hết và chạy riêng `npm run worker:sync`      |
| `DATABASE_POOL_MAX` | Chia nhỏ theo công thức ở mục 2.3                                                                    |
| Realtime SSE        | Hiện **chỉ hoạt động trong 1 instance** (bus nằm trong RAM). Cần Redis pub/sub trước khi scale ngang |
| Bộ đếm SSE          | Nằm trong RAM từng process → giới hạn thực tế = cấu hình × số instance                               |
| Migration           | Chạy 1 lần duy nhất, trước khi rollout                                                               |

---

## 7. Kiểm tra sau deploy (smoke test)

```bash
BASE=https://shop.example.com

curl -s -o /dev/null -w "health %{http_code}\n"   $BASE/api/health
curl -s -o /dev/null -w "home   %{http_code}\n"   $BASE/
curl -s -o /dev/null -w "old    %{http_code}\n"   $BASE/products      # phải 308 → /
curl -s                $BASE/api/health | head -c 400
```

Checklist thủ công:

- [ ] `/api/health` trả **200**, `checks.database.ok = true`, `checks.redis.ok = true`,
      `checks.syncWorker.ok = true`, `checks.catalog.suppliersWithLastError = 0`.
- [ ] Trang chủ `/` hiển thị catalog; `/products` redirect 308 về `/`; `/products/<slug>` mở được.
- [ ] Đăng ký → đăng nhập → ví tạo tự động.
- [ ] Tạo lệnh nạp → QR hiện đúng số tài khoản + nội dung `NAP...`.
- [ ] Webhook: gửi thử 1 giao dịch nhỏ từ SePay → ví tăng đúng số tiền, có bút toán `DEPOSIT`.
      Nếu webhook trả 503 → kiểm tra `SEPAY_WEBHOOK_SECRET`.
- [ ] Mua 1 sản phẩm: tiền bị giữ → đơn `SUCCESS` → credential hiển thị; admin thấy đơn trong `/admin/orders`.
- [ ] Admin: đăng nhập, enroll 2FA tại `/admin/security`, gọi thử 1 API quản trị.
- [ ] SSE: mở catalog ở 2 tab, admin đổi trạng thái sản phẩm → cả 2 tab tự cập nhật.
- [ ] Log không có `ENCRYPTION_KEY chưa được cấu hình`, `DATABASE_BUSY`, `RATE_LIMIT_UNAVAILABLE`.
- [ ] Monitor bên ngoài đã trỏ `/api/health`, cảnh báo khi 2 lần ping liên tiếp trả 503.

---

## 8. Vận hành định kỳ

| Chu kỳ             | Việc                                                                                                   |
| ------------------ | ------------------------------------------------------------------------------------------------------ |
| Hằng ngày          | Xem `/api/health`, log lỗi, số đơn kẹt (`PROCESSING`/`RECONCILIATION`), cảnh báo số dư NCC             |
| Hằng tuần          | Kiểm tra `PaymentWebhook` chưa `processed`, đối soát tiền vào ngân hàng vs ví                          |
| Hằng tháng         | `npm audit --omit=dev --audit-level=high`; rà user/API key không dùng; thử **restore backup**          |
| Khi đổi secret     | Xem mục 9                                                                                              |
| Trước mùa cao điểm | Đo lại pool theo công thức 2.3, kiểm tra index (`pg_stat_user_indexes`), bật `pg_trgm` nếu catalog lớn |

### Log

- Logger là `pino` ghi JSON ra stdout → thu bằng `journald` / Docker log driver / agent.
- Không ghi log ra file trong container; không log payload webhook thô ở mức `info`.

---

## 9. Xoay khoá & xử lý khẩn cấp

| Tình huống                           | Lệnh / cách xử lý                                                                                                                                                    |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Đổi `ENCRYPTION_KEY` (đã có dữ liệu) | `OLD_ENCRYPTION_KEY=<khoá cũ> npm run db:reencrypt-secrets` (hoặc `OLD_KEY_FROM_SESSION_SECRET=true`). Bỏ bước này → sync NCC lỗi 401, partner mất quyền đọc lại key |
| Đổi `SESSION_SECRET`                 | Hợp lệ nhưng **đăng xuất toàn bộ** người dùng (token HMAC cũ hết hiệu lực)                                                                                           |
| Đổi `ARGON2_SECRET`                  | ❌ Không làm sau khi đã có user — mọi mật khẩu cũ không verify được                                                                                                  |
| Admin mất thiết bị 2FA               | `npm run admin:reset-2fa -- admin@example.com` (chạy trên server, thu hồi toàn bộ session)                                                                           |
| Nghi lộ API key partner              | Admin thu hồi/cấp lại trong `/admin/users` hoặc user tự regenerate ở `/account`                                                                                      |
| Redis sập                            | Khôi phục Redis trước — mọi thao tác cần rate limit sẽ trả 503 cho tới khi Redis sống lại                                                                            |
| Quá tải DB                           | Tăng `DATABASE_POOL_MAX` **trong giới hạn** `max_connections`, hoặc thêm index; kiểm tra log `P2024/P2028`                                                           |

---

## 10. Lỗi production thường gặp

| Triệu chứng                                                    | Nguyên nhân thường gặp                                                      | Cách sửa                                              |
| -------------------------------------------------------------- | --------------------------------------------------------------------------- | ----------------------------------------------------- |
| Đăng nhập xong vẫn như khách                                   | Chạy HTTP nhưng `NODE_ENV=production` → cookie `secure` bị bỏ               | Bắt buộc HTTPS                                        |
| `503 RATE_LIMIT_UNAVAILABLE`                                   | Redis chết / sai mật khẩu / `maxmemory-policy` evict key                    | Sửa Redis, kiểm tra `REDIS_URL`                       |
| `503 DATABASE_BUSY`                                            | Pool cạn do `DATABASE_POOL_MAX` quá nhỏ hoặc transaction giữ connection lâu | Xem công thức 2.3, kiểm tra truy vấn chậm             |
| Webhook trả 503, ví không tăng                                 | Thiếu `SEPAY_WEBHOOK_SECRET` / `SEPAY_API_KEY`                              | Điền secret, khởi động lại (fail-closed là cố ý)      |
| `/api/health` 503 nhưng site vẫn chạy                          | `catalog.suppliersWithLastError > 0` hoặc worker heartbeat cũ               | Xem `/admin/sync`, chạy lại sync                      |
| Ảnh/QR VietQR sai ngân hàng                                    | `VIETQR_BANK_BIN` / số tài khoản sai                                        | Sửa env, không cần build lại                          |
| `PrismaClientInitializationError` / 503 `DATABASE_UNAVAILABLE` | `DATABASE_URL` sai, DB chưa lên, user thiếu quyền                           | Kết nối thử bằng đúng user đó                         |
| SSE tự ngắt sau ~60s                                           | Proxy buffer/timeout                                                        | Bật `proxy_buffering off`, `proxy_read_timeout 3600s` |
| Build xong vào web lỗi 500 hàng loạt                           | Quên `npm run db:migrate`                                                   | Chạy migration rồi restart                            |
| `P2022: The column ... does not exist`                         | Bản deploy có `schema.prisma` mới nhưng thiếu migration                     | Viết migration + `npm run db:migrate`, đừng `db push` |
| Upload kho tài khoản trả **413**                               | `client_max_body_size` của proxy nhỏ hơn 5MB                                | Đặt ≥ `6m` (mục 5)                                    |

---

## 11. Việc chưa làm — biết trước khi mở rộng

1. **Đa instance realtime**: cần Redis pub/sub; hiện SSE chỉ trong 1 process.
2. **Tìm kiếm**: chưa có index trigram (mục 3.6).
3. **Cache danh sách sản phẩm**: chỉ cache category + chi tiết 60s.
4. **Sync NCC**: upsert từng sản phẩm (N+1) — nên chuyển sang lô khi catalog lớn.
5. **CSP**: còn `'unsafe-inline'` cho script (cần nonce để bỏ).
6. **Xác thực email** và **tuổi thọ phiên tuyệt đối** (hiện chỉ trượt hạn 30 ngày).
7. **`npm audit`**: còn 3 cảnh báo `high` trong `effect` (chỉ dùng bởi `@prisma/config`, công cụ CLI,
   không nằm trong bundle runtime) — theo dõi bản Prisma 7.x kế tiếp.
8. **Drift migration**: `prisma migrate dev` báo DB lệch lịch sử (cột `username/avatar/phone` của `User`).
   Nên chuẩn hoá baseline migration trước khi dựng môi trường production mới hoàn toàn.
9. **`refundOrder`**: chưa có UI và chưa có idempotency key — hoàn thiện trước khi mở hoàn tiền cho khách.

---

## 12. Tài nguyên tối thiểu (gợi ý)

| Quy mô               | App                     | Postgres                             | Redis              |
| -------------------- | ----------------------- | ------------------------------------ | ------------------ |
| < 200 khách/ngày     | 2 vCPU / 2 GB           | 2 vCPU / 2 GB, `max_connections=100` | 256 MB             |
| ~1.000 khách/ngày    | 2 vCPU / 4 GB           | 2 vCPU / 4 GB                        | 512 MB             |
| Bán lẻ đồng thời cao | 2+ instance (xem mục 6) | 4 vCPU / 8 GB + PITR                 | 1 GB, `noeviction` |

Ổ đĩa: 20 GB+ cho app + log; Postgres tách volume riêng, dung lượng ≥ 3× dữ liệu dự kiến.
