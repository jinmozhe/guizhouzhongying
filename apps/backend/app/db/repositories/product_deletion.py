"""商品安全硬删除跨表预检与级联清理仓储。"""

from __future__ import annotations

from dataclasses import dataclass
from uuid import UUID

from sqlalchemy import delete, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models.advertising import Ad
from app.db.models.cart import CartItem
from app.db.models.catalog import (
    ProductAttributeValue,
    ProductSkuSpecValue,
    ProductSpecAttribute,
    ProductSpecValue,
)
from app.db.models.distribution import CommissionAmountRule, MemberPriceRule
from app.db.models.inventory import InventoryAccount, InventoryMovement
from app.db.models.order import OrderItem
from app.db.models.product import Product, ProductDetailImage, ProductImage, ProductSku
from app.db.models.purchase import ProductPurchaseLimit, ProductPurchaseRecord
from app.db.models.reservation import InventoryReservation


@dataclass(frozen=True, slots=True)
class ProductDeletionBlocker:
    """单条商品删除阻断项。"""

    code: str
    message: str
    count: int


@dataclass(frozen=True, slots=True)
class ProductDeletionInspection:
    """单个商品的安全删除预检与待清理附属统计结果。"""

    product: Product
    sku_ids: list[UUID]
    blockers: list[ProductDeletionBlocker]
    sku_count: int
    spec_attribute_count: int
    spec_value_count: int
    image_binding_count: int
    inventory_account_count: int
    inventory_movement_count: int

    @property
    def deletable(self) -> bool:
        return len(self.blockers) == 0


class ProductDeletionRepository:
    def __init__(self, session: AsyncSession) -> None:
        self.session = session

    async def get_product(self, product_id: UUID, *, for_update: bool = False) -> Product | None:
        stmt = select(Product).where(Product.id == product_id)
        if for_update:
            stmt = stmt.with_for_update().execution_options(populate_existing=True)
        return (await self.session.scalars(stmt)).one_or_none()

    async def get_products_for_update(self, product_ids: list[UUID]) -> list[Product]:
        if not product_ids:
            return []
        stmt = (
            select(Product)
            .where(Product.id.in_(product_ids))
            .order_by(Product.id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        return list(await self.session.scalars(stmt))

    async def inspect_product(
        self,
        product: Product,
        *,
        lock_children: bool = False,
    ) -> ProductDeletionInspection:
        """核验商品全部 10 项删除阻断条件，并统计宽松口径下将同步清理的附属数据。"""
        sku_stmt = select(ProductSku.id).where(ProductSku.product_id == product.id).order_by(ProductSku.id)
        if lock_children:
            sku_stmt = sku_stmt.with_for_update()
        sku_ids = list(await self.session.scalars(sku_stmt))

        if lock_children and sku_ids:
            # 按 SKU 升序锁定库存账户，防止并发下单预占或调库存竞态。
            await self.session.scalars(
                select(InventoryAccount.id)
                .where(InventoryAccount.sku_id.in_(sku_ids))
                .order_by(InventoryAccount.sku_id)
                .with_for_update()
            )

        blockers: list[ProductDeletionBlocker] = []
        if product.status == "on_sale":
            blockers.append(
                ProductDeletionBlocker(
                    code="product_on_sale",
                    message="商品当前处于在售状态，请先下架后再删除",
                    count=1,
                )
            )

        order_item_filter = (
            or_(OrderItem.product_id == product.id, OrderItem.sku_id.in_(sku_ids))
            if sku_ids
            else (OrderItem.product_id == product.id)
        )
        order_item_count = int(
            (await self.session.scalar(select(func.count(OrderItem.id)).where(order_item_filter))) or 0
        )
        if order_item_count > 0:
            blockers.append(
                ProductDeletionBlocker(
                    code="order_items",
                    message=f"商品已产生 {order_item_count} 条订单明细，历史交易商品不可删除",
                    count=order_item_count,
                )
            )

        if sku_ids:
            reservation_count = int(
                (
                    await self.session.scalar(
                        select(func.count(InventoryReservation.id)).where(InventoryReservation.sku_id.in_(sku_ids))
                    )
                )
                or 0
            )
            if reservation_count > 0:
                blockers.append(
                    ProductDeletionBlocker(
                        code="inventory_reservations",
                        message=f"商品存在 {reservation_count} 条订单库存预占记录，不可删除",
                        count=reservation_count,
                    )
                )

            reserved_account_count = int(
                (
                    await self.session.scalar(
                        select(func.count(InventoryAccount.id)).where(
                            InventoryAccount.sku_id.in_(sku_ids), InventoryAccount.reserved > 0
                        )
                    )
                )
                or 0
            )
            if reserved_account_count > 0:
                blockers.append(
                    ProductDeletionBlocker(
                        code="inventory_reserved_stock",
                        message="商品仍有占用库存，不可删除",
                        count=reserved_account_count,
                    )
                )

            refund_movement_count = int(
                (
                    await self.session.scalar(
                        select(func.count(InventoryMovement.id)).where(
                            InventoryMovement.sku_id.in_(sku_ids),
                            InventoryMovement.source_type == "refund_unshipped",
                        )
                    )
                )
                or 0
            )
            if refund_movement_count > 0:
                blockers.append(
                    ProductDeletionBlocker(
                        code="inventory_refund_movements",
                        message=f"商品存在 {refund_movement_count} 条售后库存回补流水，不可删除",
                        count=refund_movement_count,
                    )
                )

            cart_count = int(
                (await self.session.scalar(select(func.count(CartItem.id)).where(CartItem.sku_id.in_(sku_ids)))) or 0
            )
            if cart_count > 0:
                blockers.append(
                    ProductDeletionBlocker(
                        code="cart_items",
                        message=f"当前有 {cart_count} 条用户购物车记录包含该商品，暂不可删除",
                        count=cart_count,
                    )
                )

        purchase_limit_count = int(
            (
                await self.session.scalar(
                    select(func.count(ProductPurchaseLimit.id)).where(ProductPurchaseLimit.product_id == product.id)
                )
            )
            or 0
        )
        purchase_record_count = int(
            (
                await self.session.scalar(
                    select(func.count(ProductPurchaseRecord.id)).where(ProductPurchaseRecord.product_id == product.id)
                )
            )
            or 0
        )
        purchase_total = purchase_limit_count + purchase_record_count
        if purchase_total > 0:
            blockers.append(
                ProductDeletionBlocker(
                    code="purchase_limits",
                    message=f"商品已存在 {purchase_total} 条限购累计记录，不可删除",
                    count=purchase_total,
                )
            )

        ad_count = int(
            (await self.session.scalar(select(func.count(Ad.id)).where(Ad.target_product_id == product.id))) or 0
        )
        if ad_count > 0:
            blockers.append(
                ProductDeletionBlocker(
                    code="ads",
                    message=f"当前有 {ad_count} 条运营广告绑定了该商品，请先修改或删除对应广告",
                    count=ad_count,
                )
            )

        member_price_filter = (
            or_(MemberPriceRule.product_id == product.id, MemberPriceRule.sku_id.in_(sku_ids))
            if sku_ids
            else (MemberPriceRule.product_id == product.id)
        )
        member_price_count = int(
            (await self.session.scalar(select(func.count(MemberPriceRule.id)).where(member_price_filter))) or 0
        )
        if member_price_count > 0:
            blockers.append(
                ProductDeletionBlocker(
                    code="member_price_rules",
                    message=f"当前有 {member_price_count} 条会员价格规则绑定了该商品或 SKU，请先处理对应规则",
                    count=member_price_count,
                )
            )

        commission_rule_filter = (
            or_(CommissionAmountRule.product_id == product.id, CommissionAmountRule.sku_id.in_(sku_ids))
            if sku_ids
            else (CommissionAmountRule.product_id == product.id)
        )
        commission_rule_count = int(
            (await self.session.scalar(select(func.count(CommissionAmountRule.id)).where(commission_rule_filter))) or 0
        )
        if commission_rule_count > 0:
            blockers.append(
                ProductDeletionBlocker(
                    code="commission_amount_rules",
                    message=f"当前有 {commission_rule_count} 条分佣金额规则绑定了该商品或 SKU，不可删除",
                    count=commission_rule_count,
                )
            )

        spec_attr_count = int(
            (
                await self.session.scalar(
                    select(func.count(ProductSpecAttribute.id)).where(ProductSpecAttribute.product_id == product.id)
                )
            )
            or 0
        )
        spec_val_count = int(
            (
                await self.session.scalar(
                    select(func.count(ProductSpecValue.id)).where(ProductSpecValue.product_id == product.id)
                )
            )
            or 0
        )
        gallery_count = int(
            (await self.session.scalar(select(func.count()).where(ProductImage.product_id == product.id))) or 0
        )
        detail_img_count = int(
            (await self.session.scalar(select(func.count()).where(ProductDetailImage.product_id == product.id))) or 0
        )
        sku_img_count = int(
            (
                await self.session.scalar(
                    select(func.count(ProductSku.id)).where(
                        ProductSku.product_id == product.id, ProductSku.image_asset_id.is_not(None)
                    )
                )
            )
            or 0
        )
        inv_account_count = (
            int(
                (
                    await self.session.scalar(
                        select(func.count(InventoryAccount.id)).where(InventoryAccount.sku_id.in_(sku_ids))
                    )
                )
                or 0
            )
            if sku_ids
            else 0
        )
        inv_movement_count = (
            int(
                (
                    await self.session.scalar(
                        select(func.count(InventoryMovement.id)).where(InventoryMovement.sku_id.in_(sku_ids))
                    )
                )
                or 0
            )
            if sku_ids
            else 0
        )

        return ProductDeletionInspection(
            product=product,
            sku_ids=sku_ids,
            blockers=blockers,
            sku_count=len(sku_ids),
            spec_attribute_count=spec_attr_count,
            spec_value_count=spec_val_count,
            image_binding_count=gallery_count + detail_img_count + sku_img_count,
            inventory_account_count=inv_account_count,
            inventory_movement_count=inv_movement_count,
        )

    async def purge_product(self, product_id: UUID, sku_ids: list[UUID]) -> None:
        """按严格子到父外键顺序清理商品自身附属配置与主记录，保留 assets 素材文件。"""
        await self.session.execute(delete(ProductSkuSpecValue).where(ProductSkuSpecValue.product_id == product_id))
        await self.session.execute(delete(ProductAttributeValue).where(ProductAttributeValue.product_id == product_id))
        await self.session.execute(delete(ProductSpecValue).where(ProductSpecValue.product_id == product_id))
        await self.session.execute(delete(ProductSpecAttribute).where(ProductSpecAttribute.product_id == product_id))
        if sku_ids:
            await self.session.execute(delete(InventoryMovement).where(InventoryMovement.sku_id.in_(sku_ids)))
            await self.session.execute(delete(InventoryAccount).where(InventoryAccount.sku_id.in_(sku_ids)))
        await self.session.execute(delete(ProductSku).where(ProductSku.product_id == product_id))
        await self.session.execute(delete(ProductImage).where(ProductImage.product_id == product_id))
        await self.session.execute(delete(ProductDetailImage).where(ProductDetailImage.product_id == product_id))
        await self.session.execute(delete(Product).where(Product.id == product_id))
        await self.session.flush()


__all__ = [
    "ProductDeletionBlocker",
    "ProductDeletionInspection",
    "ProductDeletionRepository",
]
