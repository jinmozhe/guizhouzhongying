from datetime import datetime
from decimal import Decimal
from typing import Literal
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import (
    MerchantPaymentEvent,
    MerchantReceivable,
    MerchantSettlement,
    OrderItem,
    RedemptionVoucher,
)


class MerchantFinanceRepository:
    def __init__(self, session: AsyncSession) -> None:
        self.session = session

    async def page[T: MerchantReceivable | MerchantSettlement](
        self,
        model: type[T],
        page: int,
        page_size: int,
        merchant_id: UUID | None,
        *,
        merchant_ids: list[UUID] | None = None,
        receivable_status: Literal["unsettled", "settled"] | None = None,
        settlement_status: Literal["open", "paid"] | None = None,
    ) -> tuple[list[T], int]:
        query = select(model)
        if merchant_id is not None:
            query = query.where(model.merchant_id == merchant_id)
        if merchant_ids is not None:
            if not merchant_ids:
                return [], 0
            query = query.where(model.merchant_id.in_(merchant_ids))
        if model is MerchantReceivable and receivable_status is not None:
            if receivable_status == "unsettled":
                query = query.where(MerchantReceivable.settlement_id.is_(None))
            else:
                query = query.where(MerchantReceivable.settlement_id.is_not(None))
        if model is MerchantSettlement and settlement_status is not None:
            query = query.where(MerchantSettlement.status == settlement_status)
        total = int(await self.session.scalar(select(func.count()).select_from(query.subquery())) or 0)
        return list(
            await self.session.scalars(query.order_by(model.id.desc()).offset((page - 1) * page_size).limit(page_size))
        ), total

    async def summary_amounts(self, merchant_id: UUID) -> tuple[Decimal, Decimal, Decimal, Decimal]:
        """聚合统计商家的待对账、待线下打款、已结清及累计全额应收总额。"""
        unsettled = Decimal(
            await self.session.scalar(
                select(func.coalesce(func.sum(MerchantReceivable.gross_amount), Decimal("0.00"))).where(
                    MerchantReceivable.merchant_id == merchant_id,
                    MerchantReceivable.settlement_id.is_(None),
                )
            )
            or Decimal("0.00")
        )
        pending_payout = Decimal(
            await self.session.scalar(
                select(func.coalesce(func.sum(MerchantSettlement.amount), Decimal("0.00"))).where(
                    MerchantSettlement.merchant_id == merchant_id,
                    MerchantSettlement.status == "open",
                )
            )
            or Decimal("0.00")
        )
        paid = Decimal(
            await self.session.scalar(
                select(func.coalesce(func.sum(MerchantSettlement.amount), Decimal("0.00"))).where(
                    MerchantSettlement.merchant_id == merchant_id,
                    MerchantSettlement.status == "paid",
                )
            )
            or Decimal("0.00")
        )
        total = unsettled + pending_payout + paid
        return unsettled, pending_payout, paid, total

    async def settlement_for_merchant(self, settlement_id: UUID, merchant_id: UUID) -> MerchantSettlement | None:
        """只读按商家归属查询单个结算批次。"""
        return (
            await self.session.scalars(
                select(MerchantSettlement).where(
                    MerchantSettlement.id == settlement_id,
                    MerchantSettlement.merchant_id == merchant_id,
                )
            )
        ).one_or_none()

    async def settlement_receivables(self, settlement_id: UUID) -> list[MerchantReceivable]:
        """查询单个结算批次绑定的全部核销应收条目。"""
        return list(
            await self.session.scalars(
                select(MerchantReceivable)
                .where(MerchantReceivable.settlement_id == settlement_id)
                .order_by(MerchantReceivable.id.desc())
            )
        )

    async def settlement_receivable_counts(self, settlement_ids: list[UUID]) -> dict[UUID, int]:
        """批量统计结算批次各自包含的应收笔数。"""
        if not settlement_ids:
            return {}
        rows = (
            (
                await self.session.execute(
                    select(MerchantReceivable.settlement_id, func.count(MerchantReceivable.id))
                    .where(MerchantReceivable.settlement_id.in_(settlement_ids))
                    .group_by(MerchantReceivable.settlement_id)
                )
            )
            .tuples()
            .all()
        )
        return {sid: int(count) for sid, count in rows if sid is not None}

    async def settlement_statuses(self, settlement_ids: list[UUID]) -> dict[UUID, Literal["open", "paid"]]:
        """批量查询结算批次状态。"""
        if not settlement_ids:
            return {}
        rows = (
            (
                await self.session.execute(
                    select(MerchantSettlement.id, MerchantSettlement.status).where(
                        MerchantSettlement.id.in_(settlement_ids)
                    )
                )
            )
            .tuples()
            .all()
        )
        return {sid: ("paid" if status == "paid" else "open") for sid, status in rows}

    async def receivable_context(
        self, order_ids: list[UUID], voucher_ids: list[UUID]
    ) -> tuple[dict[UUID, list[str]], dict[UUID, datetime | None]]:
        """批量读取应收关联的订单商品摘要与凭证核销时间。"""
        items_map: dict[UUID, list[str]] = {}
        if order_ids:
            for item in await self.session.scalars(
                select(OrderItem).where(OrderItem.order_id.in_(order_ids)).order_by(OrderItem.id)
            ):
                spec_text = (
                    " / ".join(f"{k}:{v}" for k, v in item.specifications.items()) if item.specifications else ""
                )
                label = (
                    f"{item.product_name}（{spec_text}） × {item.quantity}"
                    if spec_text
                    else f"{item.product_name} × {item.quantity}"
                )
                items_map.setdefault(item.order_id, []).append(label)
        redeemed_map: dict[UUID, datetime | None] = {}
        if voucher_ids:
            rows = (
                (
                    await self.session.execute(
                        select(RedemptionVoucher.id, RedemptionVoucher.redeemed_at).where(
                            RedemptionVoucher.id.in_(voucher_ids)
                        )
                    )
                )
                .tuples()
                .all()
            )
            redeemed_map = {vid: redeemed_at for vid, redeemed_at in rows}
        return items_map, redeemed_map

    async def receivables(self, ids: list[UUID]) -> list[MerchantReceivable]:
        return list(
            await self.session.scalars(
                select(MerchantReceivable)
                .where(MerchantReceivable.id.in_(ids))
                .order_by(MerchantReceivable.id)
                .with_for_update()
                .execution_options(populate_existing=True)
            )
        )

    async def settlement(self, settlement_id: UUID) -> MerchantSettlement | None:
        return (
            await self.session.scalars(
                select(MerchantSettlement)
                .where(MerchantSettlement.id == settlement_id)
                .with_for_update()
                .execution_options(populate_existing=True)
            )
        ).one_or_none()

    async def by_request(self, request_id: UUID) -> MerchantSettlement | None:
        return (
            await self.session.scalars(select(MerchantSettlement).where(MerchantSettlement.request_id == request_id))
        ).one_or_none()

    async def settlement_items(self, settlement_id: UUID) -> list[UUID]:
        return list(
            await self.session.scalars(
                select(MerchantReceivable.id).where(MerchantReceivable.settlement_id == settlement_id)
            )
        )

    async def payment_reference_exists(self, reference: str, excluding: UUID) -> bool:
        return (
            await self.session.scalar(
                select(MerchantSettlement.id).where(
                    MerchantSettlement.payment_reference == reference, MerchantSettlement.id != excluding
                )
            )
            is not None
        )

    async def payment_event(self, request_id: UUID) -> MerchantPaymentEvent | None:
        return (
            await self.session.scalars(
                select(MerchantPaymentEvent).where(MerchantPaymentEvent.request_id == request_id)
            )
        ).one_or_none()

    async def events(self, settlement_id: UUID) -> list[MerchantPaymentEvent]:
        return list(
            await self.session.scalars(
                select(MerchantPaymentEvent)
                .where(MerchantPaymentEvent.settlement_id == settlement_id)
                .order_by(MerchantPaymentEvent.revision)
            )
        )

    async def save(self, value: MerchantReceivable | MerchantSettlement | MerchantPaymentEvent) -> None:
        self.session.add(value)
        await self.session.flush()
