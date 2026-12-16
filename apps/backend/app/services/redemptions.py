import asyncio
from datetime import UTC, datetime, timedelta, timezone
from decimal import Decimal
from typing import Literal, cast
from uuid import UUID, uuid5

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_codes import ErrorCode
from app.core.exceptions import AppException
from app.core.pagination import PageResult
from app.core.redemption_code import decrypt_code, digest, qr_data_url
from app.db.models import FulfillmentEvent, Merchant, MerchantReceivable, Order, OrderItem, RedemptionVoucher
from app.db.repositories.asset import AssetRepository
from app.db.repositories.local_commerce import LocalActorsRepository
from app.db.repositories.merchant_finance import MerchantFinanceRepository
from app.db.repositories.redemptions import RedemptionRepository
from app.db.transaction import transaction_scope
from app.domains.distribution import DistributionService
from app.domains.durable_tasks import DurableTaskService
from app.domains.lifecycle.repository import LifecycleRepository
from app.domains.lifecycle.schemas import RefundRequestCreate
from app.domains.orders.repository import OrderRepository
from app.services.local_actors import LocalActorsService, local_conflict
from app.services.local_commerce_schemas import (
    MerchantDeliveryAddressRead,
    MerchantOrderItemSummaryRead,
    MerchantOverviewRead,
    MerchantPendingOrderRead,
    RedemptionBatchConfirmInput,
    RedemptionBatchConfirmRead,
    RedemptionConfirmInput,
    RedemptionPhotoConfirmInput,
    RedemptionPreviewRead,
    VoucherRead,
)
from app.services.payment_lifecycle import LifecycleService

_BEIJING_TZ = timezone(timedelta(hours=8))
RedemptionMethod = Literal["code_scan", "photo_delivery", "merchant_confirm", "admin_confirm"]
_REDEMPTION_METHODS = frozenset({"code_scan", "photo_delivery", "merchant_confirm", "admin_confirm"})


def _short_order_no(order_id: UUID) -> str:
    """生成与小程序端一致的短订单编号，用于批量核销冲突提示。"""
    raw = str(order_id).upper().replace("-", "")
    return f"{raw[:6]}...{raw[-6:]}"


def _item_summary_read(item: OrderItem) -> MerchantOrderItemSummaryRead:
    return MerchantOrderItemSummaryRead(
        product_name=item.product_name,
        sku_code=item.sku_code,
        specifications=item.specifications,
        quantity=item.quantity,
        unit_price=item.unit_price,
        line_amount=item.line_amount,
        points_deduction=item.points_deduction,
    )


def _format_item_label(item: OrderItem) -> str:
    spec_text = " / ".join(f"{k}:{v}" for k, v in item.specifications.items()) if item.specifications else ""
    if spec_text:
        return f"{item.product_name}（{spec_text}） × {item.quantity}"
    return f"{item.product_name} × {item.quantity}"


def _mask_buyer_name(raw_name: str) -> str:
    """脱敏展示买家称呼，不含完整昵称特征或手机号。"""
    cleaned = raw_name.strip()
    if not cleaned:
        return "微信顾客"
    if len(cleaned) == 1:
        return f"{cleaned}*"
    return f"{cleaned[0]}**"


def _delivery_address_from_order(order: Order) -> MerchantDeliveryAddressRead | None:
    """仅对送货上门订单提取收货快照，到店核销单严禁返回地址与完整手机号。"""
    if order.fulfillment_mode != "home_delivery" or not isinstance(order.address_snapshot, dict):
        return None
    snap = order.address_snapshot
    receiver_name = str(snap.get("receiver_name") or "").strip()
    mobile = str(snap.get("mobile") or "").strip()
    province = str(snap.get("province") or "").strip()
    city = str(snap.get("city") or "").strip()
    district = str(snap.get("district") or "").strip()
    street_address = str(snap.get("street_address") or "").strip()
    full_address = f"{province}{city}{district} {street_address}".strip()
    return MerchantDeliveryAddressRead(
        receiver_name=receiver_name or "收货人",
        mobile=mobile,
        province=province,
        city=city,
        district=district,
        street_address=street_address,
        full_address=full_address,
    )


def _voucher_fulfillment_mode(order: Order | None) -> Literal["local", "home_delivery"]:
    if order is not None and order.fulfillment_mode == "home_delivery":
        return "home_delivery"
    return "local"


class RedemptionService:
    def __init__(self, session: AsyncSession, *, actors: LocalActorsService | None = None) -> None:
        self.session = session
        self.repository = RedemptionRepository(session)
        self.orders = OrderRepository(session)
        self.lifecycle = LifecycleRepository(session)
        self.actors = actors or LocalActorsService(session)

    @staticmethod
    def read(
        voucher: RedemptionVoucher,
        *,
        buyer: bool = False,
        fulfillment_mode: Literal["local", "home_delivery"] = "local",
        proof_url: str | None = None,
        proof_thumb_url: str | None = None,
    ) -> VoucherRead:
        available = voucher.status == "available" and voucher.expires_at > datetime.now(UTC)
        method = (
            cast(RedemptionMethod, voucher.redemption_method)
            if voucher.redemption_method in _REDEMPTION_METHODS
            else None
        )
        return VoucherRead(
            order_id=voucher.order_id,
            merchant_id=voucher.merchant_id,
            status="expired" if voucher.status == "available" and not available else voucher.status,
            fulfillment_mode=fulfillment_mode,
            redemption_method=method,
            delivery_proof_url=proof_url,
            delivery_proof_thumb_url=proof_thumb_url,
            code=decrypt_code(voucher.code_ciphertext) if buyer and available else None,
            expires_at=voucher.expires_at,
            redeemed_at=voucher.redeemed_at,
        )

    async def buyer_voucher(self, user_id: UUID, order_id: UUID) -> VoucherRead:
        order = await self.orders.order(user_id, order_id)
        voucher = await self.repository.for_order(order_id)
        if order is None or order.status != "paid" or voucher is None:
            raise AppException(status_code=404, code=ErrorCode.NOT_FOUND, message="尚无可查看的本人核销凭证")
        proof_map = (
            await self.repository.proof_assets_map([voucher.delivery_proof_asset_id])
            if voucher.delivery_proof_asset_id is not None
            else {}
        )
        proof_url, proof_thumb_url = (
            proof_map.get(voucher.delivery_proof_asset_id, (None, None))
            if voucher.delivery_proof_asset_id is not None
            else (None, None)
        )
        result = self.read(
            voucher,
            buyer=True,
            fulfillment_mode=_voucher_fulfillment_mode(order),
            proof_url=proof_url,
            proof_thumb_url=proof_thumb_url,
        )
        if result.code:
            result.qr_data_url = await asyncio.to_thread(qr_data_url, result.code)
        return result

    async def preview(self, user_id: UUID, code: str) -> RedemptionPreviewRead:
        merchant = await self.actors.require_role(Merchant, user_id)
        voucher = await self.repository.for_digest(digest(code))
        if voucher is None or voucher.merchant_id != merchant.id:
            raise AppException(status_code=404, code=ErrorCode.NOT_FOUND, message="未找到本商家的核销凭证")
        order = await self.orders.order_by_id(voucher.order_id)
        if order is None:
            raise local_conflict("核销订单不存在")
        if voucher.status != "available" or voucher.expires_at <= datetime.now(UTC):
            raise local_conflict("核销码已使用、过期或退款")
        order_items = await self.orders.items(order.id)
        return RedemptionPreviewRead(
            order_id=order.id,
            merchant_id=merchant.id,
            merchant_name=merchant.name,
            fulfillment_mode=_voucher_fulfillment_mode(order),
            delivery_address=_delivery_address_from_order(order),
            items=[_format_item_label(item) for item in order_items],
            order_gross_amount=order.order_gross_amount,
            expires_at=voucher.expires_at,
            status=voucher.status,
            cash_amount=order.total_amount,
            points_deduction=order.points_deduction,
            order_created_at=order.created_at,
            item_details=[_item_summary_read(item) for item in order_items],
        )

    async def _finalize_redemption_in_open_transaction(
        self,
        *,
        merchant: Merchant,
        order: Order,
        voucher: RedemptionVoucher,
        user_id: UUID,
        request_id: UUID,
        method: RedemptionMethod,
        proof_asset_id: UUID | None,
    ) -> VoucherRead:
        now = datetime.now(UTC)
        if order.status != "paid" or voucher.status != "available" or voucher.expires_at <= now:
            raise local_conflict("订单已核销、到期或退款，不能核销")
        refunds = await self.lifecycle.refunds_for_order(order.id, lock=True)
        if any(row.status != "rejected" for row in refunds):
            raise local_conflict("订单正在退款")
        fulfillment = await self.lifecycle.fulfillment(order.id, lock=True)
        if fulfillment is None or fulfillment.status != "awaiting_delivery":
            raise local_conflict("订单履约状态不支持核销")
        voucher.status = "redeemed"
        voucher.redeemed_at = now
        voucher.redeemed_by_id = user_id
        voucher.redemption_method = method
        voucher.delivery_proof_asset_id = proof_asset_id
        voucher.request_id = request_id
        await self.repository.save(voucher)
        fulfillment.status, fulfillment.delivered_at = "delivered", now
        fulfillment.delivery_reference = (
            f"photo_delivery:{voucher.id}"
            if method == "photo_delivery"
            else (f"merchant_confirm:{voucher.id}" if method == "merchant_confirm" else f"redemption:{voucher.id}")
        )
        fulfillment.revision += 1
        await self.lifecycle.save(fulfillment)
        event_reason = (
            "所属商家送货上门拍照自动核销"
            if method == "photo_delivery"
            else ("所属商家送货上门批量确认送达" if method == "merchant_confirm" else "所属商家完成整单核销")
        )
        await self.lifecycle.save(
            FulfillmentEvent(
                fulfillment_id=fulfillment.id,
                revision=fulfillment.revision,
                from_status="awaiting_delivery",
                to_status="delivered",
                actor_type="user",
                actor_id=user_id,
                reason=event_reason,
            )
        )
        await MerchantFinanceRepository(self.session).save(
            MerchantReceivable(
                merchant_id=merchant.id,
                order_id=order.id,
                voucher_id=voucher.id,
                gross_amount=order.order_gross_amount,
                cash_amount=order.total_amount,
                points_amount=Decimal(order.points_deduction),
            )
        )
        await DistributionService(self.session).schedule_settlement_for_delivery_in_open_transaction(order.id, now)
        payment = (
            await self.lifecycle.payment(order.accepted_payment_attempt_id)
            if order.accepted_payment_attempt_id
            else None
        )
        if (
            payment is not None
            and payment.channel == "wechat"
            and not payment.channel_context.get("admin_manual_confirm")
            and not payment.channel_context.get("dev_simulated")
        ):
            await DurableTaskService(self.session).enqueue_in_open_transaction(
                task_type="wechat_shipping",
                business_key=f"wechat-shipping:{fulfillment.id}",
                payload={"schema_version": 1, "fulfillment_id": str(fulfillment.id)},
            )
        proof_url: str | None = None
        proof_thumb_url: str | None = None
        if proof_asset_id is not None:
            proof_map = await self.repository.proof_assets_map([proof_asset_id])
            proof_url, proof_thumb_url = proof_map.get(proof_asset_id, (None, None))
        return self.read(
            voucher,
            fulfillment_mode=_voucher_fulfillment_mode(order),
            proof_url=proof_url,
            proof_thumb_url=proof_thumb_url,
        )

    async def confirm(self, user_id: UUID, data: RedemptionConfirmInput) -> VoucherRead:
        async with transaction_scope(self.session):
            await LocalActorsRepository(self.session).lock_bindings()
            merchant = await self.actors.require_role(Merchant, user_id, lock=True)
            original = await self.repository.for_request(data.request_id)
            if original is not None and original.order_id != data.order_id:
                raise local_conflict("该请求号已用于其他核销订单")
            order = await self.orders.order_by_id(data.order_id, lock=True)
            voucher = await self.repository.for_order(data.order_id, lock=True)
            if (
                order is None
                or voucher is None
                or voucher.merchant_id != merchant.id
                or order.merchant_id != merchant.id
                or voucher.code_digest != digest(data.code)
            ):
                raise AppException(status_code=404, code=ErrorCode.NOT_FOUND, message="未找到本商家的核销凭证")
            if (
                voucher.status == "redeemed"
                and voucher.request_id == data.request_id
                and voucher.redeemed_by_id == user_id
                and voucher.redemption_method == "code_scan"
            ):
                return self.read(voucher, fulfillment_mode=_voucher_fulfillment_mode(order))
            return await self._finalize_redemption_in_open_transaction(
                merchant=merchant,
                order=order,
                voucher=voucher,
                user_id=user_id,
                request_id=data.request_id,
                method="code_scan",
                proof_asset_id=None,
            )

    async def photo_confirm(self, user_id: UUID, data: RedemptionPhotoConfirmInput) -> VoucherRead:
        """送货上门订单在用户不在家无核销码时，商家上传送达照片后自动整单核销。"""
        async with transaction_scope(self.session):
            await LocalActorsRepository(self.session).lock_bindings()
            merchant = await self.actors.require_role(Merchant, user_id, lock=True)
            original = await self.repository.for_request(data.request_id)
            if original is not None and original.order_id != data.order_id:
                raise local_conflict("该请求号已用于其他核销订单")
            order = await self.orders.order_by_id(data.order_id, lock=True)
            voucher = await self.repository.for_order(data.order_id, lock=True)
            if (
                order is None
                or voucher is None
                or voucher.merchant_id != merchant.id
                or order.merchant_id != merchant.id
            ):
                raise AppException(status_code=404, code=ErrorCode.NOT_FOUND, message="未找到本商家的送货上门订单")
            if order.fulfillment_mode != "home_delivery":
                raise local_conflict("仅送货上门订单支持拍照自动核销，到店订单请使用扫码核销")
            if (
                voucher.status == "redeemed"
                and voucher.request_id == data.request_id
                and voucher.redeemed_by_id == user_id
                and voucher.redemption_method == "photo_delivery"
                and voucher.delivery_proof_asset_id == data.proof_asset_id
            ):
                proof_map = await self.repository.proof_assets_map([data.proof_asset_id])
                proof_url, proof_thumb_url = proof_map.get(data.proof_asset_id, (None, None))
                return self.read(
                    voucher,
                    fulfillment_mode="home_delivery",
                    proof_url=proof_url,
                    proof_thumb_url=proof_thumb_url,
                )
            asset = await AssetRepository(self.session).get(data.proof_asset_id, for_update=True)
            if (
                asset is None
                or asset.scene != "delivery_proof"
                or asset.uploader_type != "user"
                or asset.uploader_id != user_id
                or asset.mime_type not in {"image/jpeg", "image/png", "image/webp"}
                or asset.width is None
                or asset.height is None
                or asset.frame_count != 1
            ):
                raise AppException(
                    status_code=422,
                    code=ErrorCode.VALIDATION_ERROR,
                    message="请先拍摄并上传本人有效的送达凭证照片后再核销",
                )
            return await self._finalize_redemption_in_open_transaction(
                merchant=merchant,
                order=order,
                voucher=voucher,
                user_id=user_id,
                request_id=data.request_id,
                method="photo_delivery",
                proof_asset_id=asset.id,
            )

    async def batch_confirm(self, user_id: UUID, data: RedemptionBatchConfirmInput) -> RedemptionBatchConfirmRead:
        """仅限送货上门订单：所属启用商家在单事务内原子批量免拍照确认送达并计入全额应收。"""
        sorted_ids = sorted(data.order_ids, key=str)
        derived_requests = {order_id: uuid5(data.request_id, str(order_id)) for order_id in sorted_ids}
        async with transaction_scope(self.session):
            await LocalActorsRepository(self.session).lock_bindings()
            merchant = await self.actors.require_role(Merchant, user_id, lock=True)
            locked_pairs: dict[UUID, tuple[Order, RedemptionVoucher]] = {}
            matched_ids: set[UUID] = set()
            for order_id in sorted_ids:
                short_no = _short_order_no(order_id)
                item_request_id = derived_requests[order_id]
                original = await self.repository.for_request(item_request_id)
                if original is not None and original.order_id != order_id:
                    raise local_conflict(f"订单 {short_no} 的批量请求号已用于其他核销订单")
                order = await self.orders.order_by_id(order_id, lock=True)
                voucher = await self.repository.for_order(order_id, lock=True)
                if (
                    order is None
                    or voucher is None
                    or voucher.merchant_id != merchant.id
                    or order.merchant_id != merchant.id
                ):
                    raise AppException(
                        status_code=404,
                        code=ErrorCode.NOT_FOUND,
                        message=f"订单 {short_no} 不存在或不属于当前门店，整批操作已取消",
                    )
                if order.fulfillment_mode != "home_delivery":
                    raise local_conflict(
                        f"订单 {short_no} 非送货上门订单，仅送货上门订单支持批量免拍照确认送达，整批操作已取消"
                    )
                locked_pairs[order_id] = (order, voucher)
                if (
                    voucher.status == "redeemed"
                    and voucher.request_id == item_request_id
                    and voucher.redeemed_by_id == user_id
                    and voucher.redemption_method == "merchant_confirm"
                ):
                    matched_ids.add(order_id)

            if len(matched_ids) == len(sorted_ids):
                items = [
                    self.read(locked_pairs[order_id][1], fulfillment_mode="home_delivery")
                    for order_id in data.order_ids
                ]
                total_gross = sum(
                    (locked_pairs[order_id][0].order_gross_amount for order_id in data.order_ids), Decimal("0.00")
                )
                return RedemptionBatchConfirmRead(
                    confirmed_count=len(items),
                    total_gross_amount=total_gross,
                    items=items,
                )
            if matched_ids:
                raise local_conflict("该批量请求号已用于部分已完成订单，请刷新列表后重新选择提交")

            results_by_order: dict[UUID, VoucherRead] = {}
            for order_id in sorted_ids:
                order, voucher = locked_pairs[order_id]
                short_no = _short_order_no(order_id)
                try:
                    results_by_order[order_id] = await self._finalize_redemption_in_open_transaction(
                        merchant=merchant,
                        order=order,
                        voucher=voucher,
                        user_id=user_id,
                        request_id=derived_requests[order_id],
                        method="merchant_confirm",
                        proof_asset_id=None,
                    )
                except AppException as exc:
                    raise AppException(
                        status_code=exc.status_code,
                        code=exc.code,
                        message=f"订单 {short_no} {exc.message}，整批操作已取消，请刷新列表后重试",
                    ) from None

            ordered_items = [results_by_order[order_id] for order_id in data.order_ids]
            total_gross = sum(
                (locked_pairs[order_id][0].order_gross_amount for order_id in data.order_ids), Decimal("0.00")
            )
            return RedemptionBatchConfirmRead(
                confirmed_count=len(ordered_items),
                total_gross_amount=total_gross,
                items=ordered_items,
            )

    @staticmethod
    def _date_bounds(date_range: Literal["all", "today", "7d", "month"]) -> tuple[datetime | None, datetime | None]:
        """按北京时间计算核销记录筛选时间区间并转回 UTC。"""
        if date_range == "all":
            return None, None
        now_bj = datetime.now(_BEIJING_TZ)
        today_start_bj = now_bj.replace(hour=0, minute=0, second=0, microsecond=0)
        if date_range == "today":
            return today_start_bj.astimezone(UTC), (today_start_bj + timedelta(days=1)).astimezone(UTC)
        if date_range == "7d":
            return (today_start_bj - timedelta(days=6)).astimezone(UTC), None
        month_start_bj = today_start_bj.replace(day=1)
        return month_start_bj.astimezone(UTC), None

    async def records(
        self,
        user_id: UUID,
        page: int,
        page_size: int,
        *,
        date_range: Literal["all", "today", "7d", "month"] = "all",
        order_search: str | None = None,
    ) -> PageResult[VoucherRead]:
        merchant = await self.actors.require_merchant_readonly(user_id)
        redeemed_from, redeemed_to = self._date_bounds(date_range)
        rows, total = await self.repository.page(
            merchant.id,
            page,
            page_size,
            redeemed_from=redeemed_from,
            redeemed_to=redeemed_to,
            order_search=order_search,
        )
        order_ids = [row.order_id for row in rows]
        orders, order_items = await self.repository.order_snapshots(order_ids)
        settlement_map = await self.repository.receivable_settlement_map(order_ids)
        proof_asset_ids = [row.delivery_proof_asset_id for row in rows if row.delivery_proof_asset_id is not None]
        proof_map = await self.repository.proof_assets_map(proof_asset_ids)
        items = []
        for row in rows:
            order = orders.get(row.order_id)
            if order is None:
                raise local_conflict("核销记录的订单不存在")
            proof_url, proof_thumb_url = (
                proof_map.get(row.delivery_proof_asset_id, (None, None))
                if row.delivery_proof_asset_id is not None
                else (None, None)
            )
            record = self.read(
                row,
                fulfillment_mode=_voucher_fulfillment_mode(order),
                proof_url=proof_url,
                proof_thumb_url=proof_thumb_url,
            )
            detail_rows = order_items.get(row.order_id, [])
            record.items = [_format_item_label(item) for item in detail_rows]
            record.item_details = [_item_summary_read(item) for item in detail_rows]
            record.order_gross_amount = order.order_gross_amount
            record.cash_amount = order.total_amount
            record.points_deduction = order.points_deduction
            settlement_info = settlement_map.get(row.order_id)
            if settlement_info is not None:
                record.settlement_status, record.settlement_id = settlement_info
            items.append(record)
        return PageResult[VoucherRead].create(items=items, total=total, page=page, page_size=page_size)

    async def pending_orders(
        self,
        user_id: UUID,
        page: int,
        page_size: int,
        *,
        sort: Literal["expiring", "newest"] = "expiring",
        fulfillment_mode: Literal["local", "home_delivery"] | None = None,
    ) -> PageResult[MerchantPendingOrderRead]:
        """只读返回本商家待核销订单摘要：到店单严格脱敏，送货上门单提供配送地址与收货联系电话。"""
        merchant = await self.actors.require_merchant_readonly(user_id)
        now = datetime.now(UTC)
        rows, total = await self.repository.pending_page(
            merchant.id, page, page_size, now=now, sort=sort, fulfillment_mode=fulfillment_mode
        )
        order_ids = [order.id for _, order in rows]
        _, order_items = await self.repository.order_snapshots(order_ids)
        buyer_names = await self.repository.buyer_display_names(list({order.user_id for _, order in rows}))
        items: list[MerchantPendingOrderRead] = []
        for voucher, order in rows:
            detail_rows = order_items.get(order.id, [])
            items.append(
                MerchantPendingOrderRead(
                    order_id=order.id,
                    merchant_id=merchant.id,
                    fulfillment_mode=_voucher_fulfillment_mode(order),
                    delivery_address=_delivery_address_from_order(order),
                    order_gross_amount=order.order_gross_amount,
                    cash_amount=order.total_amount,
                    points_deduction=order.points_deduction,
                    paid_at=order.paid_at or order.created_at,
                    expires_at=voucher.expires_at,
                    buyer_display_name=_mask_buyer_name(buyer_names.get(order.user_id, "")),
                    items=[_format_item_label(item) for item in detail_rows],
                    item_details=[_item_summary_read(item) for item in detail_rows],
                )
            )
        return PageResult[MerchantPendingOrderRead].create(items=items, total=total, page=page, page_size=page_size)

    async def overview(self, user_id: UUID) -> MerchantOverviewRead:
        """聚合返回商家经营统计、待送货上门提醒数量与全额应收财务概览。"""
        merchant = await self.actors.require_merchant_readonly(user_id)
        now = datetime.now(UTC)
        now_bj = now.astimezone(_BEIJING_TZ)
        today_start = now_bj.replace(hour=0, minute=0, second=0, microsecond=0).astimezone(UTC)
        month_start = now_bj.replace(day=1, hour=0, minute=0, second=0, microsecond=0).astimezone(UTC)
        (
            today_count,
            today_amount,
            month_count,
            month_amount,
            total_count,
            total_amount,
            pending_count,
            pending_home_delivery_count,
            pending_local_count,
        ) = await self.repository.redemption_stats(
            merchant.id, today_start=today_start, month_start=month_start, now=now
        )
        unsettled, pending_payout, paid, total_receivable = await MerchantFinanceRepository(
            self.session
        ).summary_amounts(merchant.id)
        return MerchantOverviewRead(
            merchant_id=merchant.id,
            merchant_name=merchant.name,
            is_active=merchant.is_active,
            today_redeemed_count=today_count,
            today_redeemed_amount=today_amount,
            month_redeemed_count=month_count,
            month_redeemed_amount=month_amount,
            total_redeemed_count=total_count,
            total_redeemed_amount=total_amount,
            pending_voucher_count=pending_count,
            pending_home_delivery_count=pending_home_delivery_count,
            pending_local_count=pending_local_count,
            unsettled_amount=unsettled,
            pending_payout_amount=pending_payout,
            paid_amount=paid,
            total_receivable_amount=total_receivable,
        )

    async def expire(self, order_id: UUID) -> None:
        voucher = await self.repository.for_order(order_id)
        order = await self.orders.order_by_id(order_id)
        if voucher is None or order is None:
            raise local_conflict("到期任务的订单或凭证不存在")
        if voucher.status != "available":
            return
        if voucher.expires_at > datetime.now(UTC):
            raise local_conflict("到期任务提前执行")
        await LifecycleService(self.session).create_refund(
            order.user_id,
            order_id,
            RefundRequestCreate(request_id=voucher.id, reason="成交七天未核销自动整单退款"),
            expired_voucher=True,
        )
