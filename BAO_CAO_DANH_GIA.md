# Báo cáo đánh giá dự án Zimbabwe_ty_do

**Phạm vi:** rà soát tĩnh toàn bộ mã nguồn (đọc code, schema, cấu hình, CI).
**Không thực hiện:** không gọi API nhà cung cấp thật, không gọi cổng thanh toán, không đọc/ghi database, không chạy migration.
**Ngày:** 20/11/2026

---

## 1. Hệ thống hiện tại và cách vận hành

Đây là một ứng dụng Next.js 16 (App Router) chạy **một process duy nhất** nhưng đảm nhận tất cả vai trò: storefront, ví khách hàng, cổng quản trị, partner API (`/api/v1/partner/*`), các route tương thích PHP (`*.php` cho đại lý cũ), luồng SSE realtime và cả worker đồng bộ nền.

### Khởi động và thành phần

| Thành phần     | Cơ chế                                                                        | Ghi chú                                                                                    |
| -------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Worker đồng bộ | `src/instrumentation.ts` → `initInProcessSyncWorker()`                        | Chỉ chạy khi `SYNC_WORKER_ENABLED` khác `false`; nhịp `SYNC_WORKER_TICK_MS` (mặc định 30s) |
| Cơ sở dữ liệu  | PostgreSQL + Prisma 7, tiền dùng `Decimal`                                    | Không dùng `Float` cho tiền — đúng                                                         |
| Redis          | Rate limit, lock phân tán, cache, heartbeat worker                            | Thiếu Redis thì rate limit fail-closed                                                     |
| Realtime       | `realtimeBus` fan-out trong process + bắc cầu Redis channel `realtime:events` | Chạy nhiều instance được; Redis tắt thì tự lùi về 1 process                                |
| Giám sát       | `GET /api/health` (DB + Redis + heartbeat worker + trạng thái catalog)        | Trả 200/503, không lộ dữ liệu nhà cung cấp                                                 |
| CI             | migrate → typecheck → test → lint → build, thêm `npm audit` và gitleaks       | Chất lượng baseline tốt                                                                    |

### Luồng tiền vào (nạp ví)

1. Khách tạo ý định nạp → sinh mã `NAPxxxxxx`, hạn 5 phút (`payment.service.ts`).
2. VietQR sinh ảnh QR kèm nội dung chuyển khoản là mã NAP.
3. SePay gọi webhook → xác thực HMAC-SHA256 (`timingSafeEqual`), chặn body quá lớn.
4. Tìm `PaymentTransaction` theo mã NAP → cập nhật `VERIFIED` + đánh dấu webhook `PROCESSED`.
5. `creditWallet()` cộng tiền với `idempotencyKey` duy nhất (chống replay).

### Luồng tiền ra (mua hàng)

1. `checkoutDirect()` kiểm tra sản phẩm, chọn mapping nhà cung cấp còn active.
2. Gọi **trực tiếp** adapter `getProduct()` để lấy giá vốn live (timeout 30s).
3. Nếu giá bán khác giá khách đã xác nhận → trả `ConflictError` kèm giá mới (đúng nguyên tắc không âm thầm đổi giá).
4. Tạo `Order` → `reserveFunds()` (khóa row ví bằng `SELECT ... FOR UPDATE`).
5. Gọi `buyProduct()` tới nhà cung cấp.
6. `SUCCESS` → `captureFunds()` + lưu credential đã mã hóa; `FAILED` → `releaseFunds()`; `UNKNOWN` → trạng thái `RECONCILIATION`, không hoàn tiền, không retry mù.

### Luồng quản trị

- `layout.tsx` kiểm tra quyền admin ở server (không tin client).
- Toàn bộ API admin đi qua `apiRoute()` → kiểm tra Origin, chặn body lớn, ghi `AuditLog`, đếm vi phạm 401/403/429.
- Bắt buộc 2FA với admin (gate `ADMIN_2FA_REQUIRED`).

---

## 2. Lỗi nghiêm trọng cần sửa trước khi nhận tiền thật

### P0-1 — Nạp tiền có thể "mất" dù tiền đã vào tài khoản

**Vị trí:** `src/lib/services/payment.service.ts:194-225`

Giao dịch được đánh dấu `VERIFIED` và webhook `PROCESSED` trong một transaction, nhưng `creditWallet()` chạy **bên ngoài** transaction đó. Nếu bước cộng tiền lỗi (DB timeout, lỗi mạng, vi phạm unique khi có race), lần retry tiếp theo sẽ thấy `existingWebhook.processed === true` và trả về ngay → **tiền khách đã chuyển, ví không được cộng, không tự phục hồi được**.

**Hướng sửa:** cộng tiền trong cùng transaction, hoặc thêm trạng thái trung gian (`VERIFIED_PENDING_CREDIT`) + job quét và đối soát các bản ghi `VERIFIED` nhưng chưa có `WalletTransaction` tương ứng.

### P0-2 — Checkout không nguyên tử và không có idempotency

**Vị trí:** `src/lib/services/order.service.ts:142-169`; cột `Order.idempotencyKey` có `@unique` (`prisma/schema.prisma:617`) nhưng **chưa bao giờ được set**.

- `order.create()` chạy trước `reserveFunds()`. Nếu ví không đủ tiền → ném lỗi nhưng **đơn PENDING vẫn còn**, không ai dọn.
- Khách bấm 2 lần / client retry → tạo 2 đơn → **mua 2 lần tại nhà cung cấp**, mất tiền thật. Rate limit 10/phút không chặn được trường hợp này.

**Hướng sửa:** nhận header `Idempotency-Key` từ client, ghi vào `Order.idempotencyKey`; bọc `create + reserveFunds` trong một transaction; nếu reserve lỗi thì rollback cả đơn.

### P0-3 — Giao hàng thành công nhưng có thể không thu được tiền

**Vị trí:** `order.service.ts:190-228`

Với kết quả `SUCCESS`, hệ thống lưu credential rồi mới gọi `captureFunds()`. Nếu `captureFunds` lỗi (ví bị trừ bởi đơn khác, lỗi DB), đơn kẹt ở `PROCESSING` nhưng **khách đã nhận tài khoản** → thất thoát.

**Hướng sửa:** chốt tiền trước khi trả credential, hoặc gộp `capture` + cập nhật trạng thái + lưu credential vào một transaction; nếu capture lỗi thì đưa đơn vào `RECONCILIATION` thay vì để `PROCESSING`.

### P0-4 — Tồn kho tự quản lý không bao giờ bị trừ

Không có chỗ nào trong `order.service.ts` (hay partner API) giảm `Product.stock` sau khi bán. Với sản phẩm admin tự nhập kho (`stock !== null`), khách có thể mua vượt tồn kho vô hạn lần.

**Hướng sửa:** trừ kho bằng câu lệnh có điều kiện trong transaction: `UPDATE Product SET stock = stock - n WHERE id = ? AND stock >= n`, kiểm tra số row bị ảnh hưởng.

### P0-5 — Đơn kẹt không có ai xử lý, không có cảnh báo

- Không có job nào quét `PROCESSING` / `RECONCILIATION`.
- Kiểu cảnh báo `ORDER_RECONCILIATION` được khai báo (`notification.service.ts:13`) nhưng **chưa từng được gửi**.
- Hệ quả: tiền của khách bị giữ (`reservedBalance`) vĩnh viễn cho tới khi admin tình cờ vào trang đơn hàng.

**Hướng sửa:** cron quét đơn quá N phút ở 2 trạng thái trên, gửi cảnh báo admin, và hiển thị banner cho khách.

### P1 — Các lỗi tài chính khác

| Vấn đề                                                                                             | Vị trí                                  | Hệ quả                                                                |
| -------------------------------------------------------------------------------------------------- | --------------------------------------- | --------------------------------------------------------------------- |
| `SupplierTransaction` không có writer nào, còn `SupplierBalance` bị trừ ngoài transaction đơn hàng | `order.service.ts:230-238`              | Sổ công nợ nhà cung cấp trống, số dư trôi dần, không đối soát được    |
| Webhook không kiểm tra số tiền so với ý định nạp; không có job hết hạn nạp                         | `payment.service.ts:39-50, 143-148`     | Chuyển thiếu vẫn được ghi nhận; bản ghi `PENDING` tồn đọng vô hạn     |
| Mã nạp dùng `Math.random()`                                                                        | `payment.service.ts:22-28`              | Không phải lỗ hổng trực tiếp nhưng nên dùng `crypto.randomInt`        |
| Xóa cứng đơn hàng                                                                                  | `api/admin/orders/[id]/route.ts:93-131` | Mất chứng từ tài chính; nên dùng trạng thái `VOIDED` thay vì `DELETE` |
| `OrderStatusHistory` không được ghi ở đâu cả (chỉ đọc và xóa)                                      | toàn repo                               | Không có dấu vết chuyển trạng thái đơn                                |

---

## 3. Quy trình đồng bộ (sync) — hoạt động nhưng dễ vỡ khi dữ liệu lớn

### Cách chạy

1. Mỗi 30s, `runDueSupplierSyncs()` tìm nhà cung cấp `ACTIVE` có `isAutoSyncEnabled` và `nextSyncAt <= now`.
2. Mỗi nhà cung cấp chạy dưới khóa Redis `supplier-sync:<id>` (TTL 280s).
3. Adapter lấy profile (kèm số dư) → lấy danh sách sản phẩm.
4. Với từng sản phẩm: upsert `SupplierProduct` → map/tạo `Product` → tính lại giá nếu `pricingMode = AUTO` → ghi `ProductPriceHistory` khi giá vốn đổi.
5. Sản phẩm biến mất khỏi phản hồi → đánh dấu `isStale`, tắt mapping, và chỉ tắt sản phẩm khi không còn mapping active.
6. Cập nhật `SupplierSyncLog`, `lastSyncAt`, làm mới cache, phát SSE `product.synced`, và đặt `nextSyncAt` kế tiếp.

### Điểm tốt

- "Không có hàng" không bị suy diễn thành "hết hàng" (chỉ tắt mapping) — đúng nguyên tắc nghiệp vụ.
- `MANUAL` không bao giờ bị ghi đè giá.
- Kết quả rỗng (0 sản phẩm) không kích hoạt tắt hàng loạt.
- Cảnh báo số dư và cảnh báo "sync chết" đều có throttle + dedupe qua Redis.
- Có heartbeat để `/api/health` phát hiện worker đứng.

### Điểm yếu

| Vấn đề                       | Chi tiết                                                                                                                                        | Đề xuất                                                                       |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| N+1 tuần tự                  | Mỗi SKU 4–6 query + 1 query slug trong vòng lặp (`supplier.service.ts:180-385`). 2.000 SKU ≈ 10.000 round-trip/chu kỳ                           | Chia lô 200–500 dòng, dùng `Promise.all` có giới hạn, ghi theo `$transaction` |
| Nguy cơ tắt hàng loạt        | Chỉ chặn khi danh sách rỗng; nếu API NCC trả thiếu (phân trang lỗi) thì toàn bộ SKU còn lại bị `isStale` và sản phẩm bị `INACTIVE` (`:389-433`) | Thêm ngưỡng: nếu tỷ lệ "biến mất" > 30% thì hủy chu kỳ + cảnh báo             |
| Đổi giá không có lịch sử     | Khi admin sửa `profitValue`, giá được tính lại nhưng **không** ghi `ProductPriceHistory` (`:355-362`)                                           | Ghi lịch sử cho cả trường hợp đổi chính sách lợi nhuận                        |
| Lên lịch trùng               | `scheduleNextSync()` gọi cả trong scheduler lẫn trong service                                                                                   | Chỉ giữ một chỗ                                                               |
| Khóa không phân tán          | `activeSyncLocks` là `Set` trong bộ nhớ; chỉ đường scheduler dùng khóa Redis                                                                    | Dùng Redis lock cho cả sync thủ công                                          |
| Không có retry theo từng SKU | Lỗi chỉ tăng `failedProducts`                                                                                                                   | Hàng đợi retry / dead-letter                                                  |
| Không có retention           | `SupplierApiLog` ghi 1 dòng mỗi request (tới 8KB), `PaymentWebhook.payload` lưu nguyên payload                                                  | Job dọn dữ liệu / partition theo tháng                                        |
| ~~Realtime 1 instance~~      | Đã bắc cầu Redis pub/sub (`realtime:events`) + đếm stream trong Redis (`sse:streams:*`)                                                         | Không còn phụ thuộc 1 process                                                 |

---

## 4. Bảo mật

### Đã làm tốt

- Argon2id (+ pepper tuỳ chọn), session token opaque lưu dạng HMAC.
- `SameSite=Lax` kết hợp kiểm tra Origin (`assertTrustedOrigin`).
- CSP, HSTS, `nosniff`, chặn framing, `Referrer-Policy`, `Permissions-Policy`.
- Rate limit Redis fail-closed + circuit breaker; có giới hạn theo tài khoản, không chỉ theo IP.
- Webhook: HMAC + `timingSafeEqual` + giới hạn kích thước body; production thiếu secret → 503, không cộng tiền.
- Secret NCC/2FA mã hóa AES-256-GCM, có script xoay khóa (`db:reencrypt-secrets`).
- Partner API dùng `apiKeyHash` SHA-256, không lưu key dạng plaintext.
- Log API nhà cung cấp có redact; endpoint được rút gọn, không lộ query string.
- CI có `npm audit` (high/critical) và gitleaks.

### Lỗ hổng / rủi ro còn lại (theo mức ưu tiên)

1. **Dữ liệu nhạy cảm nhất của hệ thống là tài khoản/mật khẩu đã mua.** Chúng được lưu (mã hóa), hiển thị cho khách (`orders/[orderCode]/order-client.tsx:124-150`) và trả về qua partner API (`partner-api.service.ts:206-250`). Đây là rủi ro pháp lý (vi phạm điều khoản nhà phát hành) và rủi ro rò rỉ dữ liệu lớn nhất — chính `PROJECT_ANALYSIS.md` đã loại phạm vi này nhưng code vẫn triển khai. Nếu giữ: chỉ hiển thị một lần, mã hóa theo từng bản ghi, không trả qua API log, có hạn lưu trữ, có quy trình xử lý sự cố.
2. **CSP vẫn cho `'unsafe-inline'`** cho script (`src/proxy.ts:25`) — không có nonce/hash, nên CSP không chặn được XSS inline.
3. **Chưa có WAF/CDN**, toàn bộ chống abuse nằm ở tầng ứng dụng.
4. **Sai lệch giao dịch tài chính** (mục 2) là lỗ hổng nghiệp vụ: kẻ xấu có thể lợi dụng double-submit hoặc mua vượt tồn kho.
5. **Webhook không kiểm tra độ "mới" của timestamp** → nên thêm cửa sổ ±5 phút; chế độ dev chấp nhận webhook không xác thực nên tuyệt đối không trỏ dev vào SePay production.
6. **Chưa xác thực email khi đăng ký** → tài khoản ảo, lạm dụng nạp tiền/khuyến mãi.
7. **Supplier API key nằm trong query string** (do hợp đồng NCC); nếu NCC hỗ trợ header thì nên chuyển sang header.
8. **(Đã kiểm tra lại) Audit log admin có tồn tại** nhờ `apiRoute()` gọi `recordAdminMutation()`; nhưng `AuditLog.changes` để trống — không ghi được "trước → sau" của thay đổi.
9. `Order.supplierId` không có khóa ngoại (`schema.prisma:598`) → có thể mất toàn vẹn tham chiếu.

---

## 5. Những gì còn thiếu

### Vận hành

- Job hết hạn nạp tiền (hiện chỉ dọn "lười" khi tạo ý định mới).
- Job đối soát đơn kẹt + cảnh báo.
- Retention/partition cho `SupplierApiLog`, `PaymentWebhook`, `SupplierSyncLog`.
- Metrics/tracing (hiện chỉ có log Pino); không đo được latency nhà cung cấp theo thời gian.
- Kịch bản backup/restore, hướng dẫn chạy nhiều instance (worker và lock đồng bộ vẫn giả định 1 process; realtime
  và bộ đếm SSE đã chuyển sang Redis).

### Nghiệp vụ

- Email cho khách (đơn hoàn tất, nạp tiền thành công) — hiện chỉ có email cảnh báo cho admin.
- Hoàn tiền: admin đã có nút + API idempotent; còn thiếu luồng khách tự gửi yêu cầu hoàn tiền.
- Mã giảm giá (cột `couponCode` có nhưng không dùng).
- Báo cáo lợi nhuận/đối soát, xuất CSV.
- Tìm kiếm thực sự: `ILIKE` đã có index trigram, nhưng chưa có xếp hạng, bỏ dấu hay đồng nghĩa.
- Đa tiền tệ / đa ngôn ngữ (VND và tiếng Việt đang hard-code).

### Kiểm thử

Chỉ có 5 file test đơn vị (money, parse, purchase-result, register, totp). **Không có test tích hợp** dù CI đã dựng sẵn Postgres + Redis. Toàn bộ lỗi P0 ở mục 2 lẽ ra bị bắt bởi test tích hợp: cộng tiền trùng, checkout saga, khóa ví khi tranh chấp, stale-marking khi sync, partner auth.

### Phụ thuộc chưa dùng

`bullmq`, `jose` (và `docker-compose` không chạy app) — nên gỡ hoặc dùng thật.

---

## 6. Lộ trình đề xuất

### P0 — trước khi nhận tiền thật

1. Cộng ví trong cùng transaction hoặc thêm trạng thái + job đối soát nạp tiền.
2. `Idempotency-Key` cho checkout; gộp tạo đơn + giữ tiền vào một transaction.
3. Chốt tiền trước khi trả credential.
4. Trừ tồn kho nguyên tử cho sản phẩm tự quản lý.
5. Cron quét `PROCESSING`/`RECONCILIATION` + cảnh báo admin/khách.

### P1 — ổn định và minh bạch

6. Ghi `SupplierTransaction` cho mọi lần chi vốn; cập nhật số dư trong transaction.
7. Kiểm tra số tiền webhook so với ý định nạp; job hết hạn nạp.
8. Sync theo lô + ngưỡng chống tắt hàng loạt + lịch sử giá khi đổi biên lợi nhuận.
9. ~~Redis pub/sub cho SSE~~ (đã làm); retention dữ liệu log.
10. Test tích hợp cho ví, đơn hàng, webhook, sync.

### P2 — hoàn thiện sản phẩm

11. Email giao dịch cho khách, hoàn tiền có UI, mã giảm giá.
12. CSP dùng nonce, WAF/CDN, xác thực email, quản lý phiên đăng nhập.
13. Quyết định lại phạm vi sản phẩm: nếu giữ mô hình bán tài khoản, phải nâng cấp thành kho dữ liệu nhạy cảm đúng chuẩn; nếu không, chuyển sang sản phẩm bản quyền/credit như khuyến nghị trong `PROJECT_ANALYSIS.md`.

---

## 7. Kết luận ngắn

Nền tảng kỹ thuật tốt hơn mức trung bình: tách lớp service rõ ràng, tiền dùng `Decimal`, ví có row lock, có audit, có health check, CI đầy đủ. Vấn đề lớn nhất **không phải** là thiếu tính năng mà là **tính nguyên tử của luồng tiền** (nạp tiền và mua hàng đều có khe hở giữa các bước ghi DB) và **thiếu cơ chế tự phục hồi** cho các trạng thái kẹt. Sửa xong 5 mục P0 là hệ thống đủ an toàn để chạy tiền thật ở quy mô nhỏ.

---

# Phụ lục — Rà soát lại ngày 25/11/2026

Lần rà soát này đọc lại toàn bộ luồng tiền, bảo mật, vận hành và **chạy thử thật**
(typecheck, lint, 124 unit test, production build, dev server + bắn tải song song).

## A. Trạng thái các lỗi P0/P1 của báo cáo 20/11

| Mục  | Nội dung                           | Trạng thái                                                                                                                        |
| ---- | ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| P0-1 | Nạp tiền không nguyên tử           | Đã sửa — `processPaymentWebhook` gộp CAS `VERIFIED` + `creditWalletTx` trong 1 transaction; có sweep `creditUncreditedDeposits()` |
| P0-2 | Checkout không idempotent          | Đã sửa — `Order.idempotencyKey @unique` + token theo phiên modal; tạo đơn + giữ tiền + trừ kho trong 1 transaction                |
| P0-3 | Trả credential trước khi chốt tiền | Đã sửa — capture + ghi credential + đổi trạng thái cùng transaction; lỗi chốt → `RECONCILIATION` + cảnh báo                       |
| P0-4 | Tồn kho không trừ                  | Đã sửa — `consumeStock` UPDATE có điều kiện `stock >= n`, `restoreStock` khi FAILED                                               |
| P0-5 | Không xử lý đơn kẹt                | Đã sửa — `reconciliation.service.ts` (cảnh báo đơn kẹt, bù tiền nạp, lock Redis không nhả)                                        |
| P1   | Thiếu sổ cái nhà cung cấp          | Đã sửa — `SupplierTransaction` + `SupplierBalanceLog`, bỏ qua adapter nội bộ                                                      |
| P1   | Xoá cứng đơn hàng                  | Đã sửa — chuyển `VOIDED`, từ chối đơn `SUCCESS`, chỉ hoàn kho khi reservation còn `RESERVED`                                      |
| P1   | Thiếu lịch sử trạng thái           | Đã sửa — dùng `recordOrderStatus` ở mọi nơi                                                                                       |

## B. Việc đã bổ sung trong lần này

1. **Connection pool + timeout tường minh** (`src/lib/utils/db.ts`): `DATABASE_POOL_MAX`,
   `DATABASE_POOL_CONNECT_TIMEOUT_MS`, `DATABASE_POOL_IDLE_TIMEOUT_MS`; client neo vào
   `globalThis` ở **mọi** môi trường (trước đây chỉ dev → production có thể mở nhiều pool).
2. **Timeout transaction**: `TX_OPTIONS = { maxWait: 10s, timeout: 15s }` cho checkout, chốt tiền,
   hoàn tiền khi FAILED và nhánh `RECONCILIATION` (mặc định cũ 2s/5s dễ chết khi đông).
3. **Map lỗi hạ tầng thành 503** (`src/lib/utils/route.ts`): `P2024/P2028/P2034` → `DATABASE_BUSY`,
   `P1000/P1001/P1002/P1008/P1017` + `PrismaClientInitializationError` → `DATABASE_UNAVAILABLE`.
   Trước đây các lỗi này rơi vào nhánh 500 chung nên client tưởng lỗi logic.
4. **Rate limit tạo ý định nạp tiền**: 10/phút/user (trước đây không giới hạn → tạo rác DB).
5. **Rate limit mềm cho chi tiết sản phẩm**: 120/phút/IP (trước đây không có).
6. **Giới hạn SSE theo env**: `SSE_MAX_STREAMS_PER_USER` (3), `SSE_MAX_STREAMS_PER_IP` (25, nâng từ 10
   vì khách dùng chung IP NAT).
7. **9 composite index** cho các truy vấn nóng (`Order(status,updatedAt)`, `Order(userId,createdAt)`,
   `PaymentTransaction(status,expiresAt|verifiedAt)`, `WalletTransaction(walletId,createdAt)` +
   `(referenceId,transactionType)`, `Product(status,sortOrder|categoryId)`,
   `PaymentWebhook(processed,createdAt)`) — migration `20261125160000_composite_indexes_hot_paths`.
8. **Trang chủ = catalog** (`/`), `/products` redirect 308; danh mục/chi tiết vẫn giữ.

## C. Kết quả đo khi nhiều người dùng cùng lúc

- 120 request đồng thời (25 song song) vào `GET /api/products`: **119 × 200, 1 × 429**, không có 5xx,
  không request nào treo; log DB không có `P20xx`/timeout.
- `tsc --noEmit`: 0 lỗi. `eslint`: 0 error (203 warning cũ). `vitest`: 124/124. `next build`: thành công.
- Smoke: `/` 200, `/products` 308 → `/`, `/products/[slug]` 200, `/api/health` 200.

## D. Việc còn lại (nên làm tiếp, chưa làm)

1. ~~**Tìm kiếm ILIKE chưa có index trigram**~~ → **đã làm**: `CREATE EXTENSION pg_trgm` + GIN
   `Product_name_idx` (`name gin_trgm_ops`), khai báo cả trong `schema.prisma` (`type: Gin`) để
   `migrate diff` giữ kiểm tra; migration `20261210100000_product_name_trgm_index`.
2. ~~**Cache danh sách sản phẩm**~~ → **đã làm**: trang 1 (không search, không filter admin) cache 30s
   trong Redis, khoá nằm dưới prefix `cache:products:list` nên mọi write sản phẩm/sync vẫn xoá được.
3. ~~**Đa instance**~~ → **đã làm**: `realtimeBus.publish` đẩy lên Redis channel `realtime:events`,
   mỗi process subscribe và chỉ relay event của process khác (chống lặp bằng `origin` = instance id);
   bộ đếm stream SSE chuyển sang Redis (Lua INCR/DECR + TTL 300s, heartbeat gia hạn,
   fallback về bộ đếm RAM khi Redis chưa sẵn sàng).
4. **Sync NCC N+1**: mỗi sản phẩm một lần upsert; nên theo lô khi catalog lớn.
5. **CSP còn `unsafe-inline`**: chuyển sang nonce khi rảnh.
6. **Xác thực email + tuổi thọ phiên tuyệt đối**: hiện chỉ trượt hạn, chưa có mốc cứng.
7. **`npm audit`**: 3 high trong `effect` (chỉ dùng bởi `@prisma/config`, công cụ CLI, không nằm trong bundle
   runtime) — chấp nhận rủi ro, theo dõi bản Prisma 7.x tiếp theo.
8. ~~**`refundOrder` chưa dùng + chưa có idempotency key**~~ → **đã làm**: nút "Hoàn tiền" ở
   `admin/orders` (bảng + dialog chi tiết), API `POST /api/admin/orders/[id]/refund` bắt buộc
   `Idempotency-Key`, khóa order `FOR UPDATE`, cộng ví + cập nhật `refundedAmount`/status + audit
   trong cùng transaction. Hàm `refundOrder` cũ (không idempotency) đã bị bỏ để chỉ còn một cửa.
9. **Drift migration**: đã có migration `20261127093000_user_api_key_ip_whitelist` drop
   `username/avatar/phone` + thêm `apiKey/ipWhitelist`; `prisma migrate diff` trên DB dev báo
   _No difference detected_ (index `User(apiKey)` còn thiếu đã được bổ sung).
