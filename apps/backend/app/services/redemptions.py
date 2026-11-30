import asyncio
from datetime import UTC, datetime, timedelta, timezone
from decimal import Decimal
from typing import Literal
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_codes import ErrorCode
from app.core.exceptions import AppException
from app.core.pagination import PageResult
from app.core.redemption_code import decrypt_code, digest, qr_data_url
from app.db.models import FulfillmentEvent, Merchant, MerchantReceivable, OrderItem, RedemptionVoucher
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
    MerchantOrderItemSummaryRead,
    MerchantOverviewRead,
    MerchantPendingOrderRead,
    RedemptionConfirmInput,
    RedemptionPreviewRead,
    VoucherRead,
)
from app.services.payment_lifecycle import LifecycleService

_BEIJING_TZ = timezone(timedelta(hours=8))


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


class RedemptionService:
    def __init__(self, session: AsyncSession, *, actors: LocalActorsService | None = None) -> None:
        self.session = session
        self.repository = RedemptionRepository(session)
        self.orders = OrderRepository(session)
        self.lifecycle = LifecycleRepository(session)
        self.actors = actors or LocalActorsService(session)

    @staticmethod
    def read(voucher: RedemptionVoucher, *, buyer: bool = False) -> VoucherRead:
        available = voucher.status == "available" and voucher.expires_at > datetime.now(UTC)
        return VoucherRead(
            order_id=voucher.order_id,
            merchant_id=voucher.merchant_id,
            status="expired" if voucher.status == "available" and not available else voucher.status,
            code=decrypt_code(voucher.code_ciphertext) if buyer and available else None,
            expires_at=voucher.expires_at,
            redeemed_at=voucher.redeemed_at,
        )

    async def buyer_voucher(self, user_id: UUID, order_id: UUID) -> VoucherRead:
        order = await self.orders.order(user_id, order_id)
        voucher = await self.repository.for_order(order_id)
        if order is None or order.status != "paid" or voucher is None:
            raise AppException(status_code=404, code=ErrorCode.NOT_FOUND, message="尚无可查看的本人核销凭证")
        result = self.read(voucher, buyer=True)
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
            items=[_format_item_label(item) for item in order_items],
            order_gross_amount=order.order_gross_amount,
            expires_at=voucher.expires_at,
            status=voucher.status,
            cash_amount=order.total_amount,
            points_deduction=order.points_deduction,
            order_created_at=order.created_at,
            item_details=[_item_summary_read(item) for item in order_items],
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
            ):
                return self.read(voucher)
            now = datetime.now(UTC)
            if order.status != "paid" or voucher.status != "available" or voucher.expires_at <= now:
                raise local_conflict("订单已核销、到期或退款，不能核销")
            refunds = await self.lifecycle.refunds_for_order(order.id, lock=True)
            if any(row.status != "rejected" for row in refunds):
                raise local_conflict("订单正在退款")
            fulfillment = await self.lifecycle.fulfillment(order.id, lock=True)
            if fulfillment is None or fulfillment.status != "awaiting_delivery":
                raise local_conflict("订单履约状态不支持核销")
            voucher.status, voucher.redeemed_at, voucher.redeemed_by_id, voucher.request_id = (
                "redeemed",
                now,
                user_id,
                data.request_id,
            )
            await self.repository.save(voucher)
            fulfillment.status, fulfillment.delivered_at = "delivered", now
            fulfillment.delivery_reference = f"redemption:{voucher.id}"
            fulfillment.revision += 1
            await self.lifecycle.save(fulfillment)
            await self.lifecycle.save(
                FulfillmentEvent(
                    fulfillment_id=fulfillment.id,
                    revision=fulfillment.revision,
                    from_status="awaiting_delivery",
                    to_status="delivered",
                    actor_type="user",
                    actor_id=user_id,
                    reason="所属商家完成整单核销",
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
            if payment is not None and payment.channel == "wechat":
                await DurableTaskService(self.session).enqueue_in_open_transaction(
                    task_type="wechat_shipping",
                    business_key=f"wechat-shipping:{fulfillment.id}",
                    payload={"schema_version": 1, "fulfillment_id": str(fulfillment.id)},
                )
            return self.read(voucher)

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
        items = []
        for row in rows:
            record = self.read(row)
            detail_rows = order_items.get(row.order_id, [])
            record.items = [_format_item_label(item) for item in detail_rows]
            record.item_details = [_item_summary_read(item) for item in detail_rows]
            order = orders.get(row.order_id)
            if order is None:
                raise local_conflict("核销记录的订单不存在")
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
    ) -> PageResult[MerchantPendingOrderRead]:
        """只读返回本商家待到店核销订单摘要，严格不含核销码与买家敏感信息。"""
        merchant = await self.actors.require_merchant_readonly(user_id)
        now = datetime.now(UTC)
        rows, total = await self.repository.pending_page(merchant.id, page, page_size, now=now, sort=sort)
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
        """聚合返回商家经营统计与全额应收财务概览。"""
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
