"""支付成功后的商家短信通知编排：事务内按商家去重入队，事务外由 Worker 可靠投递。"""

from __future__ import annotations

import re
from uuid import UUID

from loguru import logger
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings, get_settings
from app.core.error_codes import ErrorCode
from app.core.exceptions import AppException
from app.db.models import Merchant, Order, OrderItem, Product, RedemptionVoucher
from app.db.transaction import transaction_scope
from app.domains.durable_tasks import DurableTaskService, TaskAttentionRequired
from app.services.local_actors import mask_phone_e164
from app.services.tencent_sms_client import (
    TencentSmsClient,
    TencentSmsRejectedError,
    TencentSmsUnknownError,
)

MERCHANT_ORDER_SMS_TASK_TYPE = "merchant_order_sms"
_CHINA_MAINLAND_E164_PATTERN = re.compile(r"^\+861[3-9][0-9]{9}$")


async def resolve_order_notify_merchant_ids(session: AsyncSession, order: Order) -> list[UUID]:
    """解析订单关联的去重商家集合，兼顾当前单商家订单与未来多商家混单扩展。"""
    merchant_ids: set[UUID] = set()
    if order.merchant_id is not None:
        merchant_ids.add(order.merchant_id)
    item_merchants = await session.scalars(
        select(Product.merchant_id)
        .join(OrderItem, OrderItem.product_id == Product.id)
        .where(OrderItem.order_id == order.id, Product.merchant_id.is_not(None))
    )
    for value in item_merchants:
        if value is not None:
            merchant_ids.add(value)
    return sorted(merchant_ids, key=lambda value: value.hex)


async def enqueue_merchant_order_sms_in_open_transaction(
    session: AsyncSession,
    order: Order,
    settings: Settings | None = None,
) -> int:
    """在订单确认成交的同一数据库事务内，按去重后的商家逐一写入短信持久任务。"""
    active_settings = settings or get_settings()
    if not active_settings.tencent_sms_enabled:
        return 0
    if active_settings.tencent_sms_template_for(order.fulfillment_mode) is None:
        return 0
    merchant_ids = await resolve_order_notify_merchant_ids(session, order)
    if not merchant_ids:
        return 0
    tasks = DurableTaskService(session)
    for merchant_id in merchant_ids:
        await tasks.enqueue_in_open_transaction(
            task_type=MERCHANT_ORDER_SMS_TASK_TYPE,
            business_key=f"merchant-order-sms:{order.id}:{merchant_id}",
            payload={
                "schema_version": 1,
                "order_id": str(order.id),
                "merchant_id": str(merchant_id),
            },
            max_failures=3,
        )
    return len(merchant_ids)


class MerchantOrderSmsService:
    """持久任务 Worker 消费器：短只读事务核对权威状态，事务外发送腾讯云通知短信。"""

    def __init__(
        self,
        session: AsyncSession,
        settings: Settings,
        client: TencentSmsClient | None,
    ) -> None:
        self.session = session
        self.settings = settings
        self.client = client

    async def deliver(self, order_id: UUID, merchant_id: UUID) -> None:
        """执行单笔订单对单个商家的短信通知，发前核验取消、退款、核销与号码合法性。"""
        if not self.settings.tencent_sms_enabled:
            logger.bind(order_id=str(order_id), merchant_id=str(merchant_id)).info(
                "tencent sms disabled; skipping queued merchant notification"
            )
            return
        if self.client is None:
            raise AppException(
                status_code=503,
                code=ErrorCode.SERVICE_UNAVAILABLE,
                message="腾讯云短信客户端未初始化，无法执行短信投递任务",
            )

        async with transaction_scope(self.session):
            order = (
                await self.session.scalars(
                    select(Order).where(Order.id == order_id).execution_options(populate_existing=True)
                )
            ).one_or_none()
            if order is None or order.status != "paid":
                logger.bind(
                    order_id=str(order_id),
                    merchant_id=str(merchant_id),
                    order_status=order.status if order is not None else "missing",
                ).warning("skipping merchant order sms because order is not paid")
                return
            template_id = self.settings.tencent_sms_template_for(order.fulfillment_mode)
            if template_id is None:
                logger.bind(
                    order_id=str(order_id),
                    merchant_id=str(merchant_id),
                    fulfillment_mode=order.fulfillment_mode,
                ).info("skipping merchant order sms because template is not configured for fulfillment mode")
                return
            voucher = (
                await self.session.scalars(
                    select(RedemptionVoucher)
                    .where(RedemptionVoucher.order_id == order_id)
                    .execution_options(populate_existing=True)
                )
            ).one_or_none()
            if voucher is not None and voucher.status != "available":
                logger.bind(
                    order_id=str(order_id),
                    merchant_id=str(merchant_id),
                    voucher_status=voucher.status,
                ).info("skipping merchant order sms because voucher is no longer available")
                return
            merchant = (
                await self.session.scalars(
                    select(Merchant).where(Merchant.id == merchant_id).execution_options(populate_existing=True)
                )
            ).one_or_none()
            if merchant is None:
                raise TaskAttentionRequired("SMS_MERCHANT_NOT_FOUND", "通知目标商家不存在，已暂停发送")
            phone_e164 = merchant.phone_e164.strip()
            if _CHINA_MAINLAND_E164_PATTERN.fullmatch(phone_e164) is None:
                raise TaskAttentionRequired("SMS_PHONE_INVALID", "商家授权手机号不是有效的中国大陆手机号，已暂停发送")

        try:
            receipt = await self.client.send_sms(phone_e164=phone_e164, template_id=template_id)
        except (TencentSmsUnknownError, TencentSmsRejectedError) as exc:
            raise TaskAttentionRequired(exc.error_code, exc.summary) from exc

        logger.bind(
            order_id=str(order_id),
            merchant_id=str(merchant_id),
            phone_masked=mask_phone_e164(phone_e164),
            template_id=template_id,
            provider_request_id=receipt.request_id,
            provider_serial_no=receipt.serial_no,
            fee=receipt.fee,
        ).info("merchant order sms delivered")


__all__ = [
    "MERCHANT_ORDER_SMS_TASK_TYPE",
    "MerchantOrderSmsService",
    "enqueue_merchant_order_sms_in_open_transaction",
    "resolve_order_notify_merchant_ids",
]
