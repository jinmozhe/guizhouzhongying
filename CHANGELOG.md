# Changelog

本文件记录已经交付的项目能力和版本变化。格式参考 Keep a Changelog，版本发布前的变化记录在 `Unreleased`。

## Unreleased

### 订单支付成功腾讯云短信通知商家

- 后端在 `apps/backend/app/core/config.py`、`apps/backend/app/core/resources.py` 与 `apps/backend/.env.example` 新增腾讯云 SMS API 3.0 配置与启动期 Fail Closed 校验（`TENCENT_SMS_ENABLED` 默认关闭，启用时强校验 CAM 子用户 `SecretId`、`SecretKey`、`SDKAppID`、签名、至少一个数字模板 ID 及地域，并在 `AppResources` 生命周期内维护独立共享异步 `httpx.AsyncClient`）。
- 后端新增零依赖纯异步协议客户端 `apps/backend/app/services/tencent_sms_client.py`（实现标准 `TC3-HMAC-SHA256` 签名调用 `sms.tencentcloudapi.com` `SendSms` `2021-01-11`，精准区分可重试网络/服务端故障、读取超时结果未知 `SMS_DELIVERY_UNKNOWN` 与业务配置拒绝）及商家通知编排 `apps/backend/app/services/merchant_order_sms.py`（按订单及明细商品解析去重商家集合，单商家多商品仅发 1 条、未来多商家混单按 `(order_id, merchant_id)` 拆分独立幂等任务）。
- 零数据库迁移复用 `durable_tasks` 持久任务体系：扩展 `DurableTaskRepository` / `DurableTaskService` 支持 `merchant_order_sms` 双键载荷校验与不可重试/结果未知异常 `TaskAttentionRequired` 直转 `attention`（防止重复骚扰短信）；在 `OrderService._confirm()` 统一成交收敛点挂载同事务入队（覆盖微信支付回调/查单、纯积分零元成交与管理员后台手动改为已付款，按履约模式映射模板，当前送货上门触发 `TENCENT_SMS_TEMPLATE_ID_HOME_DELIVERY` 并预留到店核销 `TENCENT_SMS_TEMPLATE_ID_LOCAL`），在 `DurableTaskRunner` 与 `scripts.run_durable_tasks` 接入事务外消费与发前状态（取消/退款/核销/中国大陆 E.164 手机号）二次核验；同步补充离线单元测试源码与运维手册说明，Backend 轻量门禁与仓库治理门禁通过，pytest 与真实腾讯云外呼验收按策略未执行。

### 平台客服电话设置与小程序订单售后服务一键拨号

- 后端在 `apps/backend/app/domains/settings/schemas.py` 与 `apps/backend/app/services/system_settings.py` 复用 `system_settings` 的 `site` 分组 JSONB，向后兼容新增可选字段 `customer_service_phone`（支持 5 至 32 位手机号、固话或 400 热线，空值自动归一为 `None` 支持清空，零数据库迁移、零权限目录改动），经 `GET/PATCH /api/v1/admin/settings/site` 维护（复用 `settings:site:*` 权限、乐观锁与审计）并经公开接口 `GET /api/v1/system/site-profile` 实时下发；同步导出根 `openapi.json` 并重新生成 `@pinjie/api-client`。
- 管理端在「系统设置 -> 站点设置」（`apps/admin/src/features/settings/SettingsPage.tsx`）新增「客服电话」配置项（支持格式校验与清空），并同步 `syncSiteProfileCache` 与测试固件。
- 小程序端在 `apps/miniapp/src/lib/site-brand.ts` 抽取共享 `useSiteProfileQuery`，新增 `apps/miniapp/src/features/orders/AfterSalesPhoneModal.tsx` 平台售后服务电话弹窗（打开时实时刷新服务端配置，展示大号可点击号码卡片支持直接点击手机号调用 `Taro.makePhoneCall` 拨打，同时提供「立即拨打」「复制号码」并完整覆盖加载、未配置、请求失败与拨号取消反馈）；在订单列表每张卡片操作栏与全部状态订单详情页（待付款、待核销/待配送、已完成、已取消、已退款与历史兜底视图）统一接入「售后服务」按钮。全栈轻量与仓库治理门禁全部通过；重型自动化测试与微信真机动态拨号验收按策略未执行。

### 管理端订单管理改名与受控订单状态更改

- 数据库与后端新增 Alembic 迁移 `20261216_02_admin_order_status_confirm.py`（基于 `20261216_01`），为 `redemption_vouchers` 新增可空列 `redeemed_by_admin_id`（外键 `admins.id`），扩展 `ck_redemption_method` 与 `ck_redemption_fact` 支持 `admin_confirm`（管理员代确认完成）；权限目录新增 `orders:update-status`（目录版本升级至 `2026-12-16.1`）。
- 后端 `AdminOrderSummary` 向后兼容补充 `revision`、`merchant_name`、`fulfillment_status`、`redemption_method` 并在 `CommerceReportingService` 对订单分页与导出批量回填（零 N+1）；新增 `POST /api/v1/admin/orders/{order_id}/status`（CSRF + `orders:update-status` + `AdminAuditCoordinator` 审计 + 乐观锁 `revision` + 必填备注），按合法状态机受控支持待付款转已付款（走 `OrderService._confirm` 完整成交事务并标记 `admin_manual_confirm`）、待付款转已取消（释放积分与库存）、已付款待送货/待核销转已送达/已完成（核销凭证记 `admin_confirm` 并计入商家全额应收）及历史已发货单确认签收，人工补单/模拟单自动跳过微信发货外部上报任务；同步导出根 `openapi.json` 并重新生成 `@pinjie/api-client`。
- 管理端将「订单履约」菜单与页面标题统一更名为「订单管理」（`apps/admin/config/routes.ts`、`apps/admin/src/features/trade/OrdersPage.tsx`），列表新增「商家」列、状态列升级为结合订单与履约事实的中文彩色标签，并在列表操作列与详情抽屉按 `orders:update-status` 权限接入受控「更改状态」弹窗（仅展示当前订单合法目标状态、写明财务与库存后果、必填备注、防重锁提交）；小程序端订单详情、核销记录与凭证组件同步适配 `admin_confirm`（「平台确认完成」）展示。本机开发库 `guizhouzhongying_dev` 已于 2026-12-16 经仓库外备份校验升级至 `20261216_02`（重复升级幂等、`alembic check` 无漂移）并完成 `2026-12-16.1` 权限目录写库同步（复查 0 差异）；全栈轻量与治理门禁通过，重型自动化测试与浏览器动态验收按策略未执行。

### 本地开发环境一键启动三端

- 新增根目录零依赖编排脚本 `scripts/start-local.mjs` 并将 `scripts/start-local.ps1` 改造为参数透传薄壳，更新根 `package.json` 的 `dev`（默认启动 Backend + Admin + Miniapp 三端）及 `dev:backend`、`dev:admin`、`dev:miniapp` 分端入口；执行 `pnpm dev` 自动完成端口与本机 PostgreSQL 预检、Docker Desktop 与 Redis 拉起探活、默认数据库迁移（`alembic upgrade head`）与权限目录只读核对（`sync_permissions --check`）、等待 Backend `/health/ready` 就绪后并行启动 Admin（复用 `apps/admin/scripts/run-umi.mjs`）与 Miniapp（Taro 微信 watch），并支持 `Ctrl+C` 精准清理托管进程树及 `--apply-permissions`、`--stop-redis` 等参数，严格隔离冻结的 `apps/web` 与 3000 端口；同步更新 `docs/operations/local-dev-environment.md`、`docs/operations/environment-variables-and-backend-local-run.md`、`docs/operations/pnpm使用指南.md`、`docs/operations/admin-local-development-and-validation-troubleshooting.md`、`docs/operations/miniapp-production-launch-guide.md`、`docs/operations/1panel-quick-update-guide.md`、`docs/operations/miniapp-route-trace-guide.md`、`docs/architecture/miniapp-architecture.md`、`docs/architecture/miniapp-engineering-standard.md`、`README.md` 与 `apps/admin/README.md`。

### 微信小程序购物订单详情页外链适配

- 后端在 `apps/backend/app/api/transaction_router.py` 与 `apps/backend/app/services/trade_queries.py` 新增本人只读反查端点 `GET /api/v1/orders/by-payment-reference/{merchant_reference}`（`PhoneUserPrincipal` 鉴权，严格校验 `PaymentAttempt.user_id` 与 `Order.user_id` 双归属，复用既有 `uq_payment_attempt_merchant_reference` 唯一索引且无数据库迁移），保持微信支付 `out_trade_no`（32 位 `merchant_reference`）重试幂等模型与订单 UUID 隔离；同步导出根 `openapi.json` 并重新生成 `@pinjie/api-client`。
- 小程序在 `apps/miniapp/src/lib/auth-target.ts`（含 `auth-target.test.ts`）为 `/subpackages/trade/order-detail/index` 增加白名单参数 `out_trade_no`（校验 1 至 80 位安全字符）保障未登录回跳，并在 `apps/miniapp/src/features/orders/OrdersPage.tsx` 显式兼容 `id`（订单 UUID）与 `out_trade_no`（微信支付商户单号）两种订单详情入口且将确认收货改用服务端权威 `order.id`；同步在 `docs/operations/wechat-pay.md` 记录微信后台路径配置（商品订单详情 `subpackages/trade/order-detail/index?out_trade_no=${商品订单号}`、订单中心 `subpackages/trade/orders/index`）。全栈轻量与治理门禁通过；重型自动化测试与微信真机跳转验收按策略未执行。

### 送货上门拍照上传修复、商家批量免拍照核销与买家配送态更新

- 后端在 `apps/backend/app/api/local_commerce_router.py` 与 `local_commerce_dependencies.py` 新增小程序商家专用送达凭证上传接口 `POST /api/v1/merchant/delivery-proof-assets`（绑定 `LocalUser` 鉴权，固定 `delivery_proof` 场景与压缩档位，修复小程序误调管理员接口 `/api/v1/assets/upload` 触发 HTTP 401 并清空会话的问题）。
- 数据库与后端新增 Alembic 迁移 `20261216_01_merchant_batch_delivery_confirm.py`（基于 `20261206_01`），扩展 `redemption_vouchers.ck_redemption_method` 支持 `merchant_confirm`（商家批量免拍照确认送达，不关联照片资产，保持 `photo_delivery` 必有照片约束）；新增 `POST /api/v1/merchant/redemptions/batch-confirm` 端点，仅允许所属启用商家对 1 至 20 笔送货上门订单在单事务内按固定锁序原子完成核销（到店核销单严禁参与），通过确定性 UUID5 派生每单唯一幂等请求号，复用商家全额应收、分佣排期与微信同城配送发货上报闭环；同步更新 `VoucherRead` / `OrderRead` / `ConsumerTradeOrderRead`、根 `openapi.json` 与 `@pinjie/api-client`。
- 管理端订单详情（`apps/admin/src/features/trade/OrdersPage.tsx`）适配展示 `merchant_confirm`（商家确认送达（批量核销））及最新送货上门说明文案。
- 小程序端修复 `uploadDeliveryProof` 目标接口为 `/api/v1/merchant/delivery-proof-assets`；「我的」页面商家工作台（`MerchantWorkbenchCard.tsx`）新增与「扫码核销」并排的「批量核销」快捷按钮（有待送货单时附带笔数），点击直达纯净批量核销视图（隐藏门店资料卡、自动切至送货上门多选模式并设导航标题为「批量核销」），无需进入「我的门店」翻找；商家「我的门店 -> 待核销备货」继续保留单笔送货上门「拍照核销」、移除送货单「扫码核销」，并支持切换「批量完成」多选模式（复选/全选最多 20 笔、吸底汇总笔数与成交总额、强二次确认与同批次请求号幂等防重）；买家端待送货订单详情（`home_delivery`）隐藏大号核销二维码，替换为同源深钴蓝/晴霜蓝「待商家配送」状态视觉卡，并在结算页、订单列表/详情与核销记录同步明确“大多统一送至小区物业代收点自取，少数直接送货到家”与 `merchant_confirm` 展示，同时修复订单列表送货单提示条与操作按钮瑕疵。本机开发库 `guizhouzhongying_dev` 已于 2026-12-16 经仓库外备份校验升级至 `20261216_01`（重复升级幂等、`alembic check` 无漂移）；全栈轻量与治理门禁通过，重型自动化测试与动态视觉验收按策略未执行。

### 管理端用户收货地址管理

- 后端扩展 `addresses` 领域与 `CommerceService`，复用 `users:read`、`users:update` 权限与统一审计事务，交付管理端用户收货地址分页查询（支持 `user_id`、`search`、`is_default` 筛选）、新增、修改、单条硬删除与原子批量硬删除 5 个端点（`/api/v1/admin/user-addresses` 系列），保持单用户 20 条上限、乐观锁 `revision` 校验与删除默认地址后自动顺延剩余地址规则，并同步导出根 `openapi.json` 与重新生成 `@pinjie/api-client`。
- 管理端在「会员中心」新增「收货地址」二级菜单（`/membership/addresses`、`UserAddressesPage.tsx`），采用公共 `ResourceTable` 实现关键词/默认状态/指定用户筛选、新增与编辑弹窗（含用户实时搜索选择、复用 `@vant/area-data@2.2.0` 配合 Ant Design 6 `Cascader` 实现省/市/区县三级联动与关键词搜索并自动填充 6 位行政编码）、受控多选原子批量硬删除与单条硬删除（接入 `StandardConfirmModal` 与同步防重锁），并在「用户管理」操作列「更多」菜单补充「收货地址」快捷下钻入口。全栈轻量与治理门禁通过；重型自动化测试与浏览器动态视觉验收按策略未执行。

### 小程序结算送货上门、后台最低起送金额门槛与商家拍照自动核销

- 数据库与后端在 `orders`、`redemption_vouchers` 模型及 Alembic 迁移 `20261206_01_home_delivery_orders_and_photo_redemption.py` 中扩展 `orders.fulfillment_mode` 支持 `home_delivery`（送货上门，必填有效收货地址快照且固定免运费）、在 `system_settings` 幂等初始化 `home_delivery` 设置分组（默认最低起送金额 `50.00` 元），并为 `redemption_vouchers` 新增 `redemption_method`（`code_scan` / `photo_delivery`，存量已核销回填 `code_scan`）与 `delivery_proof_asset_id`（外键 `ON DELETE RESTRICT`、部分索引与资产删除引用保护）；同步新增 `settings:home-delivery:read`、`settings:home-delivery:update` 权限（目录版本升级至 `2026-12-06.1`）与 `delivery_proof` 图片资产上传场景/压缩档位（仅启用商家可上传）。
- 后端交付管理端起送金额设置读写接口（`GET/PATCH /api/v1/admin/settings/home-delivery`，带乐观锁与审计）、扩展 `CheckoutRequest.fulfillment_mode` 与 `CheckoutQuote` 门槛权威判定字段（按积分抵扣前商品总额 `items_amount` 判定 `home_delivery_min_amount`、`home_delivery_eligible`、`home_delivery_shortfall` 并纳入报价指纹与下单幂等摘要）、扩展 `GET /api/v1/admin/orders` 按 `fulfillment_mode` 筛选、在 `OrderRead` / `ConsumerTradeOrderRead` / `VoucherRead` 回填核销方式与送达凭证照片路径；统一将 `local` 与 `home_delivery` 归入极简核销与 7 天未核销自动退款闭环，新增 `POST /api/v1/merchant/redemptions/photo-confirm` 幂等拍照自动核销端点并扩展商家概览（`pending_home_delivery_count`）与待核销列表（送货上门单提供配送地址与收货联系电话，到店单继续严格脱敏）；同步导出根 `openapi.json` 并重新生成 `@pinjie/api-client`。
- 管理端在「系统设置」新增「送货上门」标签页配置最低起送金额；在「订单履约」列表新增订单类型筛选与标签列，订单详情抽屉展示送货上门格式化收货快照、核销方式及送达凭证照片缩略图与大图预览，并在素材库场景标签补充「送达凭证」。
- 小程序结算页（`subpackages/trade/checkout/index`）新增 `DeliveryAddressCard.tsx` 实现五态交互：未达后台起送门槛时「送货上门」置灰不可点并醒目提示后台金额与差额；达标切换后已有地址自动选中默认地址并提供「选择其他地址 / + 新增地址」及半屏选择抽屉，无地址时默认展开行内新建地址表单（保存成功后即时写回本地查询缓存避免闪回并提示成功）；同步恢复「我的 -> 收货地址」独立入口、`subpackages/account/addresses/index` 路由与回跳白名单；商家工作台卡片新增待送货上门新单醒目提醒条，「我的门店 -> 待核销」支持按订单类型筛选、查看配送地址、一键拨号、扫码核销与「不在家拍照核销」；消费者订单列表、详情、核销凭证与售后页面全面适配 `home_delivery` 类型展示、收货快照与送达照片大图查验。本机开发库 `guizhouzhongying_dev` 已于 2026-12-06 经仓库外备份校验升级至 `20261206_01`（重复升级幂等、`alembic check` 无漂移）并完成 `2026-12-06.1` 权限目录写库同步（复查 0 差异）；全栈轻量与治理门禁通过，重型自动化测试与动态视觉验收按策略未执行。

### 小程序分类页商家商品默认排序与价格升降序切换

- 后端公开商品列表接口 `GET /api/v1/products` 向后兼容新增可选白名单查询参数 `sort`（`price_asc` / `price_desc`），同步导出根 `openapi.json` 并重新生成 `@pinjie/api-client`：筛选 `merchant_id` 且未传 `sort` 时，复用平台后台 `products.home_recommend_sort` 按权重升序（空值排最后）与 UUID v7 `id DESC`（创建时间从后到前）排序；传入 `sort=price_asc` 或 `sort=price_desc` 时，按与 `sku_is_available` 口径一致的公开有效 SKU 最低售价升序或降序排列（同价时筛选商家按后台排序权重与时间倒序兜底，无有效售价排最后）。
- 小程序通过同源色板 `palette.json` 生成器与 `tokens.scss` 新增未激活排序方向三角 token（`#9AA5B8`），在公共 `Icon` 按需引入 NutUI `TriangleUp` 与 `TriangleDown`；分类页（`pages/category/index`）仅在选中商家后，于“只看 商家名 ×”标签同一行靠右对齐展示「价格」排序胶囊（未选中次要文字 `#56627A` 配 `#9AA5B8` 双三角，选中为白底加深钴蓝 `#253E77` 描边胶囊与激活方向三角），点击按默认、价格升序、价格降序、价格升序两态循环，切换或取消商家及切换分类时自动重置回默认排序。全栈轻量与治理门禁通过；重型自动化测试与微信真机动态视觉验收按策略未执行。

### 商品免模板自定义销售规格与 SKU 单张规格图片

- 管理端商品规格表单（`ProductSpecificationForm.tsx`）新增「商品自定义销售规格」区域，允许在添加商品与规格转换时无需预先创建公共属性或绑定分类模板即可自由填写自定义规格名称（首项默认预填 `规格`，可随时修改）与多个规格值（回车连续添加），实时生成 SKU 组合并保留分类属性模板兼容性；同步解除 `ProductSpecificationsPanel.tsx` 将商品自建销售规格误判为分类外遗留项的限制，完整支持后续追加候选值、批量派生 SKU 与规格转换。
- 数据库与后端在 `product_skus` 模型及 Alembic 迁移 `20261203_01_product_sku_image.py` 中新增可空列 `image_asset_id`（外键 `ON DELETE RESTRICT`）与部分索引 `ix_product_skus_image_asset`；扩展 `SkuFields.image_asset_id`、`SkuRead.image_url`、`PublicSkuRead.image_url` 与 `PublicSkuRead.image_thumb_url`，通过 `ProductRepository.asset_image_urls` 批量查询避免 N+1；在商品创建、新增/编辑 SKU、规格转换与上架校验环节核验 SKU 图片资产归属；在 `CartService.list` 中优先展示 SKU 规格图并自动回退商品主图；在 `CommerceAccessRepository.asset_is_product_image` 与 `ProductDeletionRepository.inspect_product` 补齐资产删除拦截与安全删除清理统计；同步导出根 `openapi.json` 并重新生成 `@pinjie/api-client`。
- 管理端新增 `SkuImagePicker.tsx`（表格行内紧凑态与弹窗标准态），支持 `product_gallery` 档位直传、复用 `AssetSelectModal` 从素材库单选、查看大图及 `StandardConfirmModal` 移除确认，并接入商品创建/规格转换 SKU 组合表、编辑 SKU 弹窗与 SKU 列表（未上传显示“跟随主图”）；同步在新增/转换及批量派生 SKU 工具栏补齐「单件积分上限」批量填充，并在无规格默认单 SKU 的维护抽屉补充「新增 SKU / 批量派生 SKU」禁用原因与「规格转换」引导提示。
- 后端 `ProductRead` 向后兼容新增只读主图字段 `cover_url` / `cover_thumb_url`（整页批量回填零 N+1），管理端按 `category_id` 筛选升级为包含所选分类及其最多三级后代分类；管理端商品管理页（`/catalog/products`）新增「主图」「价格」列（单价或区间展示）与一级分类紧凑左对齐下拉筛选，移除“全部类型”筛选并精简状态与推荐状态文案。
- 小程序商品详情页（`ProductDetail.tsx`）规格选择弹窗在切换不同规格时实时联动显示对应 SKU 规格图片（支持点击放大预览）与价格，未上传规格图时自动回退商品主图；立即购买结算预览图与购物车接口图片同步优先采用选中 SKU 规格图。本机开发库 `guizhouzhongying_dev` 已完成仓库外备份校验并升级至 `20261203_01`（重复升级幂等、`alembic check` 无漂移，新列/外键/部分索引与存量记录核验通过）；全栈轻量与治理门禁通过，重型自动化测试与动态视觉验收按策略未执行。

### 商品安全删除与删除前预检及列表优化

- 后端新增独立权限 `products:delete`（权限目录升级至 `2026-12-01.3`）及跨领域仓储 `apps/backend/app/db/repositories/product_deletion.py`，在 `CommerceService` 与 `commerce_router.py` 交付商品删除前只读预检（`GET /api/v1/admin/products/{product_id}/delete-check`）、单条安全硬删除（`DELETE /api/v1/admin/products/{product_id}`）与原子批量安全硬删除（`POST /api/v1/admin/products/delete/batch`，支持 1 至 100 条并校验 `revision`）。服务端按严格锁序复核 10 项阻断条件（在售状态、订单明细、库存预占、非零占用库存、售后库存回补流水、限购记录、购物车、广告绑定、会员价格规则、分佣金额规则）；全部通过后按宽松库存口径在单事务内按外键顺序自动清理规格映射、规格值、规格属性、商品属性值、未交易人工/归档库存记录、库存账户、SKU、轮播与详情图绑定（保留 `assets` 素材原图）及商品主记录。
- 后端同步在 `ProductRead` 向后兼容补充只读可选字段 `merchant_name` 并在商品列表按页批量回填绑定商家名称（零 N+1 查询）；重新导出根 `openapi.json` 并生成 `@pinjie/api-client`。
- 管理端商品管理页（`/catalog/products`）将列表“类型”列更新为“商家”列展示绑定商家名称；扩展 `StandardConfirmModal` 支持 `confirmDisabled`；接入行内删除（在售中置灰提示先下架）、单条删除自动预检弹窗（展示阻断清单或即将清理的 SKU/规格/图片绑定/库存记录明细）及受控批量删除；同步将左侧菜单“运营中心”调整至“财务中心”下方、“系统管理”上方。本机开发库 `guizhouzhongying_dev` 已同步 `products:delete` 权限目录并复查无差异；全栈轻量与治理门禁通过，重型自动化测试与动态视觉验收未执行。

### 内容碎片（block）全栈管理与小程序全局调用

- 数据库与后端新增 `content_blocks`（全站唯一 `code` 内容碎片表）与 `content_block_assets`（碎片图片资产引用表）模型及 `20261201_02` Alembic 迁移（默认空表、不预置固定碎片）；抽离公共 `app/core/miniapp_paths.py` 供广告与碎片共享 32 个已注册小程序页面白名单；新增独立 `app/core/block_html.py`（`block_html_v1`）基于 `html5lib` 执行严格 HTML 白名单净化，强制所有图片均来自管理端已核验静图资产并按 `Asset.id` 升序加锁同步写入引用表；新增 `ImageProfile.CONTENT_BLOCK`（1440×2880、500 KiB WebP + 480px 缩略图）压缩档位并在 `AssetService` 资产删除环节拦截正在被内容碎片使用的图片（HTTP 409）；新增 `blocks:read`、`blocks:create`、`blocks:update`、`blocks:delete` 四项权限并将权限目录版本升级至 `2026-12-01.2`。
- 后端交付公开单编码与多编码批量查询接口（`GET /api/v1/blocks/{code}` 与 `GET /api/v1/blocks?codes=...`，未命中、停用或排期外稳定返回 `exists=false` 与空内容，公开下发自动剥离内部 `data-asset-id`）及管理端分页、详情、新建、编辑、原子批量启停、单条与原子批量硬删除接口；同步导出根 `openapi.json` 并重新生成 `@pinjie/api-client`。
- 管理端在“运营中心”（`/marketing`）一级菜单下新增二级菜单“内容碎片”（`/marketing/blocks`），基于已锁定的 Tiptap 3 套件零新增依赖封装增强编辑器 `BlockRichTextEditor`（不改变现有商品说明受限 `RichTextEditor` 边界）：支持纯文字排版、左/中/右对齐、工具栏直接上传本地图片、从素材库选择文章或商品素材图片、以及给选中文字或选中图片添加链接（快捷选择常用小程序页面、绑定商品、绑定商品分类或输入站内路径与外部 `https://` 链接）；列表提供编码一键复制、小程序 `<ContentBlock code="..." />` 调用代码一键复制、图片数与纯文本预览、派生运行态筛选、行内启停、原子批量启停/删除与 `StandardConfirmModal` 删除确认。
- 小程序在 `app.config.ts` 全局注册 `mp-html` 原生组件，抽离共享 `src/lib/miniapp-navigation.ts` 供广告与碎片共用；新增独立公开模块 `apps/miniapp/src/features/content-blocks/`，导出 `<ContentBlock code="..." />` 组件（支持 `plain`/`card` 容器变体，无有效内容或异常时零高度静默隐藏）与 `useContentBlocks` 批量查询 Hook，并在“我的”页面“我的服务”下方接入编码 `mine_bottom`；通过预处理将站内 `href` 统一加上 `miniapp://` 前缀并关闭 `mp-html` 默认 `copy-link`，彻底规避组件内置默认跳转双跳或绕过登录校验，站内链接走统一路由分发、外部 `https://` 链接自动复制并提示在浏览器打开。本机开发库 `guizhouzhongying_dev` 已完成仓库外备份校验并升级至 `20261201_02`（`alembic check` 无漂移），权限目录已同步且复查无差异；全栈轻量与治理门禁通过，重型自动化测试与动态视觉验收未执行。

### 运营广告分类与广告管理

- 数据库与后端新增 `ad_categories`（广告分类）与 `ads`（广告内容）模型及 `20261201_01` Alembic 迁移（默认空表、不预置固定分类）；扩展 `ImageProfile.AD_BANNER` 压缩档位（1440px、400 KiB WebP + 480px 缩略图）并在 `AssetService` 资产删除环节拦截正在被广告引用的图片；新增 `ads:read`、`ads:create`、`ads:update`、`ads:delete` 四项权限并升级目录版本至 `2026-12-01.1`。
- 后端交付公开广告投放接口（`GET /api/v1/ads/categories/{code}` 与多编码批量查询 `GET /api/v1/ads/categories?codes=...`，支持可选消费者令牌识别受众定向、实时过滤停用分类/排期外/已下架商品或停用分类死链，未配置分类稳定返回空列表）及完整管理端分页、单条详情、新建、编辑、原子批量启停、单条/批量硬删除与空分类删除保护接口；同步导出根 `openapi.json` 并重新生成 `@pinjie/api-client`。
- 管理端新增独立一级菜单“运营中心”（`/marketing`），下设“广告管理”与“广告分类”两个二级页面：支持按编码人工创建分类与一键复制、按关联广告数一键下钻查看、广告图片上传与素材库选择、默认无跳转的四种结构化跳转配置（无跳转、商品远程搜索绑定、商品分类树绑定、受控小程序路径快捷模板与自定义输入）、定时排期、受众定向、派生运行态与目标失效原因提示、原子批量启停与 `StandardConfirmModal` 删除确认。
- 小程序新增独立 Feature `apps/miniapp/src/features/advertising/`（公开导出 `AdSlotBanner`、`adCategoryQueryKey` 与统一跳转分发器 `openAdTarget`，提取共享分类 Tab 跳转基础层消除循环依赖），在首页搜索栏下方接入 `home`、在“我的”商家/物业工作台下方与“我的服务”上方接入 `mine`，支持轮播/单图/双列宫格形态与无有效广告零高度自动隐藏，全量样式消费标准配色 tokens。本机开发库 `guizhouzhongying_dev` 已完成仓库外备份校验并升级至 `20261201_01`（`alembic check` 无漂移），权限目录已同步且复查无差异；全栈轻量与治理门禁通过，重型自动化测试与动态视觉验收未执行。

### 小程序物业工作台与积分发放完善

- 后端在 `apps/backend/app/api/local_commerce_router.py`、`local_commerce_schemas.py`、`local_actors.py` 与 `db/repositories/local_commerce.py` 中完成物业发分与台账查询升级（无数据库表结构或迁移变更）：新增 `require_property_readonly` 鉴权依赖与 `GET /api/v1/property/overview`（北京时间今日/本月/累计发放笔数与大整数积分字符串聚合，支持停用态只读查历史）；向后兼容扩展 `PropertyTargetRead.available_points`（查会员时返回目标当前可用积分，兼容管理端绑定查人接口）与 `PropertyGrantRead`（补充 `target_display_name` 与 `target_phone_masked` 批量脱敏回填，取代前端裸 UUID 展示）；扩展 `GET /api/v1/property/points/grants` 支持 `date_range`（`all/today/7d/month`）与完整手机号精确反查（严禁片段模糊扫号），并将记录分页与 `GET /api/v1/property/points/grants/by-request/{request_id}` 开放停用态本人只读查看（查人与发分写入继续严格校验启用态）。同步导出根 `openapi.json` 并重新生成 `@pinjie/api-client`。
- 小程序在“我的”页面新增独立“物业工作台”卡片（`PropertyWorkbenchCard.tsx`，全量消费标准配色 tokens，并移除原“我的服务”中重复的“物业发放积分”格子）：展示物业名称与启停状态胶囊、简洁通栏「给业主发放积分」主按钮、右上角「发放记录」入口、本地未确认请求与停用态警示条及今日发放/今日发分/累计发分三列速览条（与精简后的商家工作台布局对称，不设底部快捷图标栏）；同步将 `PropertyPointsPage.tsx` 重构为“发放积分 / 发放记录”双 Tab 页面，查会员确认卡展示目标昵称、脱敏手机号与当前可用积分（未建账明确拦截提示），内置 `50 / 100 / 200 / 500` 常用积分胶囊与常用备注快捷标签（仅填入不自动提交），保留强确认弹窗与原请求幂等恢复并新增成功结果卡，记录页支持统计看板、时间筛选、完整手机号精确反查及触底连续加载，并补齐 `/subpackages/local/property/index` 带参认证回跳白名单。全栈轻量与治理门禁通过；重型自动化测试与微信真机动态验收未执行。

### 小程序商家工作台与全栈经营财务功能完善

- 后端在 `apps/backend/app/api/local_commerce_router.py`、`local_commerce_schemas.py`、`local_actors.py`、`redemptions.py`、`merchant_finance.py` 及对应 Repository 中实现商家工作台全栈只读与核销增强能力（无数据库表结构或迁移变更）：新增 `GET /api/v1/merchant/overview`（北京时间今日/本月/累计核销、待核销订单数与待对账/待打款/已结清/累计全额应收聚合）、`GET /api/v1/merchant/pending-orders`（脱敏待核销备货单，严禁返回核销码、二维码与买家完整手机号）、`GET /api/v1/merchant/settlements/{settlement_id}`（批次汇总、所属核销应收明细与不可变付款/冲正历史时间线）、`GET /api/v1/merchant/store`（门店只读资料快照与脱敏授权手机号）与 `GET /api/v1/merchant/products`（本店在售到店商品及各 SKU 售价、单件最高可抵积分与实时可用库存）；向后兼容扩展核销预览/记录与应收/结算查询字段及筛选参数，并将商家本人只读查询统一由 `require_merchant_readonly` 鉴权以支持已停用商家继续核对历史账目（核销写入仍严格校验启用态）。同步导出根 `openapi.json` 并重新生成 `@pinjie/api-client`。
- 小程序在公共 `Icon` 组件按需新增 NutUI `Scan`、`Store`、`Copy` 图标，将“我的”页面原混排的商家格子升级为独立“商家工作台”卡片（`MerchantWorkbenchCard.tsx`）：支持点击主按钮一键调起微信扫码经纯内存一次性中转直达核销自动预览、今日经营与待对账速览、停用态警示与四大快捷入口；重构 `RedemptionPage.tsx`（扫码自动预览、结构化商品规格与现金/积分明细、原 `request_id` 幂等恢复、成功结果卡直达继续扫码与应收账单、核销记录按时间/订单号筛选与触底连续加载）与 `MerchantFinancePage.tsx`（顶部四指标汇总卡、核销应收与结算批次双 Tab 及状态筛选）；新增 `MerchantSettlementDetailPage.tsx`（批次订单清单、付款凭据复制与付款/冲正时间线）与 `MerchantStorePage.tsx`（门店只读自查、待核销备货单、在售商品库存与积分上限清单、主页预览及微信卡片转发），并同步公开门店详情页 `useShareAppMessage` 转发能力与认证回跳白名单。全栈轻量与治理门禁通过；重型自动化测试与微信真机动态验收未执行。

### 小程序订单列表视觉重构与本人待处理订单计数接口

- 后端在 `apps/backend/app/api/transaction_router.py`（置于 `/orders/{order_id}` 之前）、`trade_queries.py`、`trade_query_schemas.py` 与 `lifecycle/schemas.py` 中新增无破坏性本人只读聚合接口 `GET /api/v1/orders/summary`（返回 `pending_payment` 与 `awaiting_delivery` 全量笔数），扩展 `TradeFilter` 支持 `refund_completed` 筛选并在 `FulfillmentRead` 补充只读可选字段 `cancelled_at`（保持既有接口零破坏、零冲突），同步导出根 `openapi.json` 并重新生成 `@pinjie/api-client`。
- 小程序按最新视觉稿重构订单列表页（`apps/miniapp/src/features/orders/OrdersPage.tsx` 与 `order-list.scss`，全量复用标准配色 tokens）：顶部提供“全部、待付款、待核销、已完成、已取消、已退款”六个胶囊筛选并接入 `/orders/summary` 展示待付款/待核销金柑橙真实全量角标；订单卡片直接消费 `merchant_snapshot`（零 N+1 请求）展示商家 LOGO、店名及跳转商家详情、语义状态标签（已退款为带 `Refund` 图标的晴霜蓝胶囊）、商品行与规格标签、待付款实时倒计时提示条（到零仅提示不自动取消）、待核销一单一码 7 天未用自动退款说明条、已退款绿色“已原路退回 ¥X + Y 积分”提示条、下单/核销/退款时间、暖色 `已抵 X 积分` 标签、件数及实付/应付汇总（已取消与已退款采用次要灰蓝字），并按状态提供“取消订单 / 微信付款”“导航 / 查看核销码”“再来一单”胶囊操作按钮及触底连续加载与“没有更多订单了”底栏。重型自动化测试与微信真机动态验收未执行。

### 小程序结算无感提交与内存防重优化

- 小程序结算会话（`apps/miniapp/src/features/checkout/draft.ts`）改为纯内存管理，不再向 `Taro.setStorageSync` 持久化结算草稿，并在进入结算时自动清理历史版本残留的旧缓存键；同时从“我的”服务区（`apps/miniapp/src/features/account/entries.ts`）移除“继续结算”入口。
- 小程序确认订单页（`CheckoutPage.tsx` 与 `checkout.scss`）移除独立的“请先确认原下单结果”拦截页与二次确认弹窗，底部主按钮文案更新为“确认提交订单”：点击后直接提交并立即禁用按钮与积分输入，原地等待异步结果；建单成功后直接清理关联购物车条目并 `redirectTo` 跳转至订单详情/支付页；明确业务或服务拒绝改为复用小程序原生标准弹窗（`Taro.showModal` + `modalColors`）展示具体原因与追踪编号（报价变动自动刷新最新金额并弹窗提示），避免顶部卡片挤压排版；网络超时或未知 `5xx` 在解锁前自动静默查询 `GET /api/v1/orders/by-request/{request_id}`，已建单则直接跳转，未确认则弹窗提示原因并在未改积分前继续复用原 `request_id` 防止重复下单（后端幂等校验与查单接口保持不变）。重型自动化测试与微信真机动态验收未执行。
- 小程序订单详情页（`OrdersPage.tsx`、`PaymentPanel.tsx` 与 `order-detail.scss`）移除“查询付款与订单结果”“联系帮助支持”“取消订单”“查看售后记录”和“刷新订单状态”五个冗余按钮，并将待付款订单的“取消订单”操作迁移至订单列表页卡片内；同步按最新视觉稿重构未支付（`pending_payment`）、已付款待核销（`local` + `awaiting_delivery`）、已核销已完成（`local` + `delivered`）、已取消（`cancelled`）与已退款（`refund_completed`）全部五个核心状态的订单详情页：后端 `ConsumerTradeOrderRead` 向后兼容新增只读可选字段 `cancelled_at` 与 `cancel_reason` 并同步 OpenAPI 与 API 客户端；未支付页展示深蓝品牌 Banner、商家卡、商品与金额、微信支付选中态及吸底支付栏；待核销、已完成与已退款页均动态切深钴蓝白字导航栏并承载票券缺口大卡（二维码/核销完成圆标/退款成功圆标与退回金额积分、对应操作胶囊按钮，已退款页同时复用既有 `GET /api/v1/refunds?order_id=...` 呈现三步退款进度时间线与绿色“退款合计”汇总条）；已取消页动态切深灰蓝白字导航栏并承载票券大卡（双层灰蓝叉号圆标、取消时间、取消原因与全宽“再来一单”按钮）及灰蓝未支付金额与商家/订单信息卡。重型自动化测试与微信真机动态验收未执行。
- 小程序商品详情页（`ProductDetail.tsx` 与 `detail.scss`）优化单规格商品购买路径与规格弹层高度：当商品仅有单一可售 SKU 时，点击底栏“加入购物车”或“立即购买”免弹层直通，直接按默认规格与已选数量（默认 1 件）提交加购或进入结算（异常时弹出标准微信提示框，仍保留点击规格行打开弹层调整数量）；规格弹层移除固定 `80vh` 高度与多余的“默认规格”占位条，改为按内容自适应高度并以 `max-height: 80vh` 封顶，数量区升级为左右同行紧凑布局，消除少规格场景留白。重型自动化测试与微信真机动态验收未执行。

### 小程序购物车视觉重构与单件可抵积分展示

- 后端在 `ConsumerCartItemRead` 新增只读字段 `max_points_deduction`（`int = 0`）、`merchant_name` 与 `merchant_logo_url`，`CartService.list` 对到店可售商品按 `min(sku.max_points_deduction, int(sku.price))` 计算单件最高可抵扣积分并批量回填商家名称与 LOGO；`CartService.add` 与 `CartService.update(selected=True)` 在用户锁事务内原子取消其他商家的选中态以自动切换结算商家；同步导出根 `openapi.json` 并重新生成 `@pinjie/api-client`。
- 小程序在公共 `Icon` 组件按需引入 NutUI 线性删除图标 `Del`，并按最新效果图将购物车页重构为按商家分组互斥结算卡片（`CartPage.tsx` 与 `cart.scss`）：顶部展示到店一单一码与自动切换结算商家说明条；每个商家独立卡片头部提供商家全选、圆形 LOGO/首字头像、跳转商家详情及 `本次结算` / `需单独结算` 状态标签；商品行含圆形勾选框、缩略图、右上角删除图标、规格与 `最高抵 X 积分` 暖色标签、价格红单价及胶囊数量步进器；底栏保留双层汇总与“全选本店”切换，跨商家或操作异常采用标准微信弹窗与轻提示。重型自动化测试与微信真机动态验收未执行。

### 到店交易去地址残留与结算积分体验优化

- 小程序从“我的”服务入口移除“收货地址”菜单，从 `app.config.ts` 移除 `addresses/index` 分包路由并移出登录回跳白名单；订单列表移除“待发货”“待收货”筛选并将 `awaiting_delivery` 标签统一为“待核销”，到店订单详情隐藏零运费行；整单退款申请与详情按到店模式区分文案与积分/现金明细，并同步更新协议、隐私说明和帮助页中的到店核销口径（后端 `/addresses` 接口及历史订单快照保持兼容）。
- 小程序同步按视觉稿优化商品详情多规格选择弹层（`ProductDetail.tsx` 与 `detail.scss`）：头部展示动态价格（未选齐显示起价、选齐显示精准单价）与已选/待选规格摘要，未选规格组展示暖色“必选”标签，规格项升级为胶囊按钮且已选态为深钴蓝实心底配白色勾选图标，数量步进器与底部主操作按钮同步升级为圆角与全圆角胶囊样式。
- 小程序按最新视觉稿重构确认订单页（`CheckoutPage.tsx` 与 `checkout.scss`，全量复用标准配色 tokens）：呈现结算商品卡（到店消费标签、种/件汇总、缩略图及无图首字回退、规格与单行可抵积分标签）、积分抵扣卡（自动按 `min(商品抵扣上限, 用户可用积分)` 填满最大积分、手改积分自动纠偏上限并防抖/失焦重算、右侧一键“不使用积分/用满积分”与“已自动用满”状态、不可抵扣时隐藏输入框）、金额汇总卡（商品总额、积分抵扣红字负额、大中小号微信应付金额）、无底色三条短提示（配天青深 NutUI 券/信息/退款线性图标，含 7 天无消费自动退款提示），以及左侧应付金额配右侧胶囊“确认创建订单”按钮的固定底栏；通过购物车进入结算并在提交订单成功后自动清除对应的购物车商品并刷新角标；移除“获取最新报价”按钮，退出未提交页面自动清理草稿，零现金应付订单弹窗明确提示成交后立即出核销码。
- 管理端在侧边栏隐藏“平台运费”菜单（`hideInMenu: true`，保留权限与路由兼容），并修正到店订单详情抽屉原“收货快照：虚拟订单无地址”误导文案为“到店整单核销（无收货地址）”及成交总额、积分抵扣与现金应付明细。重型自动化测试与浏览器/微信动态视觉验收未执行。

### 商家管理列表优化与核销手机号搜索

- 后端升级 `LocalActorsRepository` 搜索逻辑，商家与物业列表搜索直接支持 11 位中国大陆核销手机号、E.164 号码及部分号段匹配；`GET /api/v1/admin/merchant-receivables` 与 `GET /api/v1/admin/merchant-settlements` 新增可选 `phone` 查询参数按商家核销手机号筛选（保留原 `merchant_id` 兼容）。同步导出根 `openapi.json` 并重新生成 `@pinjie/api-client`。
- 管理端“商家管理”页（`/local-commerce/merchants`）移除“商家 ID”列，在“地址”列前新增“营业时间”与“联系电话”列，将“状态”列移至“地址”列后，“身份关联”列精简为 `已关联` 与 `等待绑定` 标签，并更新搜索框提示；“商家应收与结算”页（`/local-commerce/settlements`）搜索框切换为按商家核销手机号筛选。重型自动化测试与浏览器动态视觉验收未执行。

### 用户管理综合升级与多维下钻闭环

- 后端扩展 `AdminUserRead` 按权批量回填 `member_level`（`members:read`）与 `wallet_summary`（`wallets:read`），`GET /api/v1/admin/users` 新增 `member_level_id` 筛选；新增 `GET /api/v1/admin/users/{user_id}/wallet-ledgers`（`wallets:read`）支持佣金/消费双轨钱包余额与不可变流水查询（兼容未建账与回收站只读审计）；新增 `GET /api/v1/admin/users/{user_id}/overview`（`users:read`）按各模块权限分段返回用户基础档案、微信绑定布尔态、最近活跃时间、会员与三级团队规模、三项资产速览及消费统计与最近 5 笔订单；管理端新建与编辑用户接口支持站内头像资产校验并更新 `users.avatar`。同步导出根 `openapi.json` 并重新生成 `@pinjie/api-client`。
- 管理端新增跨页面公共组件 `WalletLedgerDrawer`（双轨钱包切换与中文不可变流水，复用于用户管理与钱包管理页）与 `MemberHistoryDrawer`（等级变更与资格贡献双 Tab 抽屉），并新增用户管理专属 `UserDetailDrawer`（支持站内切换直属推荐人详情、直达积分/钱包/会员历史抽屉及快捷跳转订单与推荐关系页）；统一多层抽屉与弹窗层级（详情 `990`、二级互斥流水抽屉 `1010`、积分调整弹窗 `1020`），避免下钻被遮挡。
- 管理端“用户管理”页（`/membership/users`）移除“邮箱”列，首列融合 32px 头像、微信自动生成长用户名列表缩写为最后 12 位（悬停看全称，详情页完整展示并支持复制）及点击打开用户综合详情，业务身份列的商家与物业标签对称支持点击管理授权，新增“会员等级”列（含筛选）与“佣金余额”列；贴合小程序静默注册与无密码架构，从管理端界面移除“新建用户”与“重置密码”入口（保留后端既有接口），编辑用户资料弹窗移除邮箱并接入头像上传、二次确认移除及顶部只读用户名/手机号展示，操作列低频项（查看会话、移入回收站）收进防换行“更多”下拉菜单；同步扩展 `CommerceList`、订单履约页、推荐关系页支持 URL 查询参数自动过滤及积分管理页复用用户名展示规则。重型自动化测试与浏览器动态视觉验收未执行。

### 用户管理积分列与积分流水抽屉交互优化

- 后端扩展 `AdminUserRead` 新增可选 `points_summary`（`account_id`、`available_points`、`frozen_points`、`debt_points`），仅在管理员具备 `points:read` 权限时于用户列表通过单条批量查询回填，避免 N+1 且不向无权角色暴露积分余额；新增 `GET /api/v1/admin/users/{user_id}/points-ledgers`（`points:read`）返回实时账户余额与不可变积分流水分页（含管理员/物业操作员归属与剩余可冲销额度），历史未初始化积分账户的用户与回收站用户均可稳定查询不报 404。同步导出根 `openapi.json` 并重新生成 `@pinjie/api-client`。
- 管理端抽离跨页面公共宽版抽屉 `PointsLedgerDrawer`（`Drawer size={960}`），统一展示实时可用/冻结/欠积分余额概览、未建账提示、9 列不可变流水明细、右上角“调整积分”主入口（停用与回收站用户禁用并提示）以及授予流水行内快捷“冲销”操作，并在调整后联动刷新用户列表与积分账户/流水缓存。
- 管理端“用户管理”页（`/membership/users`）在“业务身份”列后新增可点击“积分”列（无论 0 或非 0 均可点击打开流水抽屉，存在冻结或欠积分时轻量标注并悬停展开明细），并将原操作列“调整积分”按钮收敛至流水抽屉头部；“积分管理”页（`/membership/points`）同步复用同一公共流水抽屉。重型自动化测试与浏览器动态视觉验收未执行。

### 图标与 LOGO 上传前 1:1 适配与展示统一

- 管理端新增零依赖原生 Canvas 工具 `apps/admin/src/lib/logo-square-adapt.ts` 并升级 `BrandLogoPicker`：上传品牌 LOGO、商家 LOGO 与分类图标时自动检测原图宽高，已是 1:1（允许 2px 且比例 ≤ 1.02 误差）的图片直接上传，非正方形图片弹出方形与圆形双实时预览窗，支持“完整适配 1:1（透明底，推荐）”“完整适配 1:1（白底）”“居中裁剪为 1:1”和“保留原比例上传”，保留既有素材库选择与移除二次确认流程，并同步分类图标提示文案至 ≤ 400px WebP 规格。
- 小程序将商品详情页商家卡片与商家详情页顶部商家 LOGO 的渲染模式统一设为 `mode='aspectFit'`，与首页品牌商家、商家列表及分类页保持一致，避免非正方形 LOGO 被裁切；重型自动化测试与浏览器/微信动态视觉验收未执行。

### 用户业务身份展示与快捷授权管理

- 后端扩展 `AdminUserRead` 与 `LocalRolesRead`，新增结构化商家与物业业务身份摘要（`merchant_role`、`property_role`，含 `id`、`name`、`is_active`）；`GET /api/v1/admin/users` 新增 `business_role`（`all`、`member_only`、`merchant`、`property`）筛选并批量聚合查询避免 N+1；新增 `GET /api/v1/admin/property-operators/{operator_id}` 单条物业授权详情查询接口（`property-operators:read`）。同步导出根 `openapi.json` 并重新生成 `@pinjie/api-client`。
- 后端 `LocalActorsService.roles` 在用户已绑定可信手机号且与业务表号码一致时返回 `merchant_role` 与 `property_role` 摘要，`merchant_id` 与 `property_operator_id` 继续仅在启用态非空，保持既有权限裁决与操作入口控制边界不变。
- 管理端经 `features/local-commerce/index.ts` 公开导出 `MerchantEditModal` 与 `PropertyOperatorEditModal`；“用户管理”页新增“业务身份”列与业务身份筛选，仅当用户存在商家或物业身份且当前管理员拥有对应查看与更新权限时，显示“管理商家授权”或“管理物业授权”按钮拉起编辑弹窗（沿用原接口、权限与乐观锁 `revision`），无关联身份时不显示相关按钮。
- 小程序“我的”页面顶部个人信息区消费 `/users/me/business-roles` 身份摘要，按标准配色语义展示普通会员以及关联商家/物业的名称与启停状态；服务区核销、应收与发分入口继续严格依赖启用态 ID 显隐。重型自动化测试与浏览器/微信动态验收未执行。

### 图片自适应压缩转 WebP 与 480px 双文件缩略图

- 数据库新增 `20261125_02` Alembic 迁移，为 `assets` 表补充可选的 `thumb_file_key`、`thumb_url`、`thumb_file_size`、`thumb_width` 和 `thumb_height` 列及 `uq_assets_thumb_file_key`、`ck_assets_thumb_metadata` 约束；本机开发库 `guizhouzhongying_dev` 已升级至 `20261125_02` 且 `alembic check` 无漂移。
- 后端重构图片上传流水线：`POST /api/v1/assets/upload` 新增可选 `image_profile` 档位参数（`product_gallery`、`product_detail`、`merchant_album`、`logo_icon`、`avatar`），入口接收上限放宽至 20 MiB（头像与站点 Logo 10 MiB），通过 Pillow 自动固化 EXIF 方向并剥离元数据、归一化 sRGB、只缩不放等比缩放、阶梯质量统一转为 WebP；商品详情单图压宽至 ≤ 1200px 后若高 > 2400px 直接拦截并提示切图；`product_gallery` 与 `merchant_album` 自动派生 480px 缩略图。`LocalStorageProvider` 同步扩展主图与缩略图双文件原子提交、补偿清理与删除日志恢复。
- 后端扩展 `AssetRead`、`ProductImageRead`、`PublicProductRead`（`cover_thumb_url`）、`MerchantAlbumImageRead` 与 `PublicMerchantAlbumImageRead`（`thumb_url`），导出根 `openapi.json` 并重新生成 `@pinjie/api-client`。同时预留离线存量历史图片优化脚本 `scripts.optimize_legacy_image_assets`（默认 `--dry-run` 只读预演，显式 `--apply` 执行）。
- 管理端新增零依赖原生 Canvas 超大图轻量预缩工具（`> 3 MiB` 或长边 `> 2400px` 时预缩至 2400px 以加快上传），全量上传入口透传对应 `image_profile` 并放宽原图上限，素材库与画廊列表优先展示 480px 缩略图、点击预览高清图。
- 小程序全量网络业务 `<Image>` 开启 `webp` 属性，商品列表与商家详情横滑相册优先渲染 480px 缩略图，详情轮播与原生全屏预览保留高清图，iPad 维持非 `resizable` 兼容模式。1Panel OpenResty 配置为 `/static/uploads/` 与 `/static/settings/` 补充不可变强缓存响应头；重型自动化测试与微信动态验收未执行。

### 商家相册管理与小程序详情展示

- 后端新增 `merchant_album_images` 有序关联表与 `20261125_01` Alembic 迁移，复用平台 `assets`（`product` 场景）保存门店环境、门头与资质证书等静态图片（JPG/PNG/WebP，单家最多 20 张，单图 ≤ 5 MiB，整组 ≤ 50 MiB，核验可信尺寸与单帧静态图），保存时按 `Asset.id` 升序统一加锁并接入资产删除引用拦截。
- 后端拆分商家列表与详情契约：新增 `GET /api/v1/admin/merchants/{merchant_id}` 返回完整相册明细，管理端商家列表补充 `album_image_count` 聚合计数；`GET /api/v1/merchants/{merchant_id}` 返回 `PublicMerchantDetailRead` 公开有序相册投影，公开列表继续保持轻量；`PUT /api/v1/admin/merchants/{merchant_id}` 仅在显式提交 `album_image_asset_ids` 时更新相册，避免缺字段静默清空与契约破坏性变更。同步导出 `openapi.json` 并重新生成 `@pinjie/api-client`。
- 管理端商家列表新增相册张数列；新增/编辑商家弹窗加宽至 `880px` 并拆分为“基础资料”与“商家相册”双 Tab，支持多图串行上传队列、失败原位重试、从素材库多选、任意位置排序与 `StandardConfirmModal` 移除二次确认，与基础资料一次保存生效。
- 小程序商家详情页在商家基础信息下方、商家商品上方新增固定高度（`180 rpx`）横向滑动商家相册（默认显示 2.5 张图片，可左右滑动查看更多）并支持微信原生全屏左右滑动预览，无相册图片时自动隐藏区块。本机开发库 `guizhouzhongying_dev` 已备份并升级至 `20261125_01` 且 `alembic check` 无漂移；重型自动化测试与微信动态验收未执行。

### 管理端积分手机号查人与流水归属优化

- 后端新增 `POST /api/v1/admin/points-adjustments/lookup-user` 接口（`points:adjust` + CSRF），支持按 11 位手机号或 E.164 号码核验有效已绑手机号用户并返回当前积分余额；`PointsService.adjust` 补充事务内目标用户存在及启用状态校验，继续保持后台发分计入升级资格、物业发分不计入的既有规则。
- 后端新增管理端积分只读编排服务 `AdminPointsService`，积分账户列表支持按手机号筛选并展示用户与手机号，积分流水联查展示后台管理员、物业名称及物业管理员对应用户 ID，并计算每笔授予流水的剩余可冲销额度。
- 管理端积分管理页升级为 `ProTable`，人工授予/冲销弹窗改为输入手机号自动查询并锁定目标用户（未查出有效用户禁止提交），流水抽屉新增可冲销授予流水的“快捷冲销”入口。
- 抽离公共组件 `PointsAdjustModal`，管理端用户管理页操作列新增“调整积分”按钮（按 `points:adjust` 权限展示、停用用户禁用），复用同一积分调整弹窗并自动拉取目标用户当前积分余额。

### 管理端用户与会员手机号展示及搜索

- 后端管理端用户列表与详情响应补充已验证手机号字段（`phone_e164`、`phone_bound`、`phone_verified_at`），用户列表搜索支持按手机号模糊匹配。
- 后端管理端会员列表与选中导出新增只读查询模型 `AdminMemberProfileRead`，关联用户表返回会员已验证手机号并支持按手机号筛选，同步更新 `openapi.json` 与 `@pinjie/api-client`。
- 管理端用户管理页、会员档案页与推荐关系网络页新增手机号列（中国大陆号码去除 `+86` 前缀，支持复制与悬停查看验证时间，未绑定显示标签）及手机号搜索筛选；保留只读语义，不开放后台手工改号。

### 小程序商品详情购物车入口

- 商品详情底栏增加购物车图标和件数角标，点击进入购物车。加购成功后立即刷新数量。

### 小程序加购成功提示

- 商品详情确认加购成功后弹出“已加入购物车”提示，1.5 秒后自动消失。

### 小程序操作按钮间距

- 会员中心、钱包、积分、推荐分享和订单售后等页面的相邻全宽按钮增加 `16 rpx` 纵向间距。

### 微信手机号绑定超时

- 手机号验证的应用凭据获取与换码共用 15 秒预算，单次连接上限为 10 秒。绑定请求在小程序端等待最多 20 秒。应用凭据获取失败或收到明确拒绝时可重新授权，结果未确认时先查询账户状态。

### 小程序商品详情价格

- 售价右侧展示与列表同款的最高可抵扣积分标签，随规格更新。参考价文案改为“市场价”，金额使用删除线。

### 首页品牌商家

- 首页“热门商家”更名为“品牌商家”，每家商户采用高 `168 rpx` 的独立白色圆角卡片。圆形 LOGO 与店名上下居中排列，店名固定单行，超出部分直接裁切。

### 首页分类图标更新

- 小程序首页通过样式将分类图片裁成圆形，缺图或图片加载失败时使用圆形首字占位。
- 本机 `guizhouzhongying_dev` 的 8 个一级分类已更新为用户提供的 `192×192` PNG，图片存入后台受控上传目录。新资产绑定、磁盘文件哈希和公开分类服务返回地址核验通过；旧图与恢复记录保留，微信动态视觉验收未执行。维护详情见[分类图标计划](plans/2026-11-18_小程序首页八宫格分类与后端分类图标初始化计划.md#17-贵州众赢开发库分类图标更新)。

### 购物车登录加载态

- 修复购物车点击登录时文字后方出现粉红色块的问题：补齐 NutUI 主按钮禁用色，并清除内部文字节点重复状态类带来的背景，沿用外层按钮的统一配色。保留加载反馈、禁用与跳转行为；微信动态视觉复验未执行。

### 微信登录超时预算

- 微信登录换码单次连接上限调整为 10 秒、换码总预算调整为 15 秒，小程序仅登录请求使用 20 秒预算。保留共享客户端、其他接口和微信获取 code 的超时设置，不自动重放 code；新增不含凭据的异常分类、耗时及请求追踪日志。实施与验证见[微信登录超时预算调整计划](plans/2026-11-23_微信登录超时预算调整计划.md)，真实微信登录恢复尚未验收。

### 小程序组件注入

- 开启微信组件按需注入，并为商品详情、商家详情的 `mp-html` 配置原生 `view` 占位，实现首次渲染时注入；补充 Taro 页面配置类型，保留既有内容显示条件与登录链路。类型、Lint、Markdown、工作区及边界检查通过，已核对现有开发产物包含三处配置；未另行执行微信构建、Vitest、开发者工具性能检查和真机动态验收。

### 小程序配色标准

- 依据用户确认的 `output/Palette2.dc.html` 定版[小程序标准配色](docs/design/miniapp/color-standard.md)，并完成全部 32 个路由的源码主题迁移。主操作使用深钴蓝，价格红、积分橙黄、风险提示与成功状态独立；钱包余额及流水保持墨蓝。统一色板同步 Sass、原生参数、TabBar 八张同源图标、账户背景、登录插画及分享封面，保留布局、业务和平台控件。微信原生数量角标无颜色参数，继续使用平台外观；旧图集保留参考。实施与轻量验证见[配色迁移计划](plans/2026-11-23_小程序全端标准配色迁移计划.md)，微信构建、Vitest、真机视觉与动态交互验收未执行。

### 商品调整

- 新建商品默认且仅允许实物，Admin 显示固定类型。本机开发库的 3 件到店商品已统一为实物，SKU 定价、积分上限、库存及到店核销方式保留。
- Admin 新建商品时，默认 SKU 和每个销售规格组合的初始库存统一预填 10000 件，保存前可调整。
- 小程序商品详情的商家卡片分两行展示。首行放 LOGO、单行省略的店名与地址，次行左侧放已填写的营业时间与拨号入口，右侧放商家详情链接。LOGO、店名和详情链接均可进入商家页。
- 小程序商品详情的“联系商家”使用默认文字色。“商品说明”为空时隐藏整个区块，详情图集独立展示。
- 小程序分类页移除右侧顶部的分类名称、商品数量和“本分类商家”标题，直接展示适用的筛选内容。
- 修复小程序分类页商家 LOGO 的图片容器缺少高度导致图片不显示的问题。
- 小程序分类页顶部改用浅灰胶囊搜索框，右侧内嵌实心“搜索”按钮。
- 小程序分类商品列表改用圆角大图、多规格和积分抵扣标签，售价与划线参考价并排，单规格和多规格统一使用加号进入详情。
- 小程序首页以分类页同款搜索框替代平台名称和描述，在八宫格下展示横滑热门商家与双列推荐商品。推荐卡片显示积分抵扣与分层价格。
- 小程序分类商家区展示商家总数、LOGO 与店名，默认单行横滑并露出约半个第 5 家。超过 4 家可点“全部”原地展开。点击商家筛选商品，再点同一家恢复当前范围的全部商品。
- 独立商家列表支持营业中筛选、触底分页和拨号。后台新增成对的可选门店坐标，录入后可从完整卡打开地图。坐标迁移为 `20261123_01`。
- 小程序「全部商家」统一使用详细卡片，分行展示已填写的地址和营业时间。

### Added

- 新增商家与物业附加身份、后台手机号授权与可信自动关联、物业幂等发分及本人记录。商品绑定商家并按 SKU 设置积分上限，支持微信现金、积分加现金和纯积分到店成交；整单一码核销，未核销七天自动退原现金与积分，物业授予不升级，成交升级及返佣保留完整金额口径。

- 新增核销后商家全额应收、对账组批、线下全额付款登记及不可变冲正历史。Admin 商家/物业/财务页与小程序商家详情、分类四列商家筛选、核销记录、发分及应收页面已接入。迁移为 `20261121_01`，核销密钥、六项权限、Worker 与渠道启用步骤见[到店手册](docs/operations/local-commerce.md)；本地轻量验证、开发库迁移和真实交易验收分别记录，真实微信及资金验收未执行。

- 本机开发库 `guizhouzhongying_dev` 已经追加授权升级至 `20261121_01`，六项到店权限目录同步后无差异，Alembic 结构检查及原字段数据摘要核验通过。迁移前仓库外 DPAPI 加密备份保留；测试库、生产库、恢复演练和真实交易验收未执行。

- 新增 1Panel 单机源码部署入口，使用一个 Python 运行环境加载宿主机只读源码与锁定依赖，Admin 由 OpenResty 托管静态产物。持久数据、代理、迁移和回滚步骤已登记，生产环境待验收。

- 全模块公共字段顺序统一：已有 UUID `id` 固定首列，业务字段居中，软删除字段在业务字段之后，`created_at`、`updated_at` 居末；7 张无 `id` 关联表保留原主键。新增迁移 `20261120_01`，本机开发库已完成 48 张表重排及 69 张业务表核验，513 行数据摘要一致，1105 项约束与 238 个索引保留，重复升级及 Alembic 漂移检查通过。加密备份保留在仓库外；pytest、空库升级、downgrade、隔离恢复演练和生产迁移未执行。

- 首页人工推荐商品已有本地实现：商品管理支持推荐筛选、逐行推荐开关、排序及原子批量推荐/取消，沿用权限、CSRF、审计和商品版本。公开 `GET /api/v1/products/recommended` 返回全部有效推荐商品，首页双列一次展示，无分页或触底追加；下架及分类停用隐藏但保留配置。新增迁移 `20261119_01`、生成契约和回归源码；2026-11-20 已核实用户升级开发库成功并在列序专项中继续升级至 `20261120_01`，pytest/Vitest、构建及微信动态验收未执行。

- 小程序分类页新增固定名称搜索、左侧一级分类、右侧二三级筛选与单列商品行，按当前分类及启用后代搜索，无结果可主动切全部商品；商品卡与红色加号统一进入详情。商品每页 20 件触底加载，最多常驻 5 页并支持向上重取，失败保留已有商品，详情返回保留浏览状态，首页分类入口清除旧搜索。公开商品接口增加最长 200 字符的名称关键词，后台 SKU 搜索保持原语义；OpenAPI、客户端及需求/UI/工程文档同步，适用轻量门禁通过。pytest、Vitest、微信编译、真机视觉与动态交互验收未执行。

- 小程序微信支付普通商户公钥模式已有本地实现：服务端下单与调起签名、持久通知验签解密、查关单、退款恢复、账单核对及精确任务恢复审计；订单页接入收银台、原请求找回和有限查询，实物/虚拟履约接入微信上报任务及平台收货核对。新增迁移 `20261118_01`、公开配置模板、生成契约、测试源码及运维手册，默认关闭渠道。实际迁移、pytest/Vitest、真实资金、平台验收、Worker 部署和生产启用未执行。

- 新增小程序首页八个一级分类（生鲜粮油、餐饮烘焙、家居日化、母婴亲子、宠物生活、名烟名酒、车主服务、生活服务）的专属彩色 SVG 矢量设计与同源 `160×160` 透明 PNG 生成器，并新增幂等后端分类初始化脚本 `apps/backend/scripts/seed_home_categories.py`；已在本机开发库 `pinjie_mall_dev` 写入 8 张本地受控图片资产并创建绑定对应的 8 个一级分类（排序权重 1 至 8），保留既有分类与商品数据。小程序首页顶部改造为 4 列 × 2 行八宫格卡片入口，点击通过 `switchTab` 跳转到“分类”Tab 页并自动定位选中对应类目；适用轻量门禁通过，微信编译、Vitest、pytest 与真机视觉交互验收未执行。

- 小程序功能图标统一至现有 NutUI 图标包与公共 Icon 入口，覆盖我的 17 个入口、默认头像、资料/认证操作、导航箭头及数量加减，保留原业务、权限、文案和服务配色。原生 TabBar 由同源 Home/Category/Cart/User 导出八张透明 PNG，新增清单和可核验生成器；品牌插画、背景、分享与业务图片保留，无新增应用依赖。唯一图标库约束已写入小程序规则和 UI 规范，旧 SVG 已取消引用并复核清理；微信编译、Vitest 与真机验收未执行。

- 修复购物车空态图标缺失及微信 `tmpl_0_i` 警告：应用渲染前将 NutUI 图标默认容器配置为原生 `view`，配置函数采用具名子路径导入并复用官方类型声明，保留图标按需加载与两种空态布局。微信端动态复验未执行。

- 小程序购物车新增两种简洁空态：未登录或未绑定手机号时只显示 NutUI 购物车图标与“登录”，已绑定且查询确认为空时只显示同一图标与“再逛逛”；保留原生导航，隐藏额外说明、汇总及结算模块。按钮分别进入统一认证并返回购物车、返回首页，加载与查询失败独立展示；未新增依赖或图片文件，微信编译、Vitest 与真机视觉交互验收未执行。

- 商城用户首次微信建号及后台创建时，同事务自动建立会员基础档案、佣金钱包、消费钱包和积分账户，初始余额均为零，无需绑定手机号。历史用户微信登录时补齐合法缺失记录，保留已有资产、等级和推荐关系；不一致的钱包状态明确拒绝。小程序会员中心取消手动开通，资产缺失显示异常及恢复提示，不伪造零余额。补充并发、幂等及回滚回归源码；pytest、构建与真实微信验收未执行。

- 我的与个人资料统一使用 AccountFrame，复用同一 SVG、透明自定义导航和正文滚动区；公共样式改为仅由应用 Sass 入口加载，修复与 NutUI 按钮的公共 CSS 顺序冲突，保留默认告警和业务返回逻辑。小程序开发首次及增量编译均成功且无该警告；其他页面尚未迁移，生产构建、Vitest 与微信真机验收未执行。

- 小程序“我的”按参考图更新为账户资产卡、五项订单入口和十二宫格服务，背景与个人资料共用固定全屏 SVG 及缩放规则。未绑定手机号显示未登录，头像、未登录文字与去登录统一进入手机号认证；已绑定读取本人头像、昵称、双钱包可用余额与积分，保留加载、未开通、失败重试、原权限边界及退出。微信编译、Vitest 与真实微信视觉和交互验收未执行。

- 协议弹窗增加独立节点容器，隔离关闭后遮罩重建与正文更新，处理用户截图中第二次打开时协议内容出现在遮罩顶部的问题；保留现有关闭动画、协议切换和滚动重置。微信端重复开关动态复验未执行。

- 统一登录页改为透明自定义导航，自绘返回和登录标题，暖白图案固定贴齐视口顶部，正文独立滚动；协议勾选与文案独立固定在底部，保留 36 rpx 留白和系统安全区，滚动内容自动避让。个人资料 SVG 背景同步固定到视口顶部。两页共用实际状态栏与胶囊尺寸测量，保留微信系统胶囊及安全返回流程；微信编译与真机视觉验收未执行。

- 个人资料背景由 1440 × 3200 延长到 1440 × 4480，增加 40% 高度，保留顶部图案，底部三角形及细线渐隐至纯白。移除接口窗口高度对页面壳的内联限制，使用实际 CSS 视口等比覆盖并统一白色底色，修正用户截图中的背景提前截断风险；加长视口静态预览已核对，开发者工具和真机动态复验未执行。

- 个人资料背景替换为固定种子生成的 1440 × 3200 SVG：64 个不规则三角形、红色至浅米色连续渐变及少量细线。按窗口等比覆盖、顶部对齐并裁切溢出，避免不同屏幕比例拉伸图案；保留可复现的 Python 生成器，Pillow 仅用于设计预览，小程序运行时不生成背景。八种竖屏比例静态裁切已核对，微信真机验收未执行。

- 个人资料页改为透明自定义导航，同一几何背景延伸到顶部，移除原生导航条的独立纯色底；自绘返回与标题，保留微信系统状态栏和右侧胶囊。按实际窗口与胶囊尺寸避让，正文及权限/加载/错误状态独立滚动，顶部返回保持引导原目标或普通页面栈。保存按钮继续区分“保存更新”与“保存并继续”；微信工具和真机视觉验收未执行。

- 个人资料头像改为原生选择完成后立即上传并更新，覆盖微信头像、相册和拍照，成功刷新本人头像并保留昵称输入；移除头像确认后立即生效。首次绑定主按钮显示“保存并继续”、次要按钮“暂时跳过”，均恢复全局原目标；普通编辑显示“保存更新”，仅保存昵称后留页。保留未知写结果查询和重复操作保护，微信工具与真机验收未执行。

- 个人资料页按参考图更新为红色几何背景、白色卡片、圆形头像与相机、原生昵称输入和“保存头像及昵称”统一操作。首次绑定引导仅显示“暂时跳过”，保存成功或跳过返回原目标；普通进入保留首页与我的按钮。全局安全返回路径贯穿登录、绑定与资料填写，中途重新认证保留最初目标，商品规格意图单独限时；部分成功及未知保存结果留页查询。SVG/CSS 实现无新增依赖；回归源码已补充，动态与真机验收未执行。

- 登录页移除手机号用途常驻提示和“先勾选，再登录”文字及箭头；仅本次首次手机号绑定确认成功后进入个人资料页引导填写头像昵称，未知绑定查询确认成功采用相同去向，完成或跳过后恢复原目标。已有手机号的日常登录不重复引导，必要错误提示保留；微信跳转与真机验收未执行。

- 小程序启动改为直接静默识别微信账户，首次可信身份在注册开放时自动建号，不再依赖本地隐私同意记录；主动退出仍阻止自动重登。统一“微信登录”按钮使用平台隐私与手机号组合授权，后台身份失败时在同一回调内恢复并绑定，无额外手机号按钮步骤；保留拒绝后浏览、已绑定恢复、未知绑定按原账户查询。身份请求按代次合并并发、失败向调用者传播，退出和页面离开保护旧结果；补充回归源码，Vitest 与真实微信验收未执行。

- 统一登录页按参考图替换为暖白插画风格：CSS 背景、本地 SVG 店铺与箭头、同意勾选、微信登录和暂不登录，用户协议及完整隐私说明在底部滚动弹层阅读。移除重复浏览入口和登录后自动资料引导；保留微信原生手机号授权、未知结果查询及安全原目标恢复。未新增依赖、契约或迁移，微信编译、真机和动态验收未执行。

- 根据线上安全告警更新 Python Pillow/certifi 与 Node 工具链的可用修复版本，同步 query-string 复制解码适配及依赖守卫；保留供应链冷却、信任策略和 Web 冻结。移除已过冷却期的缓存库精确例外，以及已合入比较基线的 117 条过期 OpenAPI 迁移例外，保留迁移历史与门禁。git-clone 和 html-minifier 尚无兼容修复版，旧风险接受已到期，安全结果以本轮 CI 复验为准。

- 小程序公开项目配置登记实际微信 AppID并保留用户的工具选项，校正当前环境说明；本地云托管调试状态按准确文件路径忽略，继续保留在本机。AppID 登记不代表平台权限、真机或发布验收完成。

- 小程序开发构建新增全局路由轨迹：启动入口和后续路由事件在 Console 按序号、时间、跳转方式与前后页面输出，便于排查登录后的页面流转；不记录路由参数或凭据、不保存历史数组，重复初始化与卸载清理监听。生产构建按编译模式关闭记录，同步本地查看与上传前构建说明；微信工具动态验收及生产构建未执行。

- 修复分类图标索引的 ORM 漂移：模型显式声明与 20260929_01 和开发库一致的 ix_product_categories_icon 非空部分索引，保留原有查询及资产引用保护。开发库 alembic check 复验、索引条件核对和后端轻量门禁通过，OpenAPI 无变化；数据库保持 20261013_01，无新迁移或数据写入。

- 2026-10-13 经追加授权，本机开发库由 20260929_01 经 20261009_01 升至 20261013_01；迁移前保存 Windows DPAPI 加密备份并校验解密摘要和归档目录，迁移后 69 张表行数及用户/外部身份/会话/商品原字段摘要一致，新增字段、约束和索引已核实。全库 alembic check 因既有分类图标索引名称与条件差异未通过；测试库、恢复演练及微信业务动态验证未执行。

- 微信账户保留静默识别与自动建号，新增当前账户独立手机号绑定、服务端手机号权限分层、游客个人中心、统一认证及原目标/商品规格数量恢复；资料填写接入官方 chooseAvatar 与 nickname，可跳过引导。官方手机号换码包含可信 OpenID、水印、限流、单次 code 和事务冲突保护，不切换或合并账户。扩展 users 与既有外部身份表并新增 20261013_01 迁移文件，同步契约、客户端、回归源码、ADR 和手册；适用轻量门禁通过，真实迁移、pytest/Vitest、微信编译和平台验收未执行，默认登录关闭。

- 冻结 Web 的 CI 改为冻结隔离检查：拒绝业务源码及禁用入口变化、非法 Git 基线和运行命令重新启用，仅允许规则同步；增加 11 项治理拒绝回归。永久停用的 Web 不再跟随当前契约运行 lint/typecheck，Admin、Miniapp 和契约门禁保留。

- 小程序新增账户设置、本人登录会话和注销前置三个页面：会话分页与脱敏投影、单个及已确认的其他有效会话集合撤销、未知结果原集合查询与主动恢复，服务端事务内复核当前凭据并保留安全审计。注销仅公开说明、本人八类交易权益只读核对与联系运营，实际注销关闭。同步根契约、生成客户端、隐私说明、操作手册与回归源码，无新依赖或迁移；AppID 预留、微信登录默认关闭，pytest/Vitest、微信编译、平台及数据库动态验收未执行。

- 小程序新增推荐分享和本人积分两个页面及个人中心入口：本人邀请码、原生微信分享与固定 5:4 封面、登录后主动首次绑定、按账户保存原码和未知结果匹配查询/主动同码恢复；服务端复用推荐领域图锁、自邀与循环保护。新增 MiniappBearer 本人积分账户和分页流水安全投影，积分采用精确十进制字符串，契约与客户端同步。AppID 继续预留、微信登录默认关闭；有效邀请奖励、积分兑换/到期/抵扣保持未启用，微信编译、平台、数据库动态与重型验证未执行。

- 小程序接入个人昵称编辑、主动选图上传及本人头像绑定/移除、会员档案幂等开通与等级有效状态、双轨钱包及本人分页流水、佣金和历史提现查询，共六个页面及个人中心入口。新增独立 Bearer 接口与敏感字段白名单投影，复用资料、资产和分销用例；上传纳入会话取消与旧响应隔离，未知写结果先查询。同步 OpenAPI、API Client、回归测试源码与操作手册，无新依赖或迁移；默认登录关闭，新提现申请关闭，微信编译、平台、数据库、资金渠道和重型验证未执行。

- 小程序接入本人订单与履约组合状态分页、实物运单/版本确认收货、虚拟交付、整单退款申请与按用户隔离的原请求恢复、本人售后分页/详情、审核/执行/资金安全投影、明细评价及公开帮助。新增五个 service 分包页面，沿用既有视觉与事务政策；Backend 支持公开电话/邮箱配置和未配置状态，OpenAPI 与 API Client 同步。未新增数据库迁移或依赖，默认微信登录关闭；微信编译、平台、数据库、资金渠道与重型验证未执行。

- 接入小程序独立微信身份与内存 Bearer 会话，补齐个人中心基础信息、收货地址、购物车展示和数量选择、服务端报价、幂等下单、本人订单分页筛选/详情/取消及未知结果查询恢复；Admin 新增首次建号设置与准确权限。新增会话/说明格式迁移和严格受限 HTML 校验、显式历史内容迁移工具及 mp-html 原生渲染，根契约与生成类型同步。默认微信登录关闭；实际数据库升级、历史迁移、微信平台、资金渠道、pytest/Vitest 和新锁编译/生产构建未执行。

- 小程序工程交付时收敛 NutUI 无运行引用的 CodeSandbox 工具依赖，升级已发布的兼容安全版本，并通过 download 精确补丁接入已修复的维护版解压库；供应链策略和线上扫描保持，未修复告警按活动依赖计划继续跟踪。新锁文件的生产构建、应用测试、开发服务与平台验收未执行。

- 初始化 Taro React 微信小程序工程，新增真实公开首页、分类与下级商品分页、商品详情、参数、独立图片预览、公开评价和 SKU 组合/数量预览；四项原生 TabBar 与详情分包已配置。后端公开商品列表新增可选 category_id，根 OpenAPI 与 API Client 同步。接入 Miniapp workspace、跨应用/Feature/domain 依赖边界与 CI 轻量检查，本地开发手册更新 watch 和微信工具导入步骤。微信身份、私有交易、资金渠道及服务端富文本内容边界尚未开放；未执行应用测试、生产构建、微信工具、真机和发布。

- 沿用用户已确认的小程序 V1 风格，新增 V2 全页面设计：188 张页面、弹层与状态图，36 张分组总览、离线图片图集、完整目录和当前后端能力映射；覆盖浏览购买、订单履约、整单售后、个人地址、会员推荐、双钱包/佣金/提现与通用异常。消费端接口与领域状态按根契约和源码核对，未接通的微信会话、真实渠道、本人列表与查询投影明确标记；所有数据为设计示例，业务原型与微信实现未交付。

- 新增 `docs/design/miniapp/` 页面设计入口、流程与状态说明，以及首页、商品详情首屏、SKU 弹层 V1 静态视觉提案和并排总览；视觉待用户确认，商品与金额均为设计示例。可编辑离线 HTML/CSS 原型、应用工程、完整状态与微信真机验收尚未完成。

- 定版小程序 Taro React、NutUI、Query 与 weapp 单目标技术路线，补齐精确初始化基线、工程标准、UI tokens/交互规范及应用规则，并接入规则白名单与 Antigravity 桥接；校正 PRD 旧接入快照、会员价格与整单售后说明，保留现有 Admin 富文本并统一为受限 HTML 与独立图集。本地开发手册补齐 Codex/VS Code、Taro watch 与微信开发者工具的目标流程，明确脚本当前不可执行。小程序工程尚未初始化，小程序依赖安装、内容净化与契约注释校正、微信构建、应用测试、真机和发布未执行。

- 新增上游无可用兼容修复版本的依赖漏洞限时合并例外：核实官方证据、登记准确漏洞及负责人和复核期限、确认其他检查通过后先合并；保留扫描、失败记录及发布部署授权边界，不修改 Ruleset 或扫描阈值。

- 更新本次线上安全检查涉及的兼容依赖：PyJWT 2.14.0、Axios 1.20.0、Next.js 16.3.8、sharp 0.35.5 及 Umi 传递依赖，保留七天冷却、信任策略、Umi 补丁与 Web 冻结。locked/frozen 安装、Backend 轻量检查、Admin/Web 静态检查及契约无漂移核验通过；braces 尚无官方修复发行版，按用户授权登记限时合并风险，安全检查继续保留失败，漏洞尚未修复。等义压缩 Admin 规则并修正活动计划登记格式，保持既有门禁阈值。

- Admin 商品规格面板接入独立 SKU 批量派生弹窗，支持候选值组合、已有组合去重、草稿微调、统一填充价格与库存及保存进度反馈；描述属性编辑保留草稿元数据，并随值类型和单位切换输入控件。复用现有商品与库存 API，未修改公开契约；动态业务验证未执行。

- 修复 Admin 批量派生 SKU 弹窗触发的 Umi Babel `UnionTypeAnnotation / TSArrayType` 编译错误：组合计算改用逐维归并，保留组合顺序、已有 SKU 去重和草稿复用逻辑，不调整依赖与构建配置。Admin typecheck、lint 和当前 Umi Babel 单文件内存转译核验通过；production build、Vitest 与浏览器验证未执行。

- 完成公共通用规格属性精简与候选值管理体验重构：公共通用属性收敛为覆盖 4 种类型的 5 项典型属性（颜色黑白灰 3 项、尺寸 7 码、适用场景 2 项、执行标准与净重，共 12 个候选值），完成溯源校验与本机开发库清空重建。Admin 候选值管理全面由内联窄表单重构为独立垂直弹窗；抽屉顶部补齐状态下拉筛选（全部/启用/停用），操作列支持行内单击快捷启停；Backend 新增候选值安全删除端点与商品引用硬防线（零引用物理删除，有引用阻断并建议停用），同步更新 OpenAPI 机器契约与生成 API Client。轻量门禁全部通过，重型验证未执行。

- 商品详情采用纯文本说明与独立有序切片图集，复用统一资产；Admin 支持多选上传、保序重试、排序、批量移除和手机宽度预览，沿用 React 19、Ant Design 6 与 ProComponents，不新增依赖。后端补齐可信宽高与帧数、详情预算、引用删除保护及公开详情投影，OpenAPI 与 API Client 同步；本机开发库 `pinjie_mall_dev` 已在验证可读的迁移前备份后升级至 `20260926_01`，2 条历史商品图片元数据已回填，复核无待处理项。pytest、浏览器和小程序动态验证未执行。

- 增加零售电商公共规格属性库：清洗 `电商通用规格属性值库.xlsx` 的 1,036 条来源记录，排除 73 条本地生活资料，交付 104 个公共属性、801 个标准候选值及完整来源映射；开发库通过受控备份、清空重建和独立提交后核验完成导入。
- 补齐商品运营的公共属性筛选与批量启停、分类属性模板、描述属性集合维护、销售候选追加、SKU 组合维护和规格转换入口；OpenAPI 与生成 API Client 同步更新。

- 补齐 Admin 推荐 API 接入：24 个业务文件的消息调用改用 Ant Design App 上下文，增加静态消息导入限制并同步相关组件测试装配。通过精确 pnpm 补丁修复 Umi 布局使用旧版图标、ProComponents 移动菜单使用弃用遮罩属性的问题；组件版本保持不变，补丁随根锁文件安装，开发进程需重启载入。

- 完成 Admin 源码中的 Ant Design 弃用用法迁移：统一 Space 方向与尺寸、Alert 标题、弹窗和抽屉遮罩关闭配置、Drawer 尺寸、Statistic 内容样式、Tag 样式及 Descriptions 数据项；商品图片列表采用当前依赖已提供的 Listy，保留选择、上传、分页和状态反馈。同步 Admin 推荐 API 对照表与排障说明，未升级依赖；浏览器、Vitest 和 production build 未执行。

- 将 Admin `/welcome` 调整为顶级“工作台”，移除 `/workbench` 菜单层级与二级“工作首页”；根路径和无指定回跳地址的登录成功默认进入 `/welcome`。

- 修复 Admin 本地启动白屏：将不共享 URL 前缀的五个菜单组改为无路径分组，消除十三处绝对子路由与父路径不匹配，保留页面地址、菜单和 Access。缺少 CSRF Cookie 时不再发起 Refresh，直接按原始未登录结果返回登录页；新增 Cookie 缺失与空值回归用例。Admin typecheck、lint 及桌面和移动登录入口浏览器冒烟通过；Vitest、production build 和完整跨栈 E2E 未执行。

- 新增根目录 `pnpm dev:backend` 本地启动入口：自动等待 Docker Desktop、启动并检查 Redis、执行 Backend 数据库迁移与权限目录检查，再以前台 Uvicorn 运行服务；权限写入需显式追加 `-ApplyPermissions`。

- 修复 Backend 登录安全事件写入失败被吞掉的问题：安全事件存储不可用时认证按失败关闭并返回 `503 / SERVICE_UNAVAILABLE`，新增回归测试；统一身份、资产和财务报告分页按 UUID v7 `id` 倒序，移除冗余 `created_at` 排序。Backend Ruff、格式、Mypy 和编译检查通过；pytest 未执行。

- 完成 Admin 管理端 OCR 全量静态审查修复：覆盖 93 个选中文件，修复商品字段保留、图片上传竞态、库存分页、目录版本、积分幂等、对账类型、推荐网络缓存、会员与分佣条件数据、查询错误展示及登录跳转边界；Admin typecheck、lint 和文档治理轻量检查通过。Vitest、pytest、production build、Playwright、浏览器自动化和数据库迁移未执行。

- 完成 2026-09-23 后端最新修复迁移与动态验收：本机开发库和隔离 PostgreSQL 测试库均升级至 `20260923_02`，通过空库、重复升级、备份恢复和 Alembic 模型漂移检查。修正财务审计迁移在新增 `target_revision` 前错误查询该列的问题，补齐 ORM 注释与外键排序元数据。完整 Backend pytest 441 项通过，行与分支综合覆盖率为 90.06%；新增真实 PostgreSQL 回归覆盖退款资金确认后的补偿回滚与重试幂等、重复或迟到收款异常退款、未决支付阻断资源释放。测试完成后测试库已恢复至测试前基线；真实渠道、常驻 Worker 部署、小程序和前端重型验收仍未执行。

- 完成阶段 F 会员资格贡献本地实现：订单首次成交在同一事务内按订单商品金额写入可冲销的消费资格事实，整单退款完成时按原贡献等额冲销并关联原事件，缺少历史原事实时不补造。资格写入复用已有会员重算和等级历史；有效邀请触发条件没有权威定义，未将首次绑定或任意成交擅自作为邀请贡献。后端与治理轻量门禁通过，pytest 和 PostgreSQL 动态验证未执行。

- 完成阶段 E 财务完整性与对账处置本地实现：新增订单支付、订单 SKU、提现钱包归属及渠道流水范围约束的前向迁移源码；审计事件增加主体类型、目标版本、提现状态目标约束和成功版本唯一性。用户提现创建、管理员审核、驳回、线下完成均同事务审计，重放事件不占用状态版本。新增 `reconciliation:resolve` 权限、版本化人工处置接口与 Admin 操作，处置保留差异状态和资金事实。根 OpenAPI、API Client 与 Admin 已同步，后端、Admin 与治理轻量门禁通过；pytest、实际迁移和 PostgreSQL 动态验证未执行。

- 完成阶段 D 资金恢复本地实现：可信支付和退款通知先保存资金成功事实、状态事件及耐久补偿任务，订单成交、库存限购流转、履约、佣金追回等后续动作改由独立短事务幂等完成。正常订单只接受一笔成交，重复支付、取消后迟到和到期临界收款保留原支付事实并创建异常退款；取消与到期扫描会保留成功或未决支付的预占并安排恢复或查询。后端轻量门禁通过；pytest、实际迁移和 PostgreSQL 动态验证未执行。

- 完成阶段 C 佣金与报价冻结本地实现：统一报价和订单保存命中批发阶梯、会员价格规则、买家等级及原运费规则，报价指纹覆盖完整规则决策；下单冻结佣金政策、来源预算和分配矩阵，支付只读取全局开关与受益资格。一级有效受益人缺矩阵时可使用来源预算兜底，显式零和停用、软删除资格均不发佣且不补位；交付后按冻结政策等待期排程，结算时复核订单、履约和未结束退款。根 OpenAPI、API Client 已同步，后端轻量门禁和 Admin typecheck/lint 通过；pytest、实际迁移和 PostgreSQL 动态验证未执行。

- 阶段 B 完成接单与履约售后互斥的本地实现：新增管理员接单契约、`orders:accept` 权限、审计命令与订单事件，发货、虚拟交付、用户确认收货和自动确认按订单、履约、退款固定顺序加锁，未结束退款阻断履约；新增 `20260923_01` 前向迁移允许管理员订单事件。后端轻量门禁、根 OpenAPI 导出、API Client 生成和 Admin 静态检查通过；pytest、实际迁移和 PostgreSQL 动态验证未执行。

- 完成后端目标模型开发库迁移与动态验证：本机开发库和隔离 PostgreSQL 测试库均已升级至 `20260922_07`，完成空库、重复升级、恢复演练、`alembic check`、67 张业务表及 23 张目标新增运行表核对。旧交易测试已适配当前模型，完整 Backend pytest 通过 398 项并达到 90.00% 行与分支覆盖率门禁；真实外部渠道、小程序会话、常驻 Worker 与积分消费政策仍未实施。

- 完成会员资格与积分后端专项：新增 `member_level_conditions`、`membership_qualification_events`、`member_level_events`、`points_accounts` 和 `points_ledgers`，并以 `20260922_06` 前向迁移接入。资格事件按来源幂等、可冲销且受原贡献上限保护，自动评估最高达标活跃等级并与会员档案版本和历史快照同事务保存。积分账户和不可变账本支持经权限、CSRF、审计与幂等键保护的人工授予和冲销，积分变动同步资格贡献。根 OpenAPI 与 API Client 已生成；实际数据库升级、pytest、测试迁移和 PostgreSQL 并发验证未执行，积分兑换、到期和抵扣政策未启用。

- 完成阶段 6 后端目标模型总核对与任务恢复：新增 `scripts.verify_target_model` 静态核对当前 62 张 ORM 表及 18 张目标新增运行表，确认 Alembic 唯一 head 为 `20260922_05`。新增显式单轮 `scripts.run_durable_tasks` Worker，使用短事务租约与数据库时钟完成或重试任务；内部执行订单到期、发货后自动确认和佣金结算，未接入的支付、退款和提现渠道任务保留重试或 attention，不伪造资金成功。实际数据库升级、pytest、测试迁移、PostgreSQL 并发和幂等验证、Worker 实际执行、真实渠道、常驻调度及告警未执行。

- 完成阶段 5 售后退款与资金结算后端：新增 `refund_attempts`，将退款申请改为未发货或未交付订单的整单申请，完整覆盖原订单明细与原运费。未接单订单自动审核，正额退款保存独立执行意图和任务，可信确认后同一事务回补原 SKU、标记限购 refunded、撤销或追回佣金并取消履约；归档 SKU 的回补立即清退可用库存。佣金交付满七日结算写入钱包版本账链，退款追回可扣减钱包或建立欠款；对账记录支持收款、退款和提现三类匹配。真实支付和提现渠道、任务 Worker、实际数据库升级、权限同步、pytest、测试迁移和 PostgreSQL 并发验证未执行。

- 完成阶段 4 交易订单与支付履约后端：新增用户商品累计限购账户和订单限购事实表，并以前向 Alembic revision 扩展订单、支付、履约和库存模型。购物车、结算预览、原子下单、订单读取和取消已恢复；下单重算统一报价并同事务写入订单快照、库存和限购预占以及到期任务。零元内部确认和可信支付确认会确认预占、创建履约并冻结三级预算佣金；未接入的支付渠道明确保存 unavailable。根 OpenAPI 与 API Client 已生成；实际数据库升级、权限同步、pytest、测试迁移、PostgreSQL 并发验证、真实渠道和 Worker 联调未执行。

- 完成阶段 3 分佣政策与持久任务后端基础：新增可发布的佣金政策、商品/SKU 来源规则、三级分配矩阵和 `commission_control` 总开关，政策草稿使用精确权限、CSRF、revision 和审计管理，发布后冻结并归档此前生效政策。新增 `durable_tasks` 的事务内入队、租约领取、失败关注和恢复基础；佣金、钱包和提现模型升级为行级三级权益、版本账链、余额快照与渠道事实字段。旧固定两级发佣统一返回 `503 / COMMERCE_UPGRADE_REQUIRED`，未接入提现渠道返回 `503 / WITHDRAWAL_CHANNEL_UNAVAILABLE`。根 OpenAPI 与 API Client 已生成，Admin 会员列表已改用 `level_id` 契约；实际数据库升级、权限同步、pytest、测试迁移和并发动态验证未执行。

- 完成阶段 2 会员价格与平台运费后端基础：新增会员等级、统一会员价格规则和可信外部身份映射表，并将会员档案改为可空等级外键、等级变更时间和版本；新增平台 `order_shipping` 配置、管理端权限与审计接口，以及按会员一口价、批发阶梯、最近分类规则、默认折扣和省级运费生成指纹的只读报价接口。外部身份 Provider 在渠道未接入时返回 `503 / EXTERNAL_IDENTITY_UNAVAILABLE`，购物车、结算和订单继续返回 `503 / COMMERCE_UPGRADE_REQUIRED`。根 OpenAPI 与 API Client 已生成；实际数据库升级、权限同步、pytest、测试迁移和并发动态验证未执行。

- 完成后端目标模型商品首期：新增品牌、公共属性、标准值、分类直接模板、商品属性采用、商品候选值、SKU 规格组合和描述值共 8 张表，并以前向 Alembic revision 改造商品、SKU 与库存流水。商品支持公共与自建属性、版本冻结、服务端组合键、批发阶梯、可选重量、品牌、限购配置、规格归档及库存清退；管理与公开 SKU 契约隔离成本价。旧运费模板报价、购物车与订单入口返回 `503 / COMMERCE_UPGRADE_REQUIRED`，等待统一价格、运费和订单快照阶段恢复。根 OpenAPI 与 API Client 已生成，Admin 旧商品页已切换为迁移中状态；pytest、测试数据库迁移和并发动态验证未执行。

- 整合全域目标数据库字典与 v3.0 参考稿，纠正原“50 表”统计为原稿 66 表；补齐小程序身份后登记 67 表、全局配置、字段约束、状态机、事务恢复、验收及现行 44 表迁移差异。同步 PRD 与小程序需求为统一运费、零元成交、未发货/未交付整单含原运费退款及三级预算分佣，按一级到三级截断且来源禁用全停发；仅交付设计文档，源码、迁移和真实业务验收尚未执行。

- 将 Backend 固定运行端口从 `8000` 迁移到 `18168`：同步 Backend 启动与健康检查、Admin 开发代理和 Nginx、生产 Compose、候选镜像、E2E 默认地址及运维文档；未修改 API 契约、数据库和权限数据。

- 交付 Admin 电商 A0 至 A4 本地实现：商品分类、运费、商品/SKU、图片与库存，订单履约、退款审核、支付与对账，会员推荐、佣金、双轨钱包流水及提现审核。补齐服务端筛选、原子批量状态操作和精确权限保护的选中导出，同步 OpenAPI 与生成客户端。隔离测试库及本地运行库完成字段注释迁移，本地权限目录已同步；Backend 全量 pytest 353 项通过，综合覆盖率 90.60%。Admin typecheck、lint 通过，production build、Vitest 和浏览器自动化未执行；真实资金渠道未接入。

- 完成全仓文档事实一致性审计：同步根 README 与 Backend README 的 M1 至 M4 本地实现状态、Admin 运营页面缺口、`apps/miniapp` 目标目录及小程序 PRD/架构入口；保留历史计划和当前未实现渠道、迁移与小程序工程的准确边界。

- 补充小程序目录与应用架构文档，明确 Feature 公开入口、商品详情到加购链路、Query 角标派生、认证与请求恢复边界，并由 PRD 和架构索引统一引用；目录与依赖保持待实施状态，未创建应用工程。

- 新增微信小程序 PRD 初版，细化首个可交易版本、会员分销体验、账户与交易异常、消费者接口缺口、Admin 运营依赖及验收矩阵，并关联产品基线和文档索引；仅交付需求文档，未初始化小程序、执行迁移、联调渠道或发布。

- 落地商城后端 M4：会员档案与首次两级推荐、可信付款冻结的佣金规则快照、交付满七日结算、按可信退款比例撤销或追回佣金、佣金与消费双轨钱包、幂等提现申请及审核解冻；同步六张表的迁移、权限、OpenAPI 和生成客户端。真实支付/退款/提现渠道、实际迁移、权限同步和 pytest 未执行。

- 落地商城后端 M3：支付意图与不可变状态事件、实物和虚拟履约状态机、按已交付订单明细申请的退款与审核事件、公开评价和渠道账单对账差异记录；实物发货满七日通过受精确数据库确认保护、默认 dry-run 的命令自动确认。微信和支付宝未配置时明确记录支付不可用，真实渠道支付、退款、验签和回调未实现。

- 落地商城后端 M2：用户购物车、服务端结算预览、报价指纹、幂等待付款订单、订单与运费快照、库存占用、取消及 30 分钟超时释放；订单创建锁定运费模板和库存，达到订单到期点的内部支付确认明确拒绝。新增受精确数据库确认保护、默认 dry-run 的订单超时处理命令。支付确认仅为后续支付领域的内部入口，真实迁移、动态交易测试和渠道支付未执行。

- 落地商城后端 M1：三级分类、商品与稳定 SKU、图片引用保护、独立库存与幂等调整流水、本人收货地址、运费模板与 Decimal 试算；同步八张表的迁移文件、精确管理权限、审计、OpenAPI 和生成客户端，建立统一需求与四阶段计划。数据库迁移、权限同步、pytest 和真实并发验证未执行，交易、支付及分销仍为后续阶段。

- 完成独立商城基线校正：项目身份、PRD、Backend 默认名称与 OpenAPI 契约统一为 `pinjie-mall`；CNB、TCR、GitHub Actions、Compose、发布与运维文档收敛为 Backend 和 Admin 两端。微信小程序确立为唯一 C 端的后续实现方向，`apps/web` 历史源码冻结保留，启动、构建、测试、镜像、发布、部署和 E2E 入口均已阻断或移除。远端商城资源、重型测试与生产部署未执行。

- 手动 `CI - Full Validation` 增加默认 full、可选 smoke：smoke 跳过 Admin/Web Vitest 和 coverage，保留 Backend pytest、生产构建、四项目入口页面基线和桌面 Stage C；full v2 与 smoke v1 证据隔离，模式及 strict 拒绝 smoke 的 Guard 接入本地与 CI。Handoff 保持 strict/fast，fast 不主动核验 smoke；Admin 并发和候选镜像工作流保持原配置，真实 full/smoke 与发布部署未执行。
- 回馈派生项目的发布可靠性修复：停用当前 CNB/TCR 个人版远程构建缓存读写，补齐候选证据校验错误提示；新增固定母版仓库的手动只读 CNB 诊断及离线回归门禁。Backend runtime 增加系统包升级，保留固定基础镜像与正式发布扫描要求；真实母版镜像扫描与生产部署未执行。
- 统一 GitHub、CNB、TCR、1Panel 凭据归属、可选本机镜像核验、派生项目权限范围、独立发布与逐阶段排障规范，纠正仍要求写入远程缓存的旧说明。

- 补充 Admin 空表自适应规则：按实际行数据切换横向宽度策略，空表解除多余固定宽度，有数据时保留宽表滚动，覆盖筛选无结果、回收站和空与非空切换；本次仅更新规范，未批量修改页面或执行视觉验收。
- 增加受控 OpenAPI 破坏性变更登记和 CI 门禁：按方法、完整路径与错误描述生成临时忽略清单，校验关联计划、批准日期、消费者迁移和回滚记录及最长 30 天期限；初始零例外，继续保留 `fail-on: ERR` 和契约生成漂移检查，未登记的破坏性变化保持阻断。
- 完善 Admin 五类通用工程规则：统一容器与间距、列宽分配、紧凑筛选及移动端布局、查询一致性和受控状态开关。同步规则入口与文档索引，保留母版既有工具栏、删除确认及状态 Tag 实现；本次为文档更新，不包含组件迁移。

- 增加 Admin `ProTable` 列表开发规则：工具栏左侧通过 `headerTitle` 显示“XX列表”，右侧统一提供刷新、密度、列设置和全屏；搜索、筛选与重置按需实现，预计数据较多且需求不明确时开发前向用户确认。本次仅更新规则与接入说明，未批量改造现有页面。
- 增加手动生产镜像组合验收、可信交接证据、固定 digest 部署清单、1Panel 变量预检与只读 TCR 保留计划；Full Validation 改为并行三端检查后验证 Admin Nginx dist 与 Web standalone，成功证据升级 v2，并保留脱敏诊断；CNB main 交接串行，Docker 依赖层缩小输入，Trivy 改为一次完整扫描后转换和结构化门禁。本次完成本地实现，真实云构建、镜像 E2E 与生产部署未执行。
- 增加面向人工操作人员的 GitHub Actions、CNB、TCR、1Panel 端到端发布手册，统一 `strict` 与 `fast` 选择、三端构建核对、单镜像证据、固定 digest 拉取、首次初始化、日常更新、健康检查、停止条件、发布记录和回滚步骤；现有专题文档收敛为工作流机制、账号权限、容器、生产基础设施和回滚决策入口。
- 为 GitHub `Handoff Source to CNB` 增加默认 `strict`、可显式选择 `fast` 的双验证模式：严格模式完整核对同 SHA Full Validation Artifact，快速模式要求单行原因并记录 Commit、操作者和未执行完整验证的事实；四个轻量 Push 工作流、默认分支、应用状态、模块边界以及 CNB/TCR 供应链门禁在两种模式下继续强制执行。
- 将 CNB 三镜像统一发布拆为 `backend-image`、`web-image` 和 `admin-image` 三条按真实 Docker 输入触发的独立 Pipeline：每端使用独立锁、Registry 缓存、扫描、SBOM、provenance、OCI 来源标签和 `pinjie-cnb-tcr-image-v1` 证据；`SOURCE_DATE_EPOCH` 使用 Git committer time，并增加仅在 `main` 可见的受控三端全量构建入口，生产继续通过 1Panel 按完整 digest 人工更新。
- 将生产 Compose 改为复用 1Panel 管理的共享 PostgreSQL 18.4 与 Redis 8.10.0：应用侧移除项目内数据库、缓存服务和数据卷，Backend 与可选日志消费者通过外部 `1panel-network` 访问共享实例，Web 与 Admin 保持网络隔离；生产 PostgreSQL 使用独立数据库与角色，当前 Redis 使用 `default` 用户和独立逻辑库 `/1`，并明确逻辑库不提供权限隔离；同步环境变量、配置门禁、备份恢复和迁移回滚边界。
- 增加腾讯云 TCR 个人版 CAM 最小权限操作手册：区分 CNB `tcr-publisher` 与生产服务器 `tcr-puller`，提供三个指定私有仓库的只读 JSON、个人版凭证初始化、服务器 Docker 登录、正反向权限验收、轮换、禁用、泄露响应和常见错误处理，并明确企业版服务级账号不适用于当前个人版链路。
- 增加 GitHub 到 CNB 的固定 SHA 源码交接和 CNB 到 TCR 的单仓发布链路：GitHub 继续核验四项 Push Run，默认严格模式同时核验同 SHA Full Validation Artifact，只以非强制快进方式更新 CNB `main`；CNB 使用固定 digest 工具镜像构建三端镜像、复用 TCR Registry 缓存、执行 Trivy、CycloneDX SBOM、BuildKit provenance、SHA 标签冲突保护、写后 digest 复核和结构化发布证据，不再由 GitHub Runner 上传生产镜像层。
- 完成连续不同 Commit 的 CNB 到 TCR 真实发布验证：三张 Run 唯一候选镜像及其 SBOM、provenance 和 TCR digest 复核通过，Trivy High/Critical 门禁通过，最终 SHA 标签、`pinjie-cnb-tcr-release-v1` 清单和十份附件均写后校验成功；固定 epoch 缓存复验将完整发布从 14 分 19 秒降至 1 分 29 秒，生产部署未触发。
- 为三端镜像发布增加 GHCR 与腾讯云 TCR 个人版双仓输出：同一次 BuildKit 构建按相同内容 digest 推送两个 Registry，发布矩阵在扫描前分别核验候选 digest，最终阶段同时执行 SHA 标签冲突检查、创建和写后复核；TCR 凭证仅来自受保护的 `image-publishing` Environment，现有生产部署继续使用 GHCR，待地域和独立只读身份确认后再切换运行镜像源。
- 建立同 Commit SHA 的完整验证与镜像发布证据门禁：人工 `CI - Full Validation` 在默认分支上校验目标 SHA，依次运行 Backend pytest、Admin/Web Vitest、两端 production build 和 Chromium Playwright，全部成功后上传 30 天保留的不可变 Artifact；`Publish Images` 通过 GitHub Actions API 核验成功 Run、Artifact 有效期、Commit SHA、Run ID 和完整验证集合，缺失或不一致时在镜像构建前失败关闭。
- 建立文档权威边界与索引一致性自动门禁：根项目索引只维护身份、阶段、活动计划和权威入口，详细实现状态回归实际源码、配置、迁移、生成契约和专题架构文档；`docs/` 明确为专题项目文档唯一发布来源；治理检查自动拒绝已废弃索引路径、规则正文或桥接漂移、指令容量不足、计划登记或活动状态不一致、非法计划枚举和专题文档漏登记，并通过 9 类负向夹具验证。
- 增加全局系统设置与站点配置媒体能力：Backend 使用单一 `system_settings` 表按 `site`、`registration` 固定分组保存强类型 JSONB，提供 revision 并发保护、配置级权限、审计和注册 Fail Closed；Admin 新增 `/settings` 的站点与注册两个固定 Tab，支持独立 LOGO 上传、只读权限和冲突草稿保留；Web 通过完整 SiteProfile 统一首页、登录、注册、用户中心品牌与 Metadata，并以带 revision 的同源代理缓存固定配置媒体。站点 LOGO 使用独立可补偿目录，不进入文件资产表。
- 将超级管理员身份授予从 `admins:update` 拆分为独立的 `PATCH /api/v1/admin/admins/{admin_id}/superuser` 和系统权限 `admins:superuser:change`：普通角色无法分配该权限，Dependency 与 Service 双重校验操作者真实超级管理员状态，管理员资料更新不再接受 `is_superuser`，创建管理员入口同样阻止普通管理员直接创建超级管理员；资料、状态、角色、密码和会话操作增加超级管理员目标保护，批量状态目标包含超级管理员时也要求超级管理员身份，Admin 身份操作、行级入口和角色权限 Tree 已同步新边界。
- 为 Admin 管理员、用户和角色列表增加状态列直接切换：三页复用统一的可点击状态 Tag、行级 Loading、成功刷新和失败提示；无更新权限时仅显示只读状态，管理员本人和用户回收站继续受原有保护，原操作入口及批量状态操作保持不变。
- 将 Admin 角色权限配置升级为弹窗内直接展示的 Ant Design Tree：扁平源码权限目录在前端按用户、管理员、角色与权限、安全与系统、文件资产分组，支持父子联动、名称与权限码搜索、全选、反选、清空、展开控制和已选统计；搜索不改变隐藏选择，停用权限保持可见并锁定，未知权限进入“其他权限”，保存前只保留后端目录中的真实权限码。
- 增加 Web 用户头像资料闭环：用户中心可上传、更换和移除本人头像，Backend 通过 `users.avatar` 和 `PUT /api/v1/users/me/avatar` 校验本人上传的 `avatar` 资产并持久化；头像为空或图片失效时回退显示名称首字符，仍被用户或管理员引用的资产禁止硬删除，上传后绑定失败会明确提示。
- 增加 Admin 创建普通用户与公开注册开关联动：新增受 `users:create`、管理员会话、CSRF 和审计保护的创建端点，管理员手动填写初始密码并可决定是否允许登录，创建过程不产生 Web 会话；Web 通过公共能力契约服从 Backend 数据库中的注册设置，关闭时隐藏注册入口并重定向，能力不可用时失败关闭。
- 升级 Admin 系统状态页面为全景监控看板：后端提供受 `system:overview:read` 保护的聚合接口 `GET /api/v1/admin/system/overview`，支持 PostgreSQL 与 Redis 实时探针、公开运行配置摘要，以及带 120 秒 Redis 缓存、采样时间、来源和超时状态的业务遥测；统计排除回收站用户并采用启用管理员、启用角色、现存资产和保留期内审计事件口径。前端保留全局健康横幅、基础设施与安全配置、资产遥测和运行环境 4 大板块，支持手动刷新和 15/30/60 秒轮询，刷新失败时继续显示有明确过期提示的上次成功数据。
- 建立 AI 辅助开发的本地检查点与高风险文件编辑治理：功能单元通过轻量验证后主动请求本地提交授权，已获分阶段授权时立即精确提交；批量整文件写入必须具备可恢复基线、严格错误处理、写前校验、原子替换和逐文件复读，且不扩大推送等独立授权。
- 增加统一用户软删除回收站：通过 `SoftDeleteMixin` 记录删除时间、删除主体和可选删除原因，用户自助注销与 Admin 单条或批量删除统一进入长期可恢复回收站；移除恢复截止、匿名化字段、到期匿名化脚本和回收站保留期配置，恢复后保持停用。
- 增加 Admin 文件资产管理页与受权限控制的资产筛选、预览、地址复制、单条删除和批量硬删除；图片资产在操作列点击“打开”时使用 Ant Design 当前页预览，非图片继续在新窗口打开；上传主体列隐藏 UUID 文本，在主体类型旁提供带反馈的图标复制入口；Backend 资产列表支持文件名、场景和上传主体筛选，批量删除通过固定锁顺序、文件暂存、失败恢复、权限、CSRF 和审计保持可补偿一致性。
- 建立 Admin 列表治理基线：除明确登记的只读日志外，数据列表必须按权限提供批量选择和与实体生命周期一致的批量操作；新增 Admin 管理端点必须显式声明资源权限并通过受控权限目录同步进入目标环境。
- 为 Admin 用户和角色列表增加受权限控制的批量选择、启用、停用和删除操作：用户删除采用可恢复软删除，角色删除采用未被管理员引用时的硬删除；Backend 提供四个原子批量端点，并保留管理员列表既有批量启停及安全日志只读边界。
- 完善 Admin 管理员列表：展示头像与显示名称，提供资料编辑、身份列超级管理员切换、独立密码重置、批量启用或停用，以及“编辑、角色、会话、更多”的紧凑不换行操作布局；管理员列表与顶部账户菜单统一使用浅色首字符头像回退，头像为空或图片加载失败时不再显示空圆形；Backend 同步增加头像更新和原子批量状态接口。
- 增加统一文件与多媒体资产服务：本地存储端口、Magic Number 与场景策略、同主体 SHA-256 去重、双域 Cookie/CSRF 上传、RBAC 资产查询、标准警告审计删除、Admin/Web 上传组件及生产持久卷。
- 增加 Session 分页契约、Refresh Token 级联清理和默认 dry-run 的会话保留清理工具，支持显式 `--apply`、结果统计和隔离测试库验证。
- 增加 Admin 认证 HTTP、启动生命周期、权限映射和 Web BFF/SSR 会话恢复回归测试，将高风险传输边界纳入前端覆盖率门禁。
- 增加 Web App Router PNG favicon，使用 Next.js `ImageResponse` 生成业务中立的 Pinjie 图标，并通过 production build、桌面和移动浏览器及真实资源响应检查。
- 建立 GitHub 单维护者远端治理基线：启用漏洞告警、Secret Scanning、Push Protection 和私密漏洞报告，限制 Actions 来源并要求完整 SHA Pinning，为 `main` 配置 Ruleset，并预创建不含 Secrets 或 Variables 的 `production` Environment。
- 增加基于 TypeScript Compiler API 的前端依赖图门禁，覆盖跨应用引用、Feature 内部越界、循环依赖和可静态解析的动态导入，并提供正反例。
- 增加 PostgreSQL 本地迁移与备份恢复演练工具，强制使用独立 `_test` 数据库并校验 revision、表、行数和约束。
- 增加 1Panel 单机生产运行手册，覆盖不可变镜像、环境变量、迁移、健康检查、日志、备份恢复和回滚边界。
- 增加错误请求入参捕获与脱敏管道：仅对非敏感路由的错误 JSON 请求捕获入参，递归脱敏敏感字段，最多保存 4096 个字符并通过 Redis Stream、PostgreSQL 和 Admin 只读抽屉提供排障入口。
- 增加 Backend Loguru 本地文件日志能力：支持环境变量控制的开关、路径、50 MB 轮转、10 天保留、ZIP 压缩和异步写入；只读容器可关闭文件 Sink。
- 完成阶段 C 通用业务核心能力：C/B 独立 Browser Cookie Profile、Argon2id、JWT、Session 绑定 CSRF、PostgreSQL 权威 Refresh Rotation、重放撤销、Redis 原子限流和严格 Origin 校验。
- 增加用户、管理员、角色、权限、会话、Refresh、安全登录事件、审计和可选请求元数据模型及 Alembic 迁移，并提供初始化管理员、权限同步、日志保留清理和 Redis Stream 消费脚本。
- 完成 Web 注册、登录、SSR 用户中心、资料、密码、会话、退出和注销流程，以及 Admin 登录、权限导航、用户、管理员、角色权限和安全日志工作台。
- 增加阶段 C 真实 PostgreSQL/Redis 集成测试、C/B 安全回归、Admin/Web 组件测试和桌面/移动 Chromium 跨栈 E2E；Web production E2E 使用 Next.js standalone server 和受控跨平台服务回收脚本。
- 增加 Browser Cookie Profile、会话、RBAC 与审计 ADR，明确未来小程序和原生 App 通过独立 Public Client Bearer Profile 扩展。
- 完成阶段 B 运行基础设施：Backend FastAPI 入口、统一响应与错误处理、请求上下文、数据库会话与事务、Redis 生命周期、健康探针、系统状态接口、Alembic 环境、UUID v7 和基础测试。
- 完成 Admin/Web 业务中立系统状态页、同域 API 代理、Vitest + RTL + jsdom + MSW 组件测试及覆盖率门禁。
- 增加根 Playwright Test 与 axe 跨栈 E2E 配置，覆盖桌面和移动 Chromium、控制台错误、横向溢出和关键可访问性扫描。
- 增加 Backend、Web、Admin 三个生产 Dockerfile、Nginx 同域代理、生产 Compose 健康依赖和 PostgreSQL 18.4/Redis 8.10.0 运行基线。
- 增加 PostgreSQL 测试隔离约束、OpenAPI 原子导出、生成 API Client 和独立浏览器 E2E CI 工作流。
- 增加 Backend 默认 90% 行与分支覆盖率门禁，以及配置、Redis、限流、健康探针和真实用户/管理 API 生命周期回归测试。
- 增加仓库级 markdownlint 配置、VS Code 扩展建议和固定版本的 `pnpm lint:md` 命令，以 GFM 为语法基线统一 AI 与开发者的 Markdown 格式。
- 建立 Git 提交追溯规则，区分普通提交的 Git 历史与发布、部署、派生、安全审计、回滚和交接等跨系统 SHA 记录。
- 建立全项目索引，统一导航项目身份、三端开发目标、计划、系统状态、权威来源和派生项目入口。
- 建立全栈计划生命周期和永久保护规则，禁止 AI 删除、移动、重命名或替换既有计划文档。
- 建立派生项目记录母版基线、派生类型和业务范围的治理入口。
- 建立 `docs/PROJECT_REQUIREMENTS.md` 产品需求基线，集中定义母版目标用户、适用场景、目标能力、非目标、派生规则和完成验收标准。
- 建立 `BASE-*` 需求编号与全栈计划关联规则，区分目标能力、当前实现状态、实施过程和已交付事实。
- 建立讨论结论知识沉淀规则，将已确认或有证据的长期结论路由到现有权威文档，不保存聊天原文，也不提前创建空的 Brainstorming 或 Research 目录。
- 纳入 Backend、Admin、Web、共享包、Compose、GitHub Actions、ADR、架构、蓝图和运维文档的完整工程骨架。
- 建立 `empty`、`partial`、`ready` 三态工程完整性门禁；部分实现、契约不一致和跨模块内部依赖会直接失败，空骨架只报告治理检查结果。
- 建立模块化单体、领域所有权、Fail Closed、认证授权分层、测试、可观测性和可靠性架构基线。
- 建立受控迁移兼容和不可变发布 ADR，生产部署固定镜像 digest，禁止 `latest` 与缺失版本回退。
- 增加 GitHub Actions 工作流说明，记录 push 自动检查、Pull Request 差异门禁、人工镜像发布、生产部署和失败定位流程。
- 增加 `SECURITY.md`、CODEOWNERS、Pull Request 风险模板、Gitleaks、Dependency Review、包管理器依赖审计、依赖文件扫描和 Semgrep CE 静态代码扫描治理基线。
- 分离 CI、镜像发布和生产部署工作流；发布生成 SBOM 与构建来源证明，部署要求受保护环境、明确开关和固定 digest。
- 增加发布回滚、数据库备份恢复和事故响应手册，以及统一文本编码、换行和模块边界检查脚本。
- 增加环境变量分层与 Backend 本地运行手册，明确根 `.env`、三端应用配置、1Panel 部署关系和 VS Code 下的后端启动顺序。
- 建立 Backend 两层规则体系，以 `apps/backend/AGENTS.md` 承载宪法级红线和任务读取路由，以工程实施标准承载 FastAPI、事务、数据库、缓存、外部调用、日志、探针、测试和质量门禁的具体规范。
- 增加 AI 助手开发与文档读取指南，区分 Codex、Antigravity 的自动规则发现和项目主动读取，并覆盖常见任务、计划确认、跨栈实施、验证交付与独立授权链路。
- 初始化 GitHub Wiki，并从主仓库已推送提交完整同步 `docs/` 下 12 份受管文档和同步清单。

### Fixed

- 商家管理的新增、编辑和列表直接显示中国大陆核销员手机号，保存时自动补上 `+86` 并写入商家表。

- 物业授权的新增、编辑和列表直接显示中国大陆手机号，保存和查询已注册用户时自动补上 `+86`。

- GitHub 前端 CI 支持新仓库首次推送，使用当前历史中的唯一根提交作为冻结 Web 基线并验证运行入口。常规推送和 PR 继续比较事件基线。

- 本地 Redis 模板和操作手册使用 Compose 实际监听的 IPv4 地址 `127.0.0.1:6381`，区分开发数据库 `0` 和测试数据库 `15`。

- 小程序微信工程开启上传 JavaScript 压缩，并关闭 Taro 产物的重复 ES6 转换及增强编译；保留样式、模板压缩和调试映射配置，同步工程根目录及生成配置刷新说明。实际微信上传体积与真机结果未复验。

- 认证限流与会话刷新锁的 Redis 故障增加脱敏分类日志和本地诊断提示：本地连接失败时明确检查 Docker Desktop、Redis 容器和后端连接配置，区分认证失败、超时与命令失败；非 local 环境保留安全提示，HTTP 503、错误码及认证拒绝行为不变。补充本地排障步骤和环境隔离回归源码；pytest 与微信平台验收未执行。

- 修复微信环境缺少 AbortController 时小程序 Query 无法发起请求、首页持续加载的问题：通过 Webpack 注入固定的取消控制器实现，优先保留原生对象，不修改微信全局作用域，保留原生请求取消链。新增原生对象保留、缺失环境事件及 Query 到 RequestTask 取消的回归源码；Miniapp typecheck/lint、冻结安装、依赖与边界门禁及开发 watch 编译通过，Vitest、生产构建和修复后的微信平台验收未执行。

- 完成全量静态审查中剩余 11 项已确认问题的本地修复：分佣子规则校验并推进父版本，资产删除持久清单与启动恢复，退款统一锁序、分类图标引用拒绝、公开商品按页批量查询，以及购物车数量修正、会员历史和会话撤销错误反馈。Admin SKU 派生在组合展开前限制数量，保留部分创建事实与可恢复库存请求；标准值停用提示准确说明可售性影响。根 OpenAPI、生成客户端、消费者及回归源码同步；pytest、Vitest、build、数据库与浏览器动态验收未执行。

- 修复管理写入最终鉴权及管理员交叉锁序：会员、积分、分佣政策、设置、资产删除、履约和提现管理统一在审计事务内复核操作者、当前会话与精确权限，缺失会话拒绝；管理员及角色写入先稳定身份图，再按 UUID 锁定操作者、目标与角色关联管理员。补充安全拒绝和普通管理员互改并发回归源码，公开契约不变；pytest 与真实数据库并发验证未执行。

- 修复静态审查首批四项问题：CNB 候选与 SHA 标签查询对认证、网络及未知错误失败关闭，仅明确的目标不存在允许写入；权限同步接受已停用且版本对齐的退役记录；本地 ApplyPermissions 先同步后检查；full/smoke 验证的后端启动、健康探测和 E2E 地址统一为 18168。新增发布拒绝夹具、端口链路检查及权限同步回归源码；真实镜像发布、权限数据库写入、pytest 和 E2E 未执行。

- 修复小程序会员查询和主动开通仍调用不存在路径的问题，统一使用既有分销档案接口，保留会员业务与原结果确认流程，同步接入手册和能力映射。清理旧消费者 Cookie 常量及认证服务中不可达的 Web 分支，原 Cookie 测试改为覆盖 Admin；公开契约、Admin 认证行为、历史配置和迁移保持。Backend/Miniapp 轻量检查通过，pytest、Vitest、微信平台与数据库动态验证未执行。

- 修复 Admin 新建商品保存时因 SKU 规格映射未注册为表单字段而报空值转换异常：字段校验后读取完整表单数据，保留规格映射及规格转换元数据，并明确拒绝缺失或失效的组合。Admin typecheck、lint 通过；浏览器已复核服装分类两个颜色 SKU 的保存请求，出站前拦截并确认映射完整，未写入商品。Vitest、production build 与完整跨栈 E2E 未执行。

- 修复后端数据规划审查阶段 A 的零折扣和积分幂等问题：SKU、商品和分类继承中的零折扣保留为零，缺少折扣因子明确报配置错误；人工积分重放核对完整意图及债务分量，按幂等键和用户账户串行保护首次建账。新增报价、重放冲突及 PostgreSQL 并发回归用例源码；本轮 pytest 和数据库动态验证按项目策略未执行。

- Admin 仅在打开或整页刷新时，身份恢复触发的 Refresh 返回 `503 / SERVICE_UNAVAILABLE` 后跳转登录页，保留原站内回跳地址并显示安全错误消息与请求编号；开发环境提示检查 Redis。运行期间、普通接口 503、429 和网络故障保持原处理；补充回归用例，动态验证未执行。

- 修复 Admin 全量审查发现的权限目录失败误清空角色权限、设置草稿版本错配、角色分页截断、运行中会话失效恢复、角色启停覆盖资料和头像上传保存竞态；同步过期权限与欢迎页测试断言并补充针对性回归用例。Admin typecheck、lint 通过，Vitest、生产构建和浏览器自动化按当前授权未执行。

- 修复商城 M1 至 M4 的库存总容量与版本、分类可售、购物车陈旧覆盖、订单幂等和金额边界、跨阶段锁顺序、退款原支付与累计额度核对、推荐并发与付款时点快照、累计追佣舍入、提现解冻抵债及敏感错误日志问题。跨领域编排收敛至应用层，补齐后台订单、履约、退款查询及精确权限。新增 `20260917_05` 迁移、回归测试源码并同步契约；购物车修改要求 revision，与尚未推送的 M1 至 M4 实现同批交付，相对远端 main 无破坏性诊断。实际迁移、权限同步、pytest 及真实并发测试未执行。

- 为冻结的 Web Dockerfile 补充非 root `USER node`，修复 Semgrep 的 `missing-user` 告警；保留构建与启动主动失败。仓库启用 Dependency graph 后，线上 Security 复验通过。

- 修复 GitHub Dependabot 的 10 条 Moderate 前端依赖告警：锁定 decode-uri-component 0.5.0、qs 6.16.0、hono 4.13.5、colord 2.9.4 及 Admin/Web Vitest 和 coverage-v8 4.1.11；query-string 6.14.1 通过受控 CommonJS 补丁继续使用安全解码器。依赖检查覆盖锁文件、补丁和畸形编码解析行为；Vitest、生产构建和浏览器验证按策略未执行，远端告警待源码交付后由 Dependabot 重扫确认。

- 修复根 Markdown 工具链的 `smol-toml` 高危依赖阻断：通过限定 `markdownlint-cli2@0.23.2` 的传递依赖并重新生成锁文件，将实际安装版本固定为 1.7.1；Markdown、文本、文档、依赖、工作区和边界轻量门禁通过，PR #53 的 13 项必需检查通过，重型验证、发布与部署未执行。

- 将 Web Next.js 与配套 ESLint 插件升级至 16.3.3，并锁定 sharp 0.35.4、js-yaml 4.3.2 与 SVGO 2.8.4，修复线上依赖门禁报告的两项 Critical 和三项 High；保留七天冷却、Umi 补丁、构建白名单和线上安全门禁。源码依赖修复不代表现有生产镜像已更新，构建、重型测试、镜像发布与部署未执行。

- 统一 Admin 所有单条与批量删除、移入回收站及移除操作的二次确认：用户删除复用标准弹窗并保留可选原因，系统设置 LOGO 与管理员头像移除补齐确认；公共弹窗增加同步防重锁、提交中关闭保护及失败反馈，LOGO 固定确认时 revision，头像继续保存后生效并与上传互斥。保留角色、文件资产现有确认流程，同步管理端规则与验收基线；轻量门禁通过，Vitest、构建和浏览器验证未执行。
- 修复 Admin 生产 Nginx 与 Backend 重复输出安全响应头，导致头像下载得到 `nosniff, nosniff` 并阻断 Full Validation 的问题；由代理统一输出四种安全头，保留后端直连保护和 E2E 严格断言。
- 修正 Full Validation 矩阵命令的环境变量传参，使 Semgrep 严格扫描可以解析；安全扫描增加解析诊断，发布工具子进程限制可执行程序、固定禁止 Shell 并防止调用选项覆盖。
- 修复事务内管理员权限重查复用旧 ORM 状态、两端将业务凭据错误误判为会话失效以及刷新故障被原 401 掩盖的问题；Web SSR 会话恢复增加非认证故障提示与手动重试，管理员站内头像保存与资产删除共用行锁并校验有效引用。
- 修复 CNB 变更路由夹具使用动态正则触发 Semgrep ReDoS 阻断的问题，改用固定路由模式匹配并增加通配符不得跨目录的负向夹具；同时将 `fast-uri` 固定到修复 4 个 High 漏洞的 `3.1.6`。
- 修复 1Panel Web 编排预拉取无法识别应用镜像 `${VAR:?提示}` 表达式的问题：四个应用服务改用基础变量插值，继续由生产门禁核对准确变量名和完整不可变 digest；补充错误变量接线负向夹具，以及面板任务状态与实际容器状态不一致时的健康核验步骤。
- 修复 Admin Alpine 运行镜像只升级手工包清单导致新可修复漏洞遗漏的问题，构建时升级当前仓库中的全部已安装包；CNB Trivy 阻断现在输出精简漏洞表格，并在失败阶段保存原始扫描、digest、metadata 和摘要附件，同时继续保持 High、Critical 门禁 Fail Closed。
- 修复 CNB 跨 Commit Registry 缓存失配：`SOURCE_DATE_EPOCH` 从每个 Git Commit 的提交时间改为固定 Unix epoch `0`，避免未变化的 COPY 和依赖层因文件元数据时间不同而重新构建；复验确认 Backend `uv sync`、Web/Admin `pnpm install`、应用复制和 production build 层全部命中，候选构建和缓存写回从 13.2 分钟降至 57.4 秒，完整 Commit SHA 继续由 BuildKit provenance 和结构化发布清单追溯。
- 修复 Web 与 Admin 生产运行镜像被基础层可修复漏洞阻断发布的问题：Web runtime 升级 Alpine OpenSSL 并移除 standalone 服务不需要的全局 npm，Admin runtime 只升级 Trivy 命中的 c-ares、curl、OpenSSL、libexpat、libxml2 和 nghttp2 包；保留 Node/Nginx 运行方式、非 Root 用户、健康检查、Trivy High/Critical Fail Closed、SBOM 和构建来源证明。
- 修复 Backend 生产镜像被基础系统与运行时工具中的可修复 High 漏洞阻断发布的问题：builder 与 runtime 同步更新到官方 Python 3.14.7 slim-trixie Linux amd64 固定摘要，runtime 精确安装修复后的 OpenSSL 包并移除应用运行不需要的全局 pip 及其 vendored 代码；继续保留 Trivy High/Critical Fail Closed、SBOM、构建来源证明和当前源码交接验证模式要求。
- 修复首次远端完整验证中测试 Origin 配置错配的问题：Runner 同时允许真实 E2E 使用的 `127.0.0.1` 与 Backend 既有 API 测试使用的 `localhost`，避免 pytest 请求在业务断言前被 CSRF Origin 校验拒绝。
- 修复 Backend uv 工具版本和锁文件元数据可能漂移的问题：项目通过 `required-version` 固定 uv `0.11.32`，Backend、完整验证和 Security 工作流显式安装同一版本，并用该版本重建和验证 `uv.lock`；同时补齐根 README 遗漏的 Backend、Admin 和 Web 实际能力目录。
- 修复 Admin 系统设置页站点 LOGO 预览随原图比例变化的问题，预览区域固定为正方形并保持图片完整适配；同时补齐站点资料、LOGO、注册策略、revision 冲突、权限与失败重试组件测试。
- 修复全栈重型门禁暴露的契约与可访问性问题：Web BFF 放行公开 SiteProfile 同源读取，Admin 响应式数据表隐藏包含可聚焦全选框的 Ant Design 测量行，Playwright 按当前站点资料断言品牌标题；以前向迁移修复用户软删除字段注释漂移，并同步 OpenAPI 与 API Client 中文说明。
- 修复 Web 与 Admin 会话始终显示“未知设备”的问题：Backend 使用锁定版本的 `ua-parser` 从已清理 User-Agent 生成“浏览器 · 操作系统”展示名称，新登录会话直接保存标准化结果；同时提供默认 dry-run、显式 `--apply` 且不输出敏感原文的旧会话回填工具。
- 修复 Admin 用户、角色和文件资产列表在移动端缺少表格内横向滚动的问题：三页使用明确的 `scroll.x` 并将滚动限制在表格内部；用户页将生命周期切换压缩为移动端下拉框，文件资产页将场景和上传主体筛选收进底部抽屉，搜索和常用操作保持紧凑且桌面端交互不变。
- 修复 Admin 公共样式在所有 `.ant-table-container` 上强制设置 `overflow-x: auto`，导致普通列表形成重复滚动层并在右侧显示异常纵向滚动条的问题；标准列表恢复弹性布局，真实宽表继续使用 Ant Design `scroll.x` 受控滚动。
- 修复 Admin 未认证请求在认证 Cookie 校验前解析数据库资源导致错误语义漂移的问题，补齐系统概览嵌套 OpenAPI 中文说明及生成客户端注释。
- 修复 Admin/Web 测试夹具、Ant Design 可访问名称和响应式列模拟漂移，并补齐系统概览、个人设置、文件资产与 API 请求形状回归，使 Backend、Admin、Web 全量覆盖率门禁恢复通过。
- 修复 Web 用户中心移动端头像区横向撑宽和资料表单指针命中异常；浏览器 E2E 改为串行执行共享测试管理员流程，消除桌面与移动项目并发修改资料的竞态。

- 修复 Web BFF 遗漏 `PUT /api/v1/users/me/avatar` 导致头像绑定在到达 Backend 前返回 `404`；同步以表驱动用例覆盖全部 13 个浏览器端代理接口，并继续拒绝 Admin 与未登记接口。
- 统一 Admin 列表空态：使用 `ProTable` 的页面只显示表格内建“暂无数据”，外层查询状态仅处理加载、失败和重试；无 `ProTable` 的列表、抽屉和面板继续保留独立空态。
- 补齐管理员头像输入输出字段的 OpenAPI 中文说明、隔离测试 Redis 变量与 pytest 临时目录，并以前向迁移修复 `request_logs` 表注释漂移。
- 移除 Umi `4.7.5` 未使用的 Vite 4 构建链，通过精确 pnpm Hook 和受控补丁关闭不安全入口，修复 Webpack 开发服务器忽略 host 的行为，并增加版本漂移、锁文件和补丁门禁。
- 修复 Web/Admin Cookie Profile 共享 Origin 与代理路径导致的跨端会话越权面；Backend 按 Profile 精确校验 Origin，Web BFF 和 Admin Nginx 只允许各自路径并过滤另一端 Cookie。
- 修复最后超级管理员并发竞争、跨 `AsyncSession` 事务上下文误判，以及认证提交后 Redis 限流清理失败翻转成功结果的问题；真实 PostgreSQL 并发和 Redis 失败路径均已覆盖。
- 修复 Admin/Web 刷新、退出和改密生命周期不一致，统一为单次 Refresh 与一次重放、失败保留当前页面、改密保留当前会话并轮换 Cookie。
- 修复 Web canonical 在构建时固化 localhost、子页面标题重复品牌名，以及 Next.js 16.3 standalone 在 Windows 复制目录链接后无法启动的问题。
- 修复 Browser E2E 仍使用旧统一 CORS 变量且未注入 Web 公开 Origin 的配置漂移；冷启动 wrapper 现可自行启动 Windows standalone、Umi 和四个桌面/移动项目。
- 修复 Umi 工具链四项可安全升级的传递依赖漏洞：范围受控地将 `@babel/core`、`@babel/runtime`、`esbuild` 和 `send` 提升到修复版本，旧漏洞解析已从根锁文件移除，并通过 Admin、Web 和真实跨栈回归。
- 修复 Backend 文件日志默认文本格式遗漏 Loguru 绑定字段的问题；文件 Sink 改为 UTF-8 JSON Lines，请求记录稳定包含 `request_id`、`trace_id`、HTTP 方法、规范化路由、状态码和耗时，并由真实文件写入测试覆盖。
- 修复 Admin 五个受保护页面只提供命名导出，导致 Umi production lazy route 触发 React 306 错误的问题；用户、管理员、角色、安全和系统状态页面现同时提供路由所需的默认导出。
- 修复 Web 主动退出期间迟到的用户或会话请求 401 覆盖预期 `/login` 跳转的问题；退出发起前显式中止在途读取并增加竞态回归测试。
- 修复 CI 暴露的 Backend Ruff 格式不一致和 Web 测试 matcher 类型缺失问题；Web TypeScript 现在显式加载 Vitest 与 Testing Library matcher 类型。
- 修复 GitHub CI 的 Alembic `request_logs` 表注释漂移，并修正 Admin Umi 代理在 Linux CI 下改写 Origin 导致登录 403 的问题。
- 修复 Browser E2E 在 Admin 登录跳转后读取已释放响应体和过早启动的问题，为 Umi 初始 HTML 补齐页面标题、中文语言属性和允许缩放的 viewport；E2E 模式关闭 MFSU，只在 `/umi.js` 返回 JavaScript Content-Type 后启动浏览器测试，并在解析登录响应前校验 JSON Content-Type。
- 修复 Web Vitest 运行时未注册 Testing Library DOM matcher 的问题；显式扩展 Vitest `expect` 后 Web 17 项测试全部通过。
- 修复 Node 传递依赖的高危漏洞门禁：通过精确 pnpm overrides 提升 `immer`、`node-fetch`、`axios`、`image-size` 和 `vite`，本地 `pnpm audit --audit-level high` 不再报告 High 或 Critical 漏洞。
- 修复 Web 首页在用户已经登录后仍显示“登录”和“创建账户”入口的问题；首页通过服务端当前用户接口确认真实会话，匿名或身份服务暂不可用时继续保留入口。
- 修复 PostgreSQL 18 生产命名卷挂载路径，并在生产 Compose 中默认关闭 Backend 与请求日志消费者的文件日志，避免非 Root 只读运行时写入失败。
- 修复 OpenAPI 公开 Schema 字段缺少中文说明的问题，238 个字段现由 Backend Schema 源码生成中文描述，根契约与共享 API Client 已同步。
- 修复 Governance 文本检查在 Linux PowerShell 中无法读取点文件、正反例脚本遗留预期失败退出码的问题。
- 修复生产部署摘要直接向 Bash 插入 GitHub 表达式的注入风险，并修正 Admin Nginx 健康响应的内容类型声明。
- 修复根 `.env.example` 的乱码、粘连和职责错位，只保留 `compose.prod.yml` 使用的公开部署变量模板。
- 修复 Compose、GitHub Actions 和共享包说明中的既有乱码与换行损坏，并统一文本文件为 UTF-8 无 BOM且保留末尾换行。
- 修复角色创建后响应序列化触发 SQLAlchemy 异步懒加载并返回 500 的问题。
- 修复 Admin 非 Root Nginx 因 PID 指令层级和运行目录不可写而无法启动的问题。

### Changed

- 小程序首页按接口顺序展示本次返回的商品，移除页码、总件数和翻页按钮。分类页继续支持分页浏览。

- 消费者接口并入原认证、账户、交易与分销模块，移除全部 `/api/v1/miniapp` 路由和对应包装模块；C 端只使用微信登录与统一 ConsumerBearer，旧密码注册/登录/改密、Cookie 会话入口及直接注销退役，Admin 保持 Cookie、CSRF、权限与审计。保留本人查询安全投影、明确集合撤销和原请求恢复，同步小程序、唯一契约、生成客户端、回归源码与文档。历史会话和配置标识保留，无新增数据库迁移；后端与小程序需配套交付，重型及真实平台验证未执行。

- 收紧 pnpm 安全补丁验证：根锁文件、冻结安装和实际消费者模块解析共同构成证据，禁止依据 `node_modules/.pnpm` 的目录枚举、名称或残留实例判断版本；排障只清理本次确认归属的临时资源。

- 同步 GitSync 全仓交付规则：显式执行即授权处理本仓库全部本地分支、提交及可交付 worktree 改动，自动保留整合，不因 main 领先或分叉重复确认；同一错误三次修复或恢复仍失败即中止并报告，由用户决定后续处理。Security 扫描仅在 GitHub Actions 执行，不要求本地扫描或统一 pnpm 前置入口，保留既有轻量检查、秘密核对和线上门禁；更新开发与工作流指南，Antigravity 全局同名技能同步相同规则。

- 当前单维护者、1Panel 人工部署流程取消候选镜像验收、专用 Environment/Secrets、请求 JSON 和自动变量预检要求；统一为 CNB/TCR 人工核验、固定 digest 更新和上线复验，并明确纯文档无运行影响时无需更新镜像或容器。工作流与脚本保持现状，不纳入当前流程。
- 优化 AI 执行规则：局部低风险修改不强制新建计划，已有授权不因计划登记或任务续接重复确认，检查失败先修复范围内问题，检查点提交不阻塞实现；同步开发指南、按影响维护索引和真实完成条件，保留重型验证、Git 及生产动作授权边界，并消除 Admin 既有二次确认规则的歧义。
- 派生项目计划基线规则调整为母版永久保留全部计划，独立业务仓库可在派生初始化阶段由用户人工一次性清理母版继承计划并重建索引；AI 仍不得删除、移动或重命名计划，派生项目必须同时记录母版不可变 Tag 和完整 Commit SHA，初始化结束后恢复计划永久保护。
- 将根目录 `PROJECT_INDEX.md` 精简为项目身份、当前阶段、活动计划和权威入口；新增 `plans/INDEX.md` 作为全部实施计划的唯一永久登记，`plans/README.md` 继续只维护计划规则和生命周期。
- 全项目索引迁移到根目录 `PROJECT_INDEX.md` 并作为唯一当前事实与任务导航入口；项目规则、README、PRD、ADR、架构、运维和全部既有计划中的旧名称与路径已同步更新，`.agents/` 继续只保留 Antigravity 规则桥接文件。
- Admin 登录表单输入框改用 Ant Design Filled 变体，默认使用透明边框和半透明白色填充，hover 与 focus 逐级增强背景和焦点反馈；输入内容、占位文字和登录按钮文字继续使用 `14px / 400`，登录按钮保持浅蓝底与深蓝字。
- Admin 登录页“忘记密码？”改为浅灰色说明入口，取消点击弹窗；鼠标悬停或键盘聚焦时通过 Ant Design Tooltip 提示“请联系超级管理员为您重置密码”。
- Admin 登录页能力描述改为“统一身份、精细权限、全链路审计的管理中枢”，以相同字符数直接概括现有认证、RBAC 与审计能力。
- Admin 登录页品牌标识改用与浏览器图标同源的品捷 SVG 轮廓，通过 CSS Mask 呈现 `#D32029` 扁平深红单色并放大至 `54px`，移除临时 `PJ` 菱形标识和高光渐变；登录、会话说明和忘记密码提示保持不变。
- Admin 登录页按参考页面调整为无卡片窄表单，视觉中心位于视口上部约三分之一，并保留项目品牌标识、低透明度蓝青红三色宽幅斜向漫射背景和单行页脚；背景使用固定 CSS 渐变且不随机变化，保留真实用户名密码认证、错误反馈和安全 Cookie 会话，移除无效的自动登录复选框、单标签 Tabs 与第三方登录图标，并将“忘记密码？”改为联系超级管理员重置密码的悬浮提示。
- 统一 Admin 管理操作确认规则：整个管理端移除密码二次确认 Token 的授权语义、确认请求头和密码确认弹窗；只有角色、文件资产等物理硬删除在单条和批量入口共用标准警告弹窗，按钮固定为“确定”和“取消”，用户软删除、启停、凭据重置、会话撤销、身份与权限调整直接提交；Backend 继续执行管理员会话、资源权限、CSRF、事务内资源校验和审计。旧版确认端点按 ADR 0007 临时保留至 2026-09-26，仅用于契约迁移并记录弃用调用。
- 三端日常开发、`$git-sync`、Push 与 Pull Request 收敛为轻量门禁：Admin/Web 只自动运行 typecheck 和 lint，Backend 只自动运行静态、导入与契约检查；前端 build、Vitest、pytest、Playwright 和测试数据库验证仅在用户明确授权后执行，GitHub Actions 不再自动运行这些重型验证。
- Admin 桌面布局按 Ant Design Pro 官方比例调整：展开侧栏统一为 `256px`，PageContainer 移除 `1480px` 固定上限并改用流式工作区，桌面与移动端按 `40px`、`24px`、`16px` 三级内边距响应，保留现有页面、表格和业务操作。
- 保留 `Protect main` Ruleset 和 13 项必需检查，启用 rebase Auto-merge 与合并后自动删除分支；`$git-sync` 现可一次完成当前任务的分支、提交、推送、PR、检查等待、自动合并、分支清理和本地 `main` 同步，失败时保留 PR 与分支并停止。
- 四个自动 GitHub Actions 工作流收敛为目标为 `main` 的 Pull Request 和 `main` push 触发，Security 继续保留每周定时扫描；功能分支 push 不再重复运行整套检查，合并后的 `main` 仍生成镜像发布所需的四项 Push Run。
- Admin 全面采用官方 Ant Design 6 与 ProComponents 视觉交互体系：以 ProLayout 官方 Token 实现浅色侧栏、白色 Header 和浅灰工作区，恢复 ProTable 原生工具栏与轻量操作列，移除侧栏 Logo，并新增 `/welcome` 默认主页和管理快捷入口；认证、RBAC、CSRF 与 Refresh 流程保持不变。
- 收紧 `main` Ruleset：移除维护者永久 bypass，保留 Pull Request、会话解决和 13 项状态检查；日常交付统一通过开发分支和 Pull Request。
- 移除把 Umi bundler 的 Vite 4 强制覆盖到 Vite 6 的不兼容 override；随后从 Webpack 模式依赖树移除未使用的 Umi Vite 4 构建链，Admin Vitest 独立使用 `vite@6.4.3`。
- Backend、Admin、Web、PostgreSQL 和 Redis 的生产基础镜像全部固定完整 digest，生产 Compose 门禁同时覆盖 Dockerfile、应用镜像变量、基础设施引用和可变引用反例。
- 用户、用户管理和管理员管理的 Session 列表统一为有上限的服务端分页响应；根 OpenAPI 与共享 API Client 已重新生成并迁移全部消费者。
- 对 Umi 固定的 React Router `6.3.0` 两条 Medium 告警和暂无修复版本的 `elliptic 6.6.1` Low 告警建立截至 2026-09-21 的限时风险接受；GitHub 使用 `tolerable_risk` 保留依赖链、可达性、负责人和复核条件，本地低级别原始审计继续报告这些未修复上游风险。
- 将内部自用单维护者的自审、管理员 bypass 和 Ruleset bypass 明确为已接受治理模型；不增加第二维护者，继续保留自动状态检查、不可变发布、操作审计以及提交、推送、发布和部署的独立授权边界。
- 将七个 GitHub Actions 工作流中的十个旧版 JavaScript Action 升级到原生 Node.js 24 的正式版本；全部引用继续固定完整 Commit SHA，不再依赖 GitHub Runner 对 `node20` Action 的兼容覆盖。
- Browser E2E 改为 GitHub Actions 人工按需触发，不再随 Push 或 Pull Request 自动运行；Publish Images 取消 E2E 成功记录依赖，继续校验同一 Commit SHA 的 Governance、Backend、Frontend 和 Security 四项自动门禁。
- Admin 全面迁移到官方 Ant Design Pro v6/Umi Max：采用 `@umijs/max`、Ant Design 6、ProComponents 3、Icons 6、ProLayout、Umi 配置式路由和运行时 Access；保留 Cookie/CSRF/Refresh/RBAC、共享 API Client 和现有管理页面。
- 完成 Admin Umi 运行时收尾：通过跨平台 `PORT=3001` 启动包装器固定端口，修复 Umi 环境变量和 initialState 接线，适配 Ant Design 6 弃用属性，并完成桌面/移动登录页浏览器冒烟。
- 用户与管理员的新密码规则统一为 6 至 64 个字符，登录及本人改密时的当前密码输入限制为最多 64 个字符；Backend、Admin、Web 和初始管理员脚本保持一致。
- FastAPI 文档的接口分组、摘要、字段说明和响应说明改为中文，API 成功与失败响应的顶层 `message` 统一为中文；路径、参数、字段、错误 `code` 和 `operationId` 保持英文程序标识。
- 停用 Dependabot 定期依赖升级分支和 Pull Request，依赖版本调整改为人工发起、评审和验证；保留漏洞告警、Dependency Review、依赖审计和静态代码扫描安全门禁。
- 因个人私有仓库无法启用 GitHub Code Security，将不可运行的 CodeQL Job 替换为固定版本、无账号且不上传源码的 Semgrep CE SAST 门禁。
- 清空并关闭 GitHub Wiki，项目文档统一以仓库 `docs/` 为唯一来源，后续提交和文档同步流程跳过 Wiki。
- 生产 Compose 改为强制接收 Backend、Web 和 Admin 的完整不可变镜像引用，缺失变量时立即失败。
- 前端和治理 CI 运行基线升级到仍受官方支持的 Node.js 24，并固定 pnpm 11.17.0。
- uv 和 pnpm 依赖解析增加七天新版本冷却期；pnpm 同时拒绝奇异传递依赖和包信任等级降级。
- pnpm 依赖构建脚本改为显式白名单，仅批准当前构建所需的 `esbuild` 和 `sharp`。
- Backend 生产镜像固定为官方 CPython 3.14.7 slim-trixie 完整 digest，并通过 Linux x86_64 三端容器健康验收。
- 升级 Next.js 至 16.3.0、ProComponents 至 2.8.10、OpenAPI 生成器至 0.99.0、Markdown 检查器至 0.23.2，并通过精确 override 修复间接依赖漏洞；完整 Node.js 依赖审计无已知 High 或 Critical 漏洞。

### Documentation

- 固化 Windows 原生 Codex 的 GitHub CLI Keyring 边界：认证型 `gh` 命令跳过沙箱探测并直接申请准确宿主执行，同时保留登录变更、远端写操作和高风险命令的独立授权要求。
- 将个人 Windows 开发机 Codex 基线调整为 `elevated + Custom`、`workspace-write` 和默认联网，补充 Schannel `SEC_E_NO_CREDENTIALS` 诊断矩阵、准确宿主升级兜底、禁止规避措施及桌面端升级后的复验删除条件。
- 建立 Codex Windows 配置与 ACL 独立标准，统一说明用户级和项目级 `config.toml`、`elevated + Custom`、同机多项目、跨电脑迁移、缓存与代理边界、受保护路径、正反向验收、故障分类、最小修复和回滚；既有 AI 工作流与本地环境文档收敛为入口。
- 建立 Codex Windows 原生沙箱长期治理流程，区分 Owner 混杂、真实 NTFS ACL、工作区边界和命令审批；采用 `elevated + Custom (config.toml)`、最小 uv Cache 可写根、回环代理环境过滤和正反向验证，不对无实际故障的 `CodexSandbox*` Owner 做周期性归一。
- 建立 Admin Umi/Pro 框架边界与工程实施标准，明确 Umi 公共入口、Feature 目录、项目唯一安全 HTTP 管道、Access 与服务端授权、ProComponents 场景化选择及依赖分层准入规则。
- 增加 Admin 本地运行与验证排障手册，明确 Umi 启动目录和端口、生成缓存、jsdom 测试、浏览器兜底验证、真实跨栈前置条件，以及 Windows 系统故障与应用故障的证据边界；同步根和 Admin 级长期规则。
- 完成 Admin 技术栈文档一致性审计：根 README、架构 ADR、环境变量手册、项目结构索引和历史原始方案均已区分当前 Ant Design Pro v6/Umi Max 实现与旧方案记录。
- 完成母版开发总结和一致性收尾：同步根与三端 README、项目结构、依赖白名单来源、历史方案边界、数据库恢复、生产运行文档、67 项需求追踪及 13 条母版验收矩阵，并完成三端质量、容器、文件日志和桌面/移动 Browser E2E 最终验收。
