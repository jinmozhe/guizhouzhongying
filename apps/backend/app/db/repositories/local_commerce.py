from datetime import datetime
from uuid import UUID

from sqlalchemy import ColumnElement, Select, and_, delete, func, or_, select, text, true
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import InstrumentedAttribute

from app.db.models import (
    Asset,
    InventoryAccount,
    LocalBindingEvent,
    Merchant,
    MerchantAlbumImage,
    PointsAccount,
    Product,
    ProductImage,
    ProductSku,
    PropertyGrant,
    PropertyOperator,
    User,
)

_OPENING_TIME = r"(?:[01]?[0-9]|2[0-3]):[0-5][0-9]"
_CLOSING_TIME = f"(?:{_OPENING_TIME}|24:00)"
_HOURS_PREFIX = r"^\s*(?:每日|每天)?\s*"
_HOURS_SEPARATOR = r"\s*[-–—~～至]\s*"
_HOURS_SUFFIX = r"\s*$"


class LocalActorsRepository:
    def __init__(self, session: AsyncSession) -> None:
        self.session = session

    async def lock_bindings(self) -> None:
        # Binding mutations and phone binding share this guard before user/actor row locks.
        await self.session.execute(
            text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"),
            {"key": "guizhouzhongying:local-actors:bindings"},
        )

    async def actor[T: Merchant | PropertyOperator](
        self, model: type[T], actor_id: UUID, *, lock: bool = False
    ) -> T | None:
        query = select(model).where(model.id == actor_id).execution_options(populate_existing=True)
        if lock:
            query = query.with_for_update()
        return (await self.session.scalars(query)).one_or_none()

    async def by_phone[T: Merchant | PropertyOperator](self, model: type[T], phone: str) -> T | None:
        return (
            await self.session.scalars(
                select(model).where(model.phone_e164 == phone).execution_options(populate_existing=True)
            )
        ).one_or_none()

    async def by_user[T: Merchant | PropertyOperator](
        self, model: type[T], user_id: UUID, *, lock: bool = False
    ) -> T | None:
        query = select(model).where(model.user_id == user_id).execution_options(populate_existing=True)
        if lock:
            query = query.with_for_update()
        return (await self.session.scalars(query)).one_or_none()

    async def merchants_by_users(self, user_ids: list[UUID]) -> dict[UUID, Merchant]:
        if not user_ids:
            return {}
        rows = await self.session.scalars(select(Merchant).where(Merchant.user_id.in_(user_ids)))
        return {row.user_id: row for row in rows if row.user_id is not None}

    async def operators_by_users(self, user_ids: list[UUID]) -> dict[UUID, PropertyOperator]:
        if not user_ids:
            return {}
        rows = await self.session.scalars(select(PropertyOperator).where(PropertyOperator.user_id.in_(user_ids)))
        return {row.user_id: row for row in rows if row.user_id is not None}

    async def user(self, user_id: UUID, *, lock: bool = False) -> User | None:
        query = select(User).where(User.id == user_id).execution_options(populate_existing=True)
        if lock:
            query = query.with_for_update(key_share=True)
        return (await self.session.scalars(query)).one_or_none()

    async def user_by_phone(self, phone: str) -> User | None:
        return (
            await self.session.scalars(
                select(User).where(User.phone_e164 == phone).execution_options(populate_existing=True)
            )
        ).one_or_none()

    async def public_merchants(self, ids: list[UUID]) -> list[tuple[Merchant, str | None]]:
        rows = await self.session.execute(
            select(Merchant, Asset.url).outerjoin(Asset, Asset.id == Merchant.logo_asset_id).where(Merchant.id.in_(ids))
        )
        by_id = {merchant.id: (merchant, url) for merchant, url in rows.tuples()}
        return [by_id[value] for value in ids if value in by_id]

    async def public_merchant_page(
        self, scope: Select[tuple[UUID]], *, page: int, page_size: int, open_at: str | None
    ) -> tuple[list[tuple[Merchant, str | None]], int]:
        visible = scope
        if open_at is not None:
            opens = func.lpad(
                func.substring(
                    Merchant.business_hours,
                    f"{_HOURS_PREFIX}({_OPENING_TIME}){_HOURS_SEPARATOR}{_CLOSING_TIME}{_HOURS_SUFFIX}",
                ),
                5,
                "0",
            ).collate("C")
            closes = func.lpad(
                func.substring(
                    Merchant.business_hours,
                    f"{_HOURS_PREFIX}{_OPENING_TIME}{_HOURS_SEPARATOR}({_CLOSING_TIME}){_HOURS_SUFFIX}",
                ),
                5,
                "0",
            ).collate("C")
            visible = visible.where(
                or_(
                    and_(opens < closes, opens <= open_at, closes > open_at),
                    and_(opens > closes, or_(opens <= open_at, closes > open_at)),
                )
            )
        matching = visible.add_columns(Merchant.sort_order).cte("matching_merchants")
        totals = select(func.count().label("total")).select_from(matching).subquery()
        page_rows = (
            select(matching.c.id, matching.c.sort_order)
            .order_by(matching.c.sort_order.asc().nulls_last(), matching.c.id.desc())
            .offset((page - 1) * page_size)
            .limit(page_size)
            .subquery()
        )
        # Keep the count row even when the requested page is empty.
        result = await self.session.execute(
            select(Merchant, Asset.url, totals.c.total)
            .select_from(totals)
            .outerjoin(page_rows, true())
            .outerjoin(Merchant, Merchant.id == page_rows.c.id)
            .outerjoin(Asset, Asset.id == Merchant.logo_asset_id)
            .order_by(page_rows.c.sort_order.asc().nulls_last(), page_rows.c.id.desc())
        )
        rows = result.tuples().all()
        return [(merchant, url) for merchant, url, _ in rows if merchant is not None], int(rows[0][2])

    async def asset(self, asset_id: UUID, *, lock: bool = False) -> Asset | None:
        query = select(Asset).where(Asset.id == asset_id)
        if lock:
            query = query.with_for_update()
        return (await self.session.scalars(query)).one_or_none()

    async def assets(self, asset_ids: list[UUID], *, lock: bool = False) -> list[Asset]:
        if not asset_ids:
            return []
        query = (
            select(Asset).where(Asset.id.in_(asset_ids)).order_by(Asset.id).execution_options(populate_existing=True)
        )
        if lock:
            query = query.with_for_update()
        return list(await self.session.scalars(query))

    async def merchant_album_images(self, merchant_id: UUID) -> list[Asset]:
        query = (
            select(Asset)
            .join(MerchantAlbumImage, MerchantAlbumImage.asset_id == Asset.id)
            .where(MerchantAlbumImage.merchant_id == merchant_id)
            .order_by(MerchantAlbumImage.position.asc())
        )
        return list(await self.session.scalars(query))

    async def merchant_album_counts(self, merchant_ids: list[UUID]) -> dict[UUID, int]:
        if not merchant_ids:
            return {}
        rows = await self.session.execute(
            select(MerchantAlbumImage.merchant_id, func.count())
            .where(MerchantAlbumImage.merchant_id.in_(merchant_ids))
            .group_by(MerchantAlbumImage.merchant_id)
        )
        return {merchant_id: int(count) for merchant_id, count in rows.tuples()}

    async def replace_merchant_album_images(self, merchant_id: UUID, asset_ids: list[UUID]) -> None:
        await self.session.execute(delete(MerchantAlbumImage).where(MerchantAlbumImage.merchant_id == merchant_id))
        await self.session.flush()
        for position, asset_id in enumerate(asset_ids):
            self.session.add(MerchantAlbumImage(merchant_id=merchant_id, asset_id=asset_id, position=position))
        await self.session.flush()

    @staticmethod
    def _phone_search_condition(column: InstrumentedAttribute[str], raw_phone: str) -> ColumnElement[bool]:
        cleaned = raw_phone.strip()
        if len(cleaned) == 11 and cleaned.startswith("1") and cleaned.isascii() and cleaned.isdigit():
            return column == f"+86{cleaned}"
        if cleaned.startswith("+"):
            return column == cleaned
        return column.contains(cleaned, autoescape=True)

    async def merchant_ids_by_phone(self, phone: str) -> list[UUID]:
        cleaned = phone.strip()
        if not cleaned:
            return []
        return list(
            await self.session.scalars(
                select(Merchant.id).where(self._phone_search_condition(Merchant.phone_e164, cleaned))
            )
        )

    async def page[T: Merchant | PropertyOperator](
        self, model: type[T], page: int, page_size: int, search: str | None = None, *, public: bool = False
    ) -> tuple[list[T], int]:
        query = select(model)
        if public:
            query = query.where(model.is_active.is_(True))
        if search:
            cleaned = search.strip()
            if cleaned:
                query = query.where(
                    model.name.contains(cleaned, autoescape=True)
                    | self._phone_search_condition(model.phone_e164, cleaned)
                )
        total = int(await self.session.scalar(select(func.count()).select_from(query.subquery())) or 0)
        return list(
            await self.session.scalars(query.order_by(model.id.desc()).offset((page - 1) * page_size).limit(page_size))
        ), total

    async def grant(self, operator_id: UUID, request_id: UUID) -> PropertyGrant | None:
        return (
            await self.session.scalars(
                select(PropertyGrant).where(
                    PropertyGrant.operator_id == operator_id, PropertyGrant.request_id == request_id
                )
            )
        ).one_or_none()

    async def points_account_available(self, user_id: UUID) -> int | None:
        """读取目标会员当前积分账户可用余额，未初始化账户时返回空。"""
        value = await self.session.scalar(
            select(PointsAccount.available_points).where(PointsAccount.user_id == user_id)
        )
        return int(value) if value is not None else None

    async def user_target_summaries(self, user_ids: list[UUID]) -> dict[UUID, tuple[str | None, str | None]]:
        """批量读取受赠会员昵称与脱敏手机号，避免记录分页产生 N+1 查询。"""
        if not user_ids:
            return {}
        users = await self.session.scalars(select(User).where(User.id.in_(user_ids)))
        return {user.id: (user.display_name, user.phone_masked) for user in users}

    async def property_grant_stats(
        self, operator_id: UUID, actor_id: UUID, *, today_start: datetime, month_start: datetime
    ) -> tuple[int, int, int, int, int, int]:
        """聚合统计本人物业今日、本月与累计发放笔数及总积分。"""
        base_predicate = and_(PropertyGrant.operator_id == operator_id, PropertyGrant.actor_id == actor_id)
        total_row = (
            await self.session.execute(
                select(func.count(PropertyGrant.id), func.coalesce(func.sum(PropertyGrant.points), 0)).where(
                    base_predicate
                )
            )
        ).one()
        today_row = (
            await self.session.execute(
                select(func.count(PropertyGrant.id), func.coalesce(func.sum(PropertyGrant.points), 0)).where(
                    base_predicate, PropertyGrant.created_at >= today_start
                )
            )
        ).one()
        month_row = (
            await self.session.execute(
                select(func.count(PropertyGrant.id), func.coalesce(func.sum(PropertyGrant.points), 0)).where(
                    base_predicate, PropertyGrant.created_at >= month_start
                )
            )
        ).one()
        return (
            int(today_row[0] or 0),
            int(today_row[1] or 0),
            int(month_row[0] or 0),
            int(month_row[1] or 0),
            int(total_row[0] or 0),
            int(total_row[1] or 0),
        )

    async def grant_page(
        self,
        operator_id: UUID,
        page: int,
        page_size: int,
        actor_id: UUID,
        *,
        created_from: datetime | None = None,
        created_to: datetime | None = None,
        target_phone_e164: str | None = None,
    ) -> tuple[list[PropertyGrant], int]:
        """分页查询本人物业发放记录，支持时间范围与受赠会员完整手机号精确筛选。"""
        query = select(PropertyGrant).where(
            PropertyGrant.operator_id == operator_id, PropertyGrant.actor_id == actor_id
        )
        if created_from is not None:
            query = query.where(PropertyGrant.created_at >= created_from)
        if created_to is not None:
            query = query.where(PropertyGrant.created_at < created_to)
        if target_phone_e164 is not None:
            query = query.join(User, User.id == PropertyGrant.user_id).where(User.phone_e164 == target_phone_e164)
        total = int(await self.session.scalar(select(func.count()).select_from(query.subquery())) or 0)
        return list(
            await self.session.scalars(
                query.order_by(PropertyGrant.id.desc()).offset((page - 1) * page_size).limit(page_size)
            )
        ), total

    async def merchant_on_sale_product_count(self, merchant_id: UUID) -> int:
        """统计商家当前在售的到店商品数量。"""
        return int(
            await self.session.scalar(
                select(func.count(Product.id)).where(
                    Product.merchant_id == merchant_id,
                    Product.fulfillment_mode == "local",
                    Product.status == "on_sale",
                )
            )
            or 0
        )

    async def merchant_store_products_page(
        self, merchant_id: UUID, page: int, page_size: int
    ) -> tuple[
        list[Product],
        int,
        dict[UUID, tuple[str | None, str | None]],
        dict[UUID, list[tuple[ProductSku, int]]],
    ]:
        """分页只读查询商家在售到店商品，并批量加载首图、启用 SKU 与当前可售库存。"""
        query = select(Product).where(
            Product.merchant_id == merchant_id,
            Product.fulfillment_mode == "local",
            Product.status == "on_sale",
        )
        total = int(await self.session.scalar(select(func.count()).select_from(query.subquery())) or 0)
        products = list(
            await self.session.scalars(
                query.order_by(Product.id.desc()).offset((page - 1) * page_size).limit(page_size)
            )
        )
        if not products:
            return [], total, {}, {}
        product_ids = [p.id for p in products]
        cover_rows = (
            (
                await self.session.execute(
                    select(ProductImage.product_id, Asset.url, Asset.thumb_url)
                    .join(Asset, Asset.id == ProductImage.asset_id)
                    .where(ProductImage.product_id.in_(product_ids), ProductImage.position == 0)
                )
            )
            .tuples()
            .all()
        )
        covers: dict[UUID, tuple[str | None, str | None]] = {
            pid: (url, thumb_url) for pid, url, thumb_url in cover_rows
        }
        sku_rows = (
            (
                await self.session.execute(
                    select(ProductSku, func.coalesce(InventoryAccount.available, 0))
                    .outerjoin(InventoryAccount, InventoryAccount.sku_id == ProductSku.id)
                    .where(
                        ProductSku.product_id.in_(product_ids),
                        ProductSku.is_active.is_(True),
                        ProductSku.archived_at.is_(None),
                    )
                    .order_by(ProductSku.sku_no.asc(), ProductSku.id.asc())
                )
            )
            .tuples()
            .all()
        )
        skus_by_product: dict[UUID, list[tuple[ProductSku, int]]] = {}
        for sku, available in sku_rows:
            skus_by_product.setdefault(sku.product_id, []).append((sku, int(available or 0)))
        return products, total, covers, skus_by_product

    async def save(self, value: Merchant | PropertyOperator | PropertyGrant | LocalBindingEvent) -> None:
        self.session.add(value)
        await self.session.flush()
