from datetime import datetime
from decimal import Decimal
from typing import Literal
from uuid import UUID

from sqlalchemy import String, case, cast, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Asset, MerchantReceivable, MerchantSettlement, Order, OrderItem, RedemptionVoucher, User


class RedemptionRepository:
    def __init__(self, session: AsyncSession) -> None:
        self.session = session

    async def for_order(self, order_id: UUID, *, lock: bool = False) -> RedemptionVoucher | None:
        query = (
            select(RedemptionVoucher)
            .where(RedemptionVoucher.order_id == order_id)
            .execution_options(populate_existing=True)
        )
        if lock:
            query = query.with_for_update()
        return (await self.session.scalars(query)).one_or_none()

    async def for_digest(self, code_digest: str) -> RedemptionVoucher | None:
        return (
            await self.session.scalars(select(RedemptionVoucher).where(RedemptionVoucher.code_digest == code_digest))
        ).one_or_none()

    async def for_request(self, request_id: UUID) -> RedemptionVoucher | None:
        return (
            await self.session.scalars(select(RedemptionVoucher).where(RedemptionVoucher.request_id == request_id))
        ).one_or_none()

    async def page(
        self,
        merchant_id: UUID,
        page: int,
        page_size: int,
        *,
        redeemed_from: datetime | None = None,
        redeemed_to: datetime | None = None,
        order_search: str | None = None,
    ) -> tuple[list[RedemptionVoucher], int]:
        """按商家分页查询已核销凭证，支持核销时间区间与订单编号子串筛选。"""
        query = select(RedemptionVoucher).where(
            RedemptionVoucher.merchant_id == merchant_id, RedemptionVoucher.status == "redeemed"
        )
        if redeemed_from is not None:
            query = query.where(RedemptionVoucher.redeemed_at >= redeemed_from)
        if redeemed_to is not None:
            query = query.where(RedemptionVoucher.redeemed_at < redeemed_to)
        if order_search:
            cleaned = order_search.strip().lower()
            if cleaned:
                query = query.where(
                    func.lower(cast(RedemptionVoucher.order_id, String)).contains(cleaned, autoescape=True)
                )
        total = int(await self.session.scalar(select(func.count()).select_from(query.subquery())) or 0)
        return list(
            await self.session.scalars(
                query.order_by(RedemptionVoucher.redeemed_at.desc(), RedemptionVoucher.id.desc())
                .offset((page - 1) * page_size)
                .limit(page_size)
            )
        ), total

    async def pending_page(
        self,
        merchant_id: UUID,
        page: int,
        page_size: int,
        *,
        now: datetime,
        sort: Literal["expiring", "newest"] = "expiring",
        fulfillment_mode: Literal["local", "home_delivery"] | None = None,
    ) -> tuple[list[tuple[RedemptionVoucher, Order]], int]:
        """分页查询本商家待核销且未过期的已成交订单（含到店核销与送货上门）。"""
        predicates = [
            RedemptionVoucher.merchant_id == merchant_id,
            RedemptionVoucher.status == "available",
            RedemptionVoucher.expires_at > now,
            Order.status == "paid",
        ]
        if fulfillment_mode is not None:
            predicates.append(Order.fulfillment_mode == fulfillment_mode)
        base = select(RedemptionVoucher, Order).join(Order, Order.id == RedemptionVoucher.order_id).where(*predicates)
        total = int(
            await self.session.scalar(
                select(func.count())
                .select_from(RedemptionVoucher)
                .join(Order, Order.id == RedemptionVoucher.order_id)
                .where(*predicates)
            )
            or 0
        )
        order_clauses = (
            (RedemptionVoucher.expires_at.asc(), RedemptionVoucher.id.asc())
            if sort == "expiring"
            else (Order.paid_at.desc(), RedemptionVoucher.id.desc())
        )
        rows = (
            (await self.session.execute(base.order_by(*order_clauses).offset((page - 1) * page_size).limit(page_size)))
            .tuples()
            .all()
        )
        return [(voucher, order) for voucher, order in rows], total

    async def redemption_stats(
        self, merchant_id: UUID, *, today_start: datetime, month_start: datetime, now: datetime
    ) -> tuple[int, Decimal, int, Decimal, int, Decimal, int, int, int]:
        """聚合统计商家今日、本月、累计核销笔数与成交总额，以及待核销总数、待送货上门与待到店数。"""
        total_row = (
            await self.session.execute(
                select(
                    func.count(RedemptionVoucher.id),
                    func.coalesce(func.sum(Order.order_gross_amount), Decimal("0.00")),
                )
                .select_from(RedemptionVoucher)
                .join(Order, Order.id == RedemptionVoucher.order_id)
                .where(RedemptionVoucher.merchant_id == merchant_id, RedemptionVoucher.status == "redeemed")
            )
        ).one()
        today_row = (
            await self.session.execute(
                select(
                    func.count(RedemptionVoucher.id),
                    func.coalesce(func.sum(Order.order_gross_amount), Decimal("0.00")),
                )
                .select_from(RedemptionVoucher)
                .join(Order, Order.id == RedemptionVoucher.order_id)
                .where(
                    RedemptionVoucher.merchant_id == merchant_id,
                    RedemptionVoucher.status == "redeemed",
                    RedemptionVoucher.redeemed_at >= today_start,
                )
            )
        ).one()
        month_row = (
            await self.session.execute(
                select(
                    func.count(RedemptionVoucher.id),
                    func.coalesce(func.sum(Order.order_gross_amount), Decimal("0.00")),
                )
                .select_from(RedemptionVoucher)
                .join(Order, Order.id == RedemptionVoucher.order_id)
                .where(
                    RedemptionVoucher.merchant_id == merchant_id,
                    RedemptionVoucher.status == "redeemed",
                    RedemptionVoucher.redeemed_at >= month_start,
                )
            )
        ).one()
        pending_row = (
            await self.session.execute(
                select(
                    func.count(RedemptionVoucher.id),
                    func.coalesce(func.sum(case((Order.fulfillment_mode == "home_delivery", 1), else_=0)), 0),
                    func.coalesce(func.sum(case((Order.fulfillment_mode == "local", 1), else_=0)), 0),
                )
                .select_from(RedemptionVoucher)
                .join(Order, Order.id == RedemptionVoucher.order_id)
                .where(
                    RedemptionVoucher.merchant_id == merchant_id,
                    RedemptionVoucher.status == "available",
                    RedemptionVoucher.expires_at > now,
                    Order.status == "paid",
                )
            )
        ).one()
        return (
            int(today_row[0] or 0),
            Decimal(today_row[1] or Decimal("0.00")),
            int(month_row[0] or 0),
            Decimal(month_row[1] or Decimal("0.00")),
            int(total_row[0] or 0),
            Decimal(total_row[1] or Decimal("0.00")),
            int(pending_row[0] or 0),
            int(pending_row[1] or 0),
            int(pending_row[2] or 0),
        )

    async def proof_assets_map(self, asset_ids: list[UUID]) -> dict[UUID, tuple[str, str | None]]:
        """批量读取送达凭证照片资产的公开原图与缩略图 URL。"""
        if not asset_ids:
            return {}
        rows = (
            (await self.session.execute(select(Asset.id, Asset.url, Asset.thumb_url).where(Asset.id.in_(asset_ids))))
            .tuples()
            .all()
        )
        return {asset_id: (url, thumb_url) for asset_id, url, thumb_url in rows}

    async def pending_count(self, merchant_id: UUID, *, now: datetime) -> int:
        """统计商家当前有效待到店核销订单数。"""
        return int(
            await self.session.scalar(
                select(func.count(RedemptionVoucher.id))
                .select_from(RedemptionVoucher)
                .join(Order, Order.id == RedemptionVoucher.order_id)
                .where(
                    RedemptionVoucher.merchant_id == merchant_id,
                    RedemptionVoucher.status == "available",
                    RedemptionVoucher.expires_at > now,
                    Order.status == "paid",
                )
            )
            or 0
        )

    async def receivable_settlement_map(
        self, order_ids: list[UUID]
    ) -> dict[UUID, tuple[Literal["unsettled", "open", "paid"], UUID | None]]:
        """按订单批量回填应收的对账与结算状态。"""
        if not order_ids:
            return {}
        rows = (
            (
                await self.session.execute(
                    select(MerchantReceivable.order_id, MerchantReceivable.settlement_id, MerchantSettlement.status)
                    .outerjoin(MerchantSettlement, MerchantSettlement.id == MerchantReceivable.settlement_id)
                    .where(MerchantReceivable.order_id.in_(order_ids))
                )
            )
            .tuples()
            .all()
        )
        result: dict[UUID, tuple[Literal["unsettled", "open", "paid"], UUID | None]] = {}
        for order_id, settlement_id, batch_status in rows:
            if settlement_id is None:
                result[order_id] = ("unsettled", None)
            elif batch_status == "paid":
                result[order_id] = ("paid", settlement_id)
            else:
                result[order_id] = ("open", settlement_id)
        return result

    async def buyer_display_names(self, user_ids: list[UUID]) -> dict[UUID, str]:
        """仅批量查询买家昵称用于备货单脱敏称呼，不读取手机号或敏感字段。"""
        if not user_ids:
            return {}
        rows = (
            (await self.session.execute(select(User.id, User.display_name).where(User.id.in_(user_ids)))).tuples().all()
        )
        return {uid: (display_name or "").strip() for uid, display_name in rows}

    async def save(self, voucher: RedemptionVoucher) -> None:
        self.session.add(voucher)
        await self.session.flush()

    async def order_snapshots(self, order_ids: list[UUID]) -> tuple[dict[UUID, Order], dict[UUID, list[OrderItem]]]:
        if not order_ids:
            return {}, {}
        orders = {row.id: row for row in await self.session.scalars(select(Order).where(Order.id.in_(order_ids)))}
        items: dict[UUID, list[OrderItem]] = {}
        for item in await self.session.scalars(
            select(OrderItem).where(OrderItem.order_id.in_(order_ids)).order_by(OrderItem.id)
        ):
            items.setdefault(item.order_id, []).append(item)
        return orders, items
